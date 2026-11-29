'use strict';

const { timingSafeEqual } = require('node:crypto');

/**
 * CloudBox -> AstrBot bridge.
 *
 * HTTP routes are mounted at /api/plugins/astrbot-bridge and require
 * X-Auth-Token. Settings writes go through the host's allowlisted
 * ctx.settings RPC; this plugin has no access to security policy writes.
 */
module.exports = async function activate(ctx) {
  const manifest = ctx.manifest || {};
  const configDefaults = manifest.config || {};

  function configValue(key) {
    const configured = configDefaults[key] && typeof configDefaults[key] === 'object'
      ? configDefaults[key].default
      : configDefaults[key];
    const fallback = manifest[key] !== undefined ? manifest[key] : configured;
    return ctx.config.get(key, fallback ?? '');
  }

  function configuredToken() {
    const token = String(configValue('authToken') || '').trim();
    if (token === '' || token === 'CHANGE_ME_BEFORE_USE') {
      throw new Error('astrbot-bridge 尚未配置 authToken，请先修改插件 config.json 或 manifest.json');
    }
    if (token.length < 16) throw new Error('astrbot-bridge authToken 至少需要 16 个字符');
    return token;
  }

  function tokenMatches(actual, expected) {
    const left = Buffer.from(String(actual || ''), 'utf8');
    const right = Buffer.from(String(expected || ''), 'utf8');
    return left.length === right.length && timingSafeEqual(left, right);
  }

  function unauthorized() {
    return {
      status: 401,
      headers: { 'content-type': 'application/json' },
      body: { ok: false, code: 'UNAUTHORIZED', message: 'X-Auth-Token 缺失或无效' },
    };
  }

  function checkAuth(req) {
    let token;
    try {
      token = configuredToken();
    } catch (error) {
      return {
        status: 503,
        headers: { 'content-type': 'application/json' },
        body: { ok: false, code: 'BRIDGE_NOT_CONFIGURED', message: error.message },
      };
    }
    const headers = req.headers || {};
    const supplied = headers['x-auth-token'] || headers['X-Auth-Token'];
    if (!tokenMatches(supplied, token)) return unauthorized();
    return null;
  }

  // Never expose frp token or full config to QQ users.
  function sanitizeFrpStatus(status) {
    if (!status || typeof status !== 'object') return status;
    return {
      available: Boolean(status.available),
      running: Boolean(status.running),
      pid: status.pid ?? null,
      configPath: status.configPath ?? null,
      error: status.error ?? null,
    };
  }

  const router = ctx.createRouter();

  router.get('/status', async (req) => {
    const denied = checkAuth(req);
    if (denied) return denied;
    const stats = await ctx.system.getStats();
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { ok: true, service: 'cloudbox', bridge: manifest.name, stats },
    };
  });

  router.get('/bans', async (req) => {
    const denied = checkAuth(req);
    if (denied) return denied;
    const bans = await ctx.security.getBannedList();
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { ok: true, bans },
    };
  });

  router.post('/settings', async (req) => {
    const denied = checkAuth(req);
    if (denied) return denied;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (key === '') {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { ok: false, code: 'INVALID_KEY', message: '缺少 key' },
      };
    }
    try {
      const value = body.value;
      await ctx.settings.set(key, value);
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: { ok: true, key, value },
      };
    } catch (error) {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { ok: false, code: 'SETTING_REJECTED', message: error instanceof Error ? error.message : String(error) },
      };
    }
  });

  router.get('/frp', async (req) => {
    const denied = checkAuth(req);
    if (denied) return denied;
    const status = await ctx.frp.status();
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { ok: true, frp: sanitizeFrpStatus(status) },
    };
  });

  router.post('/frp', async (req) => {
    const denied = checkAuth(req);
    if (denied) return denied;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    if (!['start', 'stop', 'restart'].includes(action)) {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { ok: false, code: 'INVALID_FRP_ACTION', message: 'action 只允许 start/stop/restart' },
      };
    }
    try {
      const status = action === 'start'
        ? await ctx.frp.start()
        : action === 'stop'
          ? await ctx.frp.stop()
          : await ctx.frp.restart();
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: { ok: true, action, frp: sanitizeFrpStatus(status) },
      };
    } catch (error) {
      return {
        status: 502,
        headers: { 'content-type': 'application/json' },
        body: { ok: false, code: 'FRP_CONTROL_FAILED', message: error instanceof Error ? error.message : String(error) },
      };
    }
  });

  ctx.registerRouter('', router);

  function webhookUrl() {
    const value = String(configValue('webhookUrl') || '').trim();
    if (!/^https?:\/\//i.test(value)) return null;
    return value;
  }

  async function pushWebhook(event, payload) {
    const url = webhookUrl();
    if (!url) return;
    let token;
    try {
      token = configuredToken();
    } catch {
      return;
    }
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-auth-token': token,
          'user-agent': 'CloudBox-AstrBot-Bridge/1.0',
        },
        body: JSON.stringify({ event, sentAt: new Date().toISOString(), payload }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) ctx.logger.warn(`AstrBot webhook ${event} HTTP ${response.status}`);
    } catch (error) {
      ctx.logger.warn(`AstrBot webhook ${event} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  ctx.on('user.registered', (payload) => { void pushWebhook('user.registered', payload); });
  ctx.on('security.banned', (payload) => { void pushWebhook('security.banned', payload); });

  ctx.logger.info('astrbot-bridge activated');
};
