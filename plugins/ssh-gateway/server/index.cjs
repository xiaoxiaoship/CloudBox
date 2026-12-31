'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const ssh = require('./ssh.cjs');
const {
  ApiError,
  assertKeys,
  bodyObject,
  fail,
  integerField,
  newId,
  ok,
  route,
  sleep,
  stringField,
} = require('./common.cjs');
const { resolveTargetHost } = require('./network.cjs');
const { createStore } = require('./state.cjs');

const TICKET_APPROVAL_GRACE_MS = 10_000;
const MAX_INPUT_CHARS = 65_536;
const MAX_WS_MESSAGE_CHARS = 70_000;

module.exports = async function activate(ctx) {
  const store = createStore(ctx);
  const tickets = new Map();
  const approvedTickets = new Map();
  const sessions = new Map();
  const connections = new Map();
  const operations = new Map();
  const tokenBuckets = new Map();
  const pendingAudits = new Set();

  function settings() {
    return store.settings;
  }

  function headerValue(req, name) {
    const headers = req && req.headers && typeof req.headers === 'object' ? req.headers : {};
    const wanted = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== wanted) continue;
      if (typeof value === 'string') return value;
      if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
    }
    return null;
  }

  function hashTicket(raw) {
    return createHash('sha256').update(raw, 'utf8').digest('hex');
  }

  function requestOrigin(req) {
    if (req && typeof req.publicOrigin === 'string' && req.publicOrigin !== '') return req.publicOrigin;
    const host = headerValue(req, 'host');
    if (typeof host !== 'string' || host === '') return null;
    return `http://${host}`;
  }

  function parseAuthorization(req) {
    const header = headerValue(req, 'authorization');
    if (header === null || header === '') return null;
    const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
    if (!match) throw new ApiError(401, 'API_TOKEN_INVALID', 'Authorization 必须使用 Bearer API Token');
    return match[1];
  }

  function assertTokenActive(token) {
    if (Number.isFinite(token.revokedAt)) throw new ApiError(401, 'TOKEN_REVOKED', 'API Token 已撤销');
    if (Number.isFinite(token.expiresAt) && token.expiresAt <= Date.now()) {
      throw new ApiError(401, 'TOKEN_EXPIRED', 'API Token 已过期');
    }
  }

  function validateApiToken(rawToken) {
    if (typeof rawToken !== 'string' || rawToken.length < 20 || rawToken.length > 256) {
      throw new ApiError(401, 'API_TOKEN_INVALID', 'API Token 无效');
    }
    const digest = createHash('sha256').update(rawToken, 'utf8').digest();
    let matched = null;
    for (const token of store.data.tokens) {
      if (typeof token.hash !== 'string' || !/^[0-9a-f]{64}$/i.test(token.hash)) continue;
      const expected = Buffer.from(token.hash, 'hex');
      if (expected.length === digest.length && timingSafeEqual(expected, digest)) matched = token;
    }
    if (matched === null) throw new ApiError(401, 'API_TOKEN_INVALID', 'API Token 无效');
    assertTokenActive(matched);
    return matched;
  }

  async function resolveUserAuth(req) {
    if (req.user && Number.isSafeInteger(req.user.id) && req.user.id > 0) {
      return {
        type: 'user',
        channel: 'session',
        user: { id: req.user.id, username: String(req.user.username || ''), role: String(req.user.role || 'user') },
      };
    }
    const token = headerValue(req, 'x-auth-token');
    if (typeof token !== 'string' || token.length < 16 || token.length > 512) return null;
    try {
      const user = await ctx.ui.resolveToken(token);
      if (user && Number.isSafeInteger(user.id) && user.id > 0 && user.status === 'active') {
        return {
          type: 'user',
          channel: 'slot',
          user: { id: user.id, username: String(user.username || ''), role: String(user.role || 'user') },
        };
      }
    } catch {
      // Invalid slot tokens are treated as unauthenticated.
    }
    return null;
  }

  function makeAuthBase(auth, ip) {
    if (auth && auth.type === 'token') {
      return {
        // The host audit table stores API-token callers as system actors;
        // token id/name remain in the structured detail for attribution.
        actorType: 'system',
        actorId: null,
        ip: ip ?? null,
        detail: { apiTokenId: auth.token.id, apiTokenName: auth.token.name },
      };
    }
    if (auth && auth.type === 'user') {
      return {
        actorType: 'user',
        actorId: auth.user.id,
        ip: ip ?? null,
        detail: { userId: auth.user.id, username: auth.user.username, authChannel: auth.channel },
      };
    }
    return { actorType: 'anonymous', actorId: null, ip: ip ?? null, detail: {} };
  }

  function makeAdminBase(admin, ip) {
    return {
      actorType: 'admin',
      actorId: admin.id,
      ip: ip ?? null,
      detail: { adminUserId: admin.id, adminUsername: admin.username },
    };
  }

  function makeRequestBase(req) {
    if (req.admin === true && req.user && req.user.role === 'admin') return makeAdminBase(req.user, req.ip ?? null);
    if (req.user && Number.isSafeInteger(req.user.id) && req.user.id > 0) {
      return makeAuthBase({
        type: 'user',
        channel: 'session',
        user: { id: req.user.id, username: String(req.user.username || ''), role: String(req.user.role || 'user') },
      }, req.ip ?? null);
    }
    return makeAuthBase(null, req.ip ?? null);
  }

  function auditWith(base, action, result, fields = {}, extra = {}) {
    const detail = {
      ...(base && base.detail ? base.detail : {}),
      ...(fields.detail && typeof fields.detail === 'object' ? fields.detail : {}),
    };
    for (const key of ['targetId', 'targetName', 'sessionId', 'operationId', 'exitCode', 'signal', 'errorCode', 'error', 'reason', 'durationMs', 'fingerprint', 'expectedFingerprint', 'actualFingerprint']) {
      if (fields[key] !== undefined) detail[key] = fields[key];
    }
    const event = {
      actorType: base?.actorType ?? 'system',
      actorId: base?.actorId ?? null,
      action,
      result,
      targetType: fields.targetId ? 'ssh-target' : null,
      targetId: fields.targetId ?? null,
      ip: extra.ip ?? base?.ip ?? null,
      detail,
    };
    const promise = (async () => {
      try {
        await ctx.audit.record(event);
      } catch (error) {
        ctx.logger.warn('ssh-gateway audit write failed', error && typeof error.message === 'string' ? error.message : 'unknown');
      }
    })();
    pendingAudits.add(promise);
    promise.finally(() => pendingAudits.delete(promise)).catch(() => {});
    return promise;
  }

  function asApiError(error, fallbackCode = 'INTERNAL_ERROR') {
    if (error instanceof ApiError) return error;
    ctx.logger.error('ssh-gateway internal failure', fallbackCode);
    return new ApiError(500, fallbackCode, 'SSH 网关内部错误');
  }

  function purgeTickets() {
    const now = Date.now();
    for (const [hash, ticket] of tickets) if (ticket.expiresAt <= now) tickets.delete(hash);
    for (const [hash, entry] of approvedTickets) {
      if (entry.approvedAt + TICKET_APPROVAL_GRACE_MS <= now || entry.ticket.expiresAt <= now) approvedTickets.delete(hash);
    }
  }

  function issueTicket(kind, target, subject, expectedOrigin, ip) {
    purgeTickets();
    if (typeof expectedOrigin !== 'string' || expectedOrigin === '') {
      throw new ApiError(400, 'ORIGIN_UNAVAILABLE', '无法确定当前请求来源');
    }
    const raw = randomBytes(32).toString('base64url');
    const hash = hashTicket(raw);
    const now = Date.now();
    const ttl = settings().ticketTtlMs;
    const expiresAt = now + ttl;
    tickets.set(hash, { kind, targetId: target.id, subject, expectedOrigin, ip: ip ?? null, issuedAt: now, expiresAt });
    return { ticket: raw, expiresAt, ticketTtlMs: ttl };
  }

  function ticketOriginAllowed(ticket, origin) {
    if (ticket.kind === 'slot') return origin === 'null';
    if (ticket.kind === 'session') return typeof origin === 'string' && origin !== 'null' && origin === ticket.expectedOrigin;
    if (ticket.kind === 'token') return origin === null || (typeof origin === 'string' && origin !== 'null' && origin === ticket.expectedOrigin);
    return false;
  }

  async function validateTicketSubject(ticket) {
    if (ticket.subject.type === 'user') {
      const user = await ctx.user.getInfo(ticket.subject.userId);
      if (!user || user.status !== 'active') throw new ApiError(401, 'USER_DISABLED', 'CloudBox 用户不可用，请重新登录');
      const target = store.findTarget(ticket.targetId);
      if (target === null) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
      if (!target.enabled) throw new ApiError(403, 'TARGET_DISABLED', 'SSH 目标已禁用');
      return;
    }
    const token = store.findToken(ticket.subject.tokenId);
    if (token === null) throw new ApiError(401, 'TOKEN_INVALID', 'API Token 无效');
    assertTokenActive(token);
    if (token.permissions?.connect !== true) throw new ApiError(403, 'TOKEN_PERMISSION_DENIED', '该 API Token 没有 connect 权限');
    if (!Array.isArray(token.configIds) || !token.configIds.includes(ticket.targetId)) {
      throw new ApiError(403, 'TARGET_NOT_ALLOWED', '该 API Token 不允许访问此 SSH 目标');
    }
    const target = store.findTarget(ticket.targetId);
    if (target === null) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
    if (!target.enabled) throw new ApiError(403, 'TARGET_DISABLED', 'SSH 目标已禁用');
  }

  function enforceTokenRate(token) {
    const limit = token.rateLimit || {
      maxRequests: settings().tokenRateLimitMax,
      windowSeconds: settings().tokenRateLimitWindowSeconds,
    };
    const maxRequests = Number.isSafeInteger(limit.maxRequests) && limit.maxRequests > 0 ? limit.maxRequests : settings().tokenRateLimitMax;
    const windowSeconds = Number.isSafeInteger(limit.windowSeconds) && limit.windowSeconds > 0 ? limit.windowSeconds : settings().tokenRateLimitWindowSeconds;
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    let bucket = tokenBuckets.get(token.id);
    if (!bucket || now - bucket.start >= windowMs) {
      bucket = { start: now, count: 0 };
      tokenBuckets.set(token.id, bucket);
    }
    if (bucket.count >= maxRequests) {
      const retrySeconds = Math.max(1, Math.ceil((bucket.start + windowMs - now) / 1000));
      throw new ApiError(429, 'RATE_LIMITED', 'API Token 请求过于频繁，请稍后重试', { 'retry-after': String(retrySeconds) });
    }
    bucket.count += 1;
    if (tokenBuckets.size > 2_000) {
      for (const [id, value] of tokenBuckets) if (now - value.start >= windowMs) tokenBuckets.delete(id);
    }
  }

  function countOperations(predicate) {
    let count = 0;
    for (const operation of operations.values()) if (predicate(operation)) count += 1;
    return count;
  }

  function canRegisterOperation(target, token) {
    if (operations.size >= settings().maxConcurrent) return false;
    const targetActive = countOperations((operation) => operation.targetId === target.id);
    if (target.maxConcurrent > 0 && targetActive >= target.maxConcurrent) return false;
    if (token) {
      const tokenActive = countOperations((operation) => operation.tokenId === token.id);
      if (tokenActive >= token.maxConcurrent) return false;
    }
    return true;
  }

  function releaseOperation(id) {
    operations.delete(id);
  }

  function cancelOperation(operation, code, errorMessage) {
    try {
      operation.cancel(code, errorMessage);
    } catch {
      // Cleanup is best effort; the operation's own finally block releases slots.
    }
  }

  function cancelOperations(predicate, code, errorMessage) {
    for (const operation of [...operations.values()]) {
      if (predicate(operation)) cancelOperation(operation, code, errorMessage);
    }
  }

  async function buildAuth(target) {
    if (target.authType === 'privateKey') {
      const privateKey = await store.decrypt(target.privateKeyCipher);
      if (privateKey === '') throw new ApiError(409, 'CREDENTIAL_UNAVAILABLE', '目标私钥凭据不可用，请管理员重新填写');
      const passphrase = target.passphraseCipher ? await store.decrypt(target.passphraseCipher) : '';
      return { privateKey, ...(passphrase ? { passphrase } : {}) };
    }
    const password = await store.decrypt(target.passwordCipher);
    if (password === '') throw new ApiError(409, 'CREDENTIAL_UNAVAILABLE', '目标密码凭据不可用，请管理员重新填写');
    return { password };
  }

  function hostKeyCallbacks(target, base, operationId, ip) {
    return {
      onHostKey: (info) => {
        store.setHostKey(target.id, {
          fingerprint: info.fingerprint,
          algorithm: info.algorithm,
          firstSeenAt: Date.now(),
          pinnedAt: null,
          pinnedBy: null,
        });
        void auditWith(base, 'hostkey.firstTrust', 'success', {
          targetId: target.id,
          targetName: target.name,
          sessionId: operationId,
          fingerprint: info.fingerprint,
          detail: { algorithm: info.algorithm },
        }, { ip });
      },
      onHostKeyMismatch: (info, pinned) => {
        void auditWith(base, 'hostkey.mismatch', 'denied', {
          targetId: target.id,
          targetName: target.name,
          sessionId: operationId,
          expectedFingerprint: pinned.fingerprint,
          actualFingerprint: info.fingerprint,
          errorCode: 'HOST_KEY_MISMATCH',
          error: 'SSH 主机密钥与已记录的指纹不一致',
        }, { ip });
      },
    };
  }

  function runtimeSummary() {
    const activeSessions = countOperations((operation) => operation.kind === 'session');
    const activeExecs = countOperations((operation) => operation.kind === 'exec');
    const targetList = store.data.targets;
    const current = settings();
    return {
      version: ctx.manifest.version,
      running: true,
      enabled: true,
      targets: {
        total: targetList.length,
        enabled: targetList.filter((target) => target.enabled === true).length,
      },
      sessions: { active: activeSessions, max: settings().maxConcurrent },
      execs: { active: activeExecs, max: settings().maxConcurrent },
      operations: { active: operations.size, max: settings().maxConcurrent },
      tickets: { active: tickets.size + approvedTickets.size },
      // Status is readable by normal users and API tokens; keep the protected
      // host/IP list admin-only (it is returned by /admin/settings instead).
      settings: {
        idleTimeoutMs: current.idleTimeoutMs,
        maxSessionDurationMs: current.maxSessionDurationMs,
        execTimeoutMs: current.execTimeoutMs,
        connectTimeoutMs: current.connectTimeoutMs,
        maxConcurrent: current.maxConcurrent,
        maxExecOutputBytes: current.maxExecOutputBytes,
        ticketTtlMs: current.ticketTtlMs,
        tokenRateLimitMax: current.tokenRateLimitMax,
        tokenRateLimitWindowSeconds: current.tokenRateLimitWindowSeconds,
        tokenMaxConcurrent: current.tokenMaxConcurrent,
      },
    };
  }

  function requireAdmin(req) {
    if (req.admin !== true || !req.user || req.user.role !== 'admin' || !Number.isSafeInteger(req.user.id)) {
      throw new ApiError(403, 'ADMIN_REQUIRED', '仅管理员可以管理 SSH 网关');
    }
    return { id: req.user.id, username: String(req.user.username || '') };
  }

  function adminRoute(handler) {
    return async (req) => {
      const fallbackBase = makeRequestBase(req);
      try {
        const admin = requireAdmin(req);
        const base = makeAdminBase(admin, req.ip ?? null);
        return await handler(req, admin, base);
      } catch (error) {
        const apiError = asApiError(error, 'ADMIN_OPERATION_FAILED');
        await auditWith(fallbackBase, 'admin.denied', 'denied', {
          errorCode: apiError.code,
          error: apiError.message,
          detail: { method: req.method, path: req.path },
        });
        return fail(apiError.status, apiError.code, apiError.message, apiError.headers);
      }
    };
  }

  function pathSegments(req) {
    const segments = [];
    for (const part of String(req.path || '').split('/').filter(Boolean)) {
      try { segments.push(decodeURIComponent(part)); } catch { segments.push(part); }
    }
    return segments;
  }

  async function handleTargets(req) {
    const rawBearer = parseAuthorization(req);
    let auth;
    let token = null;
    if (rawBearer !== null) {
      token = validateApiToken(rawBearer);
      auth = { type: 'token', token };
    } else {
      auth = await resolveUserAuth(req);
      if (auth === null) throw new ApiError(401, 'UNAUTHORIZED', '请先登录 CloudBox');
    }
    const targets = store.data.targets.filter((target) => target.enabled === true && (
      token === null ? true : Array.isArray(token.configIds) && token.configIds.includes(target.id)
    ));
    return ok({ targets: targets.map((target) => store.publicTarget(target)) });
  }

  async function handleStatus(req) {
    const rawBearer = parseAuthorization(req);
    let auth;
    let token = null;
    if (rawBearer !== null) {
      token = validateApiToken(rawBearer);
      auth = { type: 'token', token };
    } else {
      auth = await resolveUserAuth(req);
      if (auth === null) throw new ApiError(401, 'UNAUTHORIZED', '请先登录 CloudBox');
    }
    const summary = runtimeSummary();
    const tokenLimits = token === null ? null : {
      maxConcurrent: token.maxConcurrent ?? settings().tokenMaxConcurrent,
      maxRequests: token.rateLimit?.maxRequests ?? settings().tokenRateLimitMax,
      windowSeconds: token.rateLimit?.windowSeconds ?? settings().tokenRateLimitWindowSeconds,
      expiresAt: Number.isFinite(token.expiresAt) ? token.expiresAt : null,
    };
    return ok({
      plugin: 'ssh-gateway',
      ...summary,
      auth: auth.type === 'token'
        ? { type: 'token', tokenId: auth.token.id, tokenName: auth.token.name, limits: tokenLimits }
        : { type: 'user', userId: auth.user.id, username: auth.user.username, channel: auth.channel },
      protectedHostCount: settings().protectedHosts.length,
    });
  }

  async function handleConnect(req) {
    let base = makeRequestBase(req);
    let target = null;
    try {
      const rawBearer = parseAuthorization(req);
      let auth;
      let token = null;
      if (rawBearer !== null) {
        token = validateApiToken(rawBearer);
        auth = { type: 'token', token };
      } else {
        auth = await resolveUserAuth(req);
        if (auth === null) throw new ApiError(401, 'UNAUTHORIZED', '请先登录 CloudBox');
      }
      base = makeAuthBase(auth, req.ip ?? null);
      const body = bodyObject(req.body);
      assertKeys(body, new Set(['configId']), ['configId']);
      const configId = stringField(body.configId, 'configId', { min: 1, max: 80 });
      target = store.findTarget(configId);
      if (target === null) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
      if (target.enabled !== true) throw new ApiError(403, 'TARGET_DISABLED', 'SSH 目标已禁用');
      if (token !== null) {
        if (token.permissions?.connect !== true) throw new ApiError(403, 'TOKEN_PERMISSION_DENIED', '该 API Token 没有 connect 权限');
        if (!Array.isArray(token.configIds) || !token.configIds.includes(target.id)) {
          throw new ApiError(403, 'TARGET_NOT_ALLOWED', '该 API Token 不允许访问此 SSH 目标');
        }
        enforceTokenRate(token);
      }
      const expectedOrigin = requestOrigin(req);
      const kind = token !== null ? 'token' : auth.channel === 'session' ? 'session' : 'slot';
      const subject = token !== null
        ? { type: 'token', tokenId: token.id }
        : { type: 'user', userId: auth.user.id, username: auth.user.username };
      const ticket = issueTicket(kind, target, subject, expectedOrigin, req.ip ?? null);
      if (token !== null) store.markTokenUsed(token);
      return ok({
        ticket: ticket.ticket,
        expiresAt: ticket.expiresAt,
        wsPath: '/api/plugins/ssh-gateway/ws',
        target: { id: target.id, name: target.name },
      });
    } catch (error) {
      const apiError = asApiError(error, 'CONNECT_REQUEST_FAILED');
      await auditWith(base, 'connection.denied', 'denied', {
        targetId: target?.id ?? null,
        targetName: target?.name,
        errorCode: apiError.code,
        error: apiError.message,
      });
      throw apiError;
    }
  }

  async function handleExec(req) {
    let base = makeRequestBase(req);
    let target = null;
    let token = null;
    let started = false;
    let operationId = null;
    try {
      const rawBearer = parseAuthorization(req);
      if (rawBearer === null) throw new ApiError(401, 'API_TOKEN_REQUIRED', '/exec 必须使用独立的 API Token（Authorization: Bearer）');
      token = validateApiToken(rawBearer);
      base = makeAuthBase({ type: 'token', token }, req.ip ?? null);
      const body = bodyObject(req.body);
      assertKeys(body, new Set(['configId', 'command', 'timeoutMs']), ['configId', 'command']);
      if (token.permissions?.exec !== true) throw new ApiError(403, 'TOKEN_PERMISSION_DENIED', '该 API Token 没有 exec 权限');
      const configId = stringField(body.configId, 'configId', { min: 1, max: 80 });
      const command = stringField(body.command, 'command', { min: 1, max: 8192, trim: false });
      if (command.includes('\u0000')) throw new ApiError(400, 'INVALID_FIELD', 'command 不能包含空字符');
      target = store.findTarget(configId);
      if (target === null) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
      if (!Array.isArray(token.configIds) || !token.configIds.includes(target.id)) {
        throw new ApiError(403, 'TARGET_NOT_ALLOWED', '该 API Token 不允许访问此 SSH 目标');
      }
      if (target.enabled !== true) throw new ApiError(403, 'TARGET_DISABLED', 'SSH 目标已禁用');
      if (!store.targetHasExecPermission(target, command)) {
        throw new ApiError(403, 'COMMAND_NOT_ALLOWED', '该命令不在目标的白名单中');
      }
      const timeoutMs = body.timeoutMs === undefined
        ? settings().execTimeoutMs
        : integerField(body.timeoutMs, 'timeoutMs', 10, settings().execTimeoutMs);
      enforceTokenRate(token);
      const resolved = await resolveTargetHost(target.host, target.port, settings());
      const auth = await buildAuth(target);
      if (!canRegisterOperation(target, token)) {
        throw new ApiError(429, 'CONCURRENCY_LIMIT', 'SSH 并发已达到上限，请稍后重试');
      }
      store.markTokenUsed(token);
      operationId = newId('exec');
      const callbacks = hostKeyCallbacks(target, base, operationId, req.ip ?? null);
      const handle = ssh.runExec({
        target,
        auth,
        connectHost: resolved.address,
        readyTimeoutMs: settings().connectTimeoutMs,
        onHostKey: callbacks.onHostKey,
        onHostKeyMismatch: callbacks.onHostKeyMismatch,
        command,
        timeoutMs,
        maxOutputBytes: settings().maxExecOutputBytes,
        tokenExpiresAt: Number.isFinite(token.expiresAt) ? token.expiresAt : null,
      });
      operations.set(operationId, {
        id: operationId,
        kind: 'exec',
        targetId: target.id,
        tokenId: token.id,
        cancel: (code) => handle.abort(code),
      });
      started = true;
      await auditWith(base, 'exec.start', 'success', {
        targetId: target.id,
        targetName: target.name,
        operationId,
      });
      try {
        const result = await handle.promise;
        await auditWith(base, 'exec.end', 'success', {
          targetId: target.id,
          targetName: target.name,
          operationId,
          exitCode: result.exitCode,
          signal: result.signal,
          durationMs: result.durationMs,
          detail: { truncated: result.truncated },
        });
        return ok({
          ...result,
          operationId,
          target: { id: target.id, name: target.name },
        });
      } catch (error) {
        const apiError = asApiError(error, 'EXEC_FAILED');
        await auditWith(base, 'exec.end', 'error', {
          targetId: target.id,
          targetName: target.name,
          operationId,
          errorCode: apiError.code,
          error: apiError.message,
        });
        throw apiError;
      } finally {
        releaseOperation(operationId);
      }
    } catch (error) {
      const apiError = asApiError(error, 'EXEC_REQUEST_FAILED');
      if (!started) {
        await auditWith(base, 'exec.denied', 'denied', {
          targetId: target?.id ?? null,
          targetName: target?.name,
          errorCode: apiError.code,
          error: apiError.message,
        });
      }
      throw apiError;
    }
  }

  function sendJson(conn, value) {
    try { conn.send(JSON.stringify(value)); } catch { /* closed */ }
  }

  function closeSocketWithError(conn, code, message) {
    sendJson(conn, { type: 'error', code, message });
    try { conn.close(1008, String(code).slice(0, 120)); } catch { /* already closed */ }
  }

  function friendlyError(code, fallback) {
    const messages = {
      IDLE_TIMEOUT: '会话因空闲超时已断开',
      MAX_SESSION_DURATION: '会话已达到最长持续时间',
      TOKEN_REVOKED: 'API Token 已撤销，会话已终止',
      TOKEN_EXPIRED: 'API Token 已过期，会话已终止',
      TARGET_DISABLED: 'SSH 目标已禁用，会话已终止',
      TARGET_DELETED: 'SSH 目标已删除，会话已终止',
      PLUGIN_STOPPED: 'SSH 网关插件已停止，会话已终止',
      HOST_POLICY_CHANGED: '目标主机已被安全策略禁止，会话已终止',
      HOST_KEY_MISMATCH: 'SSH 主机密钥与已记录的指纹不一致',
      SSH_CONNECTION_LOST: 'SSH 连接已中断',
      SSH_SHELL_FAILED: '无法打开远程交互终端',
      CONCURRENCY_LIMIT: 'SSH 并发已达到上限',
    };
    return messages[code] || fallback || 'SSH 会话已结束';
  }

  function armIdleTimer(session) {
    if (session.idleTimer !== null) clearTimeout(session.idleTimer);
    session.idleTimer = null;
    if (session.ended) return;
    session.idleTimer = setTimeout(() => {
      void finishSession(session, {
        errorCode: 'IDLE_TIMEOUT',
        errorMessage: friendlyError('IDLE_TIMEOUT'),
        result: 'error',
        reason: 'idle_timeout',
      });
    }, settings().idleTimeoutMs);
    session.idleTimer.unref?.();
  }

  function touchSession(session) {
    session.lastActivity = Date.now();
    armIdleTimer(session);
  }

  function armMaxTimer(session) {
    if (session.maxTimer !== null) clearTimeout(session.maxTimer);
    session.maxTimer = setTimeout(() => {
      void finishSession(session, {
        errorCode: 'MAX_SESSION_DURATION',
        errorMessage: friendlyError('MAX_SESSION_DURATION'),
        result: 'error',
        reason: 'max_duration',
      });
    }, settings().maxSessionDurationMs);
    session.maxTimer.unref?.();
  }

  function armTokenExpiry(session) {
    if (session.tokenExpiresAt === null) return;
    const remaining = session.tokenExpiresAt - Date.now();
    session.expiryTimer = setTimeout(() => {
      void finishSession(session, {
        errorCode: 'TOKEN_EXPIRED',
        errorMessage: friendlyError('TOKEN_EXPIRED'),
        result: 'error',
        reason: 'token_expired',
      });
    }, Math.max(1, remaining));
    session.expiryTimer.unref?.();
  }

  async function finishSession(session, options = {}) {
    if (session.ended) return session.finishPromise || Promise.resolve();
    session.ended = true;
    if (session.idleTimer !== null) clearTimeout(session.idleTimer);
    if (session.maxTimer !== null) clearTimeout(session.maxTimer);
    if (session.expiryTimer !== null) clearTimeout(session.expiryTimer);
    session.idleTimer = null;
    session.maxTimer = null;
    session.expiryTimer = null;
    sessions.delete(session.sessionId);
    if (connections.get(session.connectionId) === session) connections.delete(session.connectionId);
    releaseOperation(session.sessionId);

    const errorCode = typeof options.errorCode === 'string' ? options.errorCode : null;
    const result = options.result ?? (errorCode === null ? 'success' : 'error');
    const exitCode = Number.isInteger(options.exitCode) ? options.exitCode : null;
    const signal = typeof options.signal === 'string' ? options.signal : null;
    const reason = typeof options.reason === 'string' ? options.reason : (errorCode || 'closed');
    const errorMessage = errorCode === null ? null : (options.errorMessage || friendlyError(errorCode));
    session.exitCode = exitCode;
    session.signal = signal;
    session.errorCode = errorCode;

    try { session.stream?.close(); } catch { /* channel may already be closed */ }
    try { session.client?.end(); } catch { /* client may already be closed */ }

    const closeCode = options.closeCode ?? (errorCode === null ? 1000 : 1008);
    if (!options.silent) {
      if (errorCode !== null) {
        sendJson(session.conn, { type: 'error', code: errorCode, message: errorMessage });
      }
      sendJson(session.conn, {
        type: 'exit',
        exitCode,
        signal,
        errorCode,
        reason,
      });
      try { session.conn.close(closeCode, String(errorCode || reason).replace(/[^A-Za-z0-9_:-]/g, '_').slice(0, 100)); } catch { /* socket closed */ }
    }

    session.finishPromise = auditWith(session.auditBase, 'connection.end', result, {
      targetId: session.targetId,
      targetName: session.targetName,
      sessionId: session.sessionId,
      exitCode,
      signal,
      errorCode,
      error: errorMessage,
      reason,
      durationMs: Date.now() - session.startedAt,
      detail: { bytesIn: session.bytesIn, bytesOut: session.bytesOut },
    }, { ip: session.ip });
    return session.finishPromise;
  }

  async function openWebSocketSession(conn, meta) {
    const rawTicket = typeof meta?.query?.ticket === 'string' ? meta.query.ticket : '';
    const hash = rawTicket === '' ? null : hashTicket(rawTicket);
    const approved = hash === null ? null : approvedTickets.get(hash);
    if (!approved) {
      closeSocketWithError(conn, 'WS_TICKET_INVALID', 'WebSocket ticket 无效或已使用');
      return;
    }
    approvedTickets.delete(hash);
    const ticket = approved.ticket;
    let session = null;
    let base = makeAuthBase(ticket.subject.type === 'token'
      ? { type: 'token', token: store.findToken(ticket.subject.tokenId) || { id: ticket.subject.tokenId, name: 'unknown' } }
      : { type: 'user', channel: ticket.kind, user: { id: ticket.subject.userId, username: ticket.subject.username || '' } }, meta.ip ?? null);
    let target = null;
    let ip = meta.ip ?? null;
    try {
      await validateTicketSubject(ticket);
      target = store.findTarget(ticket.targetId);
      if (target === null) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
      if (target.enabled !== true) throw new ApiError(403, 'TARGET_DISABLED', 'SSH 目标已禁用');
      const token = ticket.subject.type === 'token' ? store.findToken(ticket.subject.tokenId) : null;
      if (token !== null) base = makeAuthBase({ type: 'token', token }, ip);
      else {
        const user = await ctx.user.getInfo(ticket.subject.userId);
        if (!user) throw new ApiError(401, 'USER_DISABLED', 'CloudBox 用户不可用');
        base = makeAuthBase({
          type: 'user',
          channel: ticket.kind,
          user: { id: user.id, username: String(user.username || '') },
        }, ip);
      }

      const resolved = await resolveTargetHost(target.host, target.port, settings());
      const auth = await buildAuth(target);
      if (!canRegisterOperation(target, token)) {
        throw new ApiError(429, 'CONCURRENCY_LIMIT', friendlyError('CONCURRENCY_LIMIT'));
      }
      const sessionId = newId('sess');
      session = {
        sessionId,
        connectionId: conn.id,
        conn,
        targetId: target.id,
        targetName: target.name,
        tokenId: token?.id ?? null,
        tokenExpiresAt: token && Number.isFinite(token.expiresAt) ? token.expiresAt : null,
        ip,
        auditBase: base,
        startedAt: Date.now(),
        lastActivity: Date.now(),
        cols: 80,
        rows: 24,
        bytesIn: 0,
        bytesOut: 0,
        ended: false,
        client: null,
        stream: null,
        idleTimer: null,
        maxTimer: null,
        expiryTimer: null,
        finishPromise: null,
        exitCode: null,
        signal: null,
        errorCode: null,
      };
      sessions.set(sessionId, session);
      connections.set(conn.id, session);
      operations.set(sessionId, {
        id: sessionId,
        kind: 'session',
        targetId: target.id,
        tokenId: token?.id ?? null,
        cancel: (code, message) => {
          void finishSession(session, {
            errorCode: code,
            errorMessage: message || friendlyError(code),
            result: 'error',
            reason: String(code || 'cancelled').toLowerCase(),
            closeCode: code === 'PLUGIN_STOPPED' ? 1001 : 1008,
          });
        },
      });
      armMaxTimer(session);
      armIdleTimer(session);
      armTokenExpiry(session);
      await auditWith(base, 'connection.start', 'success', {
        targetId: target.id,
        targetName: target.name,
        sessionId,
      }, { ip });

      const callbacks = hostKeyCallbacks(target, base, sessionId, ip);
      const opened = await ssh.openShell({
        target,
        auth,
        connectHost: resolved.address,
        readyTimeoutMs: settings().connectTimeoutMs,
        onHostKey: callbacks.onHostKey,
        onHostKeyMismatch: callbacks.onHostKeyMismatch,
        onClient: (client) => { session.client = client; },
        cols: session.cols,
        rows: session.rows,
      });
      if (session.ended) {
        try { opened.client.end(); } catch { /* already closed */ }
        return;
      }
      session.client = opened.client;
      session.stream = opened.stream;
      attachShellStream(session);
      sendJson(conn, {
        type: 'ready',
        sessionId,
        target: { id: target.id, name: target.name },
        cols: session.cols,
        rows: session.rows,
        maxSessionDurationMs: settings().maxSessionDurationMs,
        idleTimeoutMs: settings().idleTimeoutMs,
      });
    } catch (error) {
      const apiError = asApiError(error, 'CONNECTION_FAILED');
      if (session !== null) {
        await finishSession(session, {
          errorCode: apiError.code,
          errorMessage: apiError.message,
          result: 'error',
          reason: 'connect_failed',
        });
      } else {
        await auditWith(base, 'connection.denied', 'denied', {
          targetId: target?.id ?? ticket.targetId,
          targetName: target?.name,
          errorCode: apiError.code,
          error: apiError.message,
        }, { ip });
        closeSocketWithError(conn, apiError.code, apiError.message);
      }
    }
  }

  function attachShellStream(session) {
    const stream = session.stream;
    const decoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    const writeOutput = (text) => {
      if (text === '' || session.ended) return;
      session.bytesOut += Buffer.byteLength(text, 'utf8');
      sendJson(session.conn, { type: 'output', data: text });
      touchSession(session);
    };
    stream.on('data', (chunk) => writeOutput(decoder.write(chunk)));
    if (stream.stderr) {
      stream.stderr.on('data', (chunk) => writeOutput(stderrDecoder.write(chunk)));
      stream.stderr.on('error', () => {});
    }
    stream.on('error', () => {
      if (!session.ended) {
        void finishSession(session, {
          errorCode: 'SSH_SHELL_FAILED',
          errorMessage: friendlyError('SSH_SHELL_FAILED'),
          result: 'error',
          reason: 'shell_error',
        });
      }
    });
    stream.on('close', (code, signal) => {
      if (session.ended) return;
      writeOutput(decoder.end());
      writeOutput(stderrDecoder.end());
      void finishSession(session, {
        exitCode: Number.isInteger(code) ? code : null,
        signal: typeof signal === 'string' ? signal : null,
        reason: 'remote_exit',
        result: 'success',
      });
    });
    session.client.on('error', () => {
      if (!session.ended) {
        void finishSession(session, {
          errorCode: 'SSH_CONNECTION_LOST',
          errorMessage: friendlyError('SSH_CONNECTION_LOST'),
          result: 'error',
          reason: 'connection_lost',
        });
      }
    });
    session.client.on('close', () => {
      if (session.ended) return;
      const check = setTimeout(() => {
        if (session.ended) return;
        void finishSession(session, {
          errorCode: 'SSH_CONNECTION_LOST',
          errorMessage: friendlyError('SSH_CONNECTION_LOST'),
          result: 'error',
          reason: 'connection_lost',
        });
      }, 100);
      check.unref?.();
    });
  }

  function handleSessionMessage(conn, data, isBinary) {
    const session = connections.get(conn.id);
    if (!session || session.ended) return;
    if (isBinary) {
      sendJson(conn, { type: 'error', code: 'INVALID_MESSAGE', message: '仅支持 JSON 文本消息' });
      return;
    }
    if (typeof data !== 'string' || data.length > MAX_WS_MESSAGE_CHARS) {
      sendJson(conn, { type: 'error', code: 'MESSAGE_TOO_LARGE', message: '终端消息过大' });
      return;
    }
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      sendJson(conn, { type: 'error', code: 'INVALID_MESSAGE', message: '终端消息不是合法 JSON' });
      return;
    }
    if (message === null || typeof message !== 'object' || Array.isArray(message)) return;
    if (message.type === 'input') {
      if (typeof message.data !== 'string' || message.data.length > MAX_INPUT_CHARS) {
        sendJson(conn, { type: 'error', code: 'INVALID_INPUT', message: '终端输入不合法或过大' });
        return;
      }
      if (session.stream && !session.ended) {
        session.bytesIn += Buffer.byteLength(message.data, 'utf8');
        try { session.stream.write(message.data); } catch { /* stream close follows */ }
        touchSession(session);
      }
      return;
    }
    if (message.type === 'resize') {
      const cols = Number(message.cols);
      const rows = Number(message.rows);
      if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || cols > 1000 || rows < 1 || rows > 500) {
        sendJson(conn, { type: 'error', code: 'INVALID_RESIZE', message: '终端尺寸不合法' });
        return;
      }
      session.cols = cols;
      session.rows = rows;
      if (session.stream && !session.ended) {
        try { session.stream.setWindow(rows, cols, 0, 0); } catch { /* best effort */ }
        touchSession(session);
      }
      return;
    }
    if (message.type === 'ping') {
      sendJson(conn, { type: 'pong', time: Date.now() });
    }
  }

  function handleSessionClose(conn, code, reason) {
    const session = connections.get(conn.id);
    if (!session) return;
    if (code === 1001 || reason === 'PLUGIN_STOPPED') {
      void finishSession(session, {
        errorCode: 'PLUGIN_STOPPED',
        errorMessage: friendlyError('PLUGIN_STOPPED'),
        result: 'error',
        reason: 'plugin_stopped',
        silent: true,
        closeCode: 1001,
      });
      return;
    }
    void finishSession(session, {
      reason: 'client_disconnected',
      result: 'success',
      closeCode: 1000,
    });
  }

  async function handleAdminOverview(req, admin, base) {
    return ok({
      runtime: runtimeSummary(),
      targetCount: store.data.targets.length,
      tokenCount: store.data.tokens.length,
      settings: { ...settings() },
    });
  }

  async function handleAdminTargets(req, admin, base) {
    return ok({ targets: store.data.targets.map((target) => store.adminTarget(target)) });
  }

  async function handleAdminTargetCreate(req, admin, base) {
    const input = bodyObject(req.body);
    const target = await store.createTarget(input);
    await auditWith(base, 'target.create', 'success', {
      targetId: target.id,
      targetName: target.name,
      detail: {
        host: target.host,
        port: target.port,
        authType: target.authType,
        enabled: target.enabled,
      },
    });
    return ok({ target: store.adminTarget(target) }, 201);
  }

  async function handleAdminTargetUpdate(req, admin, base) {
    if (req.method !== 'PUT') {
      // POST is accepted as a compatibility alias.
    }
    const target = await store.updateTarget(pathSegments(req)[2], bodyObject(req.body));
    if (target.enabled !== true) {
      cancelOperations((operation) => operation.targetId === target.id, 'TARGET_DISABLED', friendlyError('TARGET_DISABLED'));
    }
    await auditWith(base, 'target.update', 'success', {
      targetId: target.id,
      targetName: target.name,
      detail: {
        host: target.host,
        port: target.port,
        authType: target.authType,
        enabled: target.enabled,
        fields: Object.keys(req.body || {}).filter((key) => !['password', 'privateKey', 'passphrase'].includes(key)),
        credentialsUpdated: ['password', 'privateKey', 'passphrase'].some((key) => typeof req.body?.[key] === 'string' && req.body[key] !== ''),
      },
    });
    return ok({ target: store.adminTarget(target) });
  }

  async function handleAdminTargetDelete(req, admin, base) {
    if (req.body !== undefined && req.body !== null) assertKeys(bodyObject(req.body), new Set());
    const id = pathSegments(req)[2];
    const existing = store.findTarget(id);
    if (existing === null) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
    cancelOperations((operation) => operation.targetId === id, 'TARGET_DELETED', friendlyError('TARGET_DELETED'));
    const target = store.deleteTarget(id);
    await auditWith(base, 'target.delete', 'success', {
      targetId: target.id,
      targetName: target.name,
      detail: { host: target.host, port: target.port },
    });
    return ok({ deleted: { id: target.id, name: target.name } });
  }

  async function handleAdminHostKeyPin(req, admin, base) {
    const input = req.body === undefined || req.body === null ? {} : bodyObject(req.body);
    assertKeys(input, new Set(['fingerprint']));
    const fingerprint = input.fingerprint === undefined
      ? undefined
      : stringField(input.fingerprint, 'fingerprint', { min: 1, max: 200 });
    const target = store.pinHostKey(pathSegments(req)[2], fingerprint, admin.id);
    await auditWith(base, 'hostkey.pin', 'success', {
      targetId: target.id,
      targetName: target.name,
      fingerprint: target.hostKey.fingerprint,
    });
    return ok({ target: store.adminTarget(target) });
  }

  async function handleAdminHostKeyReset(req, admin, base) {
    if (req.body !== undefined && req.body !== null) assertKeys(bodyObject(req.body), new Set());
    const target = store.clearHostKey(pathSegments(req)[2]);
    await auditWith(base, 'hostkey.reset', 'success', {
      targetId: target.id,
      targetName: target.name,
    });
    return ok({ target: store.adminTarget(target) });
  }

  async function handleAdminTokens(req, admin, base) {
    return ok({ tokens: store.data.tokens.map((token) => store.adminToken(token)) });
  }

  async function handleAdminTokenCreate(req, admin, base) {
    const { token, rawToken } = store.createToken(bodyObject(req.body));
    await auditWith(base, 'token.create', 'success', {
      targetId: null,
      detail: {
        tokenId: token.id,
        tokenName: token.name,
        configIds: token.configIds,
        permissions: token.permissions,
        rateLimit: token.rateLimit,
        maxConcurrent: token.maxConcurrent,
        expiresAt: token.expiresAt,
      },
    });
    return responseWithStatus(201, {
      ok: true,
      token: store.adminToken(token),
      secret: rawToken,
      warning: 'Token 明文只返回这一次，请立即妥善保存；服务端只保存哈希。',
    });
  }

  async function handleAdminTokenRevoke(req, admin, base) {
    if (req.body !== undefined && req.body !== null) assertKeys(bodyObject(req.body), new Set());
    const id = pathSegments(req)[2];
    const token = store.revokeToken(id);
    cancelOperations((operation) => operation.tokenId === id, 'TOKEN_REVOKED', friendlyError('TOKEN_REVOKED'));
    await auditWith(base, 'token.revoke', 'success', {
      detail: { tokenId: token.id, tokenName: token.name },
    });
    return ok({ token: store.adminToken(token) });
  }

  async function handleAdminSettingsGet(req, admin, base) {
    return ok({ settings: { ...settings() } });
  }

  async function handleAdminSettingsUpdate(req, admin, base) {
    const input = bodyObject(req.body);
    const next = store.updateSettings(input);
    if (input.protectedHosts !== undefined) {
      for (const operation of [...operations.values()]) {
        const target = store.findTarget(operation.targetId);
        if (target === null) continue;
        try {
          await resolveTargetHost(target.host, target.port, next);
        } catch {
          cancelOperation(operation, 'HOST_POLICY_CHANGED', friendlyError('HOST_POLICY_CHANGED'));
        }
      }
    }
    await auditWith(base, 'settings.update', 'success', { detail: { keys: Object.keys(input) } });
    return ok({ settings: { ...next } });
  }

  async function handleAdminAudit(req, admin, base) {
    const limitRaw = req.query?.limit === undefined ? 100 : Number(req.query.limit);
    const offsetRaw = req.query?.offset === undefined ? 0 : Number(req.query.offset);
    if (!Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 500) throw new ApiError(400, 'INVALID_QUERY', 'limit 必须是 1-500');
    if (!Number.isSafeInteger(offsetRaw) || offsetRaw < 0) throw new ApiError(400, 'INVALID_QUERY', 'offset 不合法');
    const events = await ctx.audit.list({ limit: limitRaw, offset: offsetRaw });
    return ok({ events: Array.isArray(events) ? events : [] });
  }

  function responseWithStatus(status, body, headers = {}) {
    return {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
      body,
    };
  }

  const router = ctx.createRouter();
  router.get('/targets', route(handleTargets, ctx));
  router.post('/connect', route(handleConnect, ctx));
  router.post('/exec', route(handleExec, ctx));
  router.get('/status', route(handleStatus, ctx));

  router.get('/admin/overview', adminRoute(handleAdminOverview));
  router.get('/admin/targets', adminRoute(handleAdminTargets));
  router.post('/admin/targets', adminRoute(handleAdminTargetCreate));
  router.put('/admin/targets/:id', adminRoute(handleAdminTargetUpdate));
  router.post('/admin/targets/:id', adminRoute(handleAdminTargetUpdate));
  router.delete('/admin/targets/:id', adminRoute(handleAdminTargetDelete));
  router.post('/admin/targets/:id/hostkey/pin', adminRoute(handleAdminHostKeyPin));
  router.post('/admin/targets/:id/hostkey/reset', adminRoute(handleAdminHostKeyReset));
  router.get('/admin/tokens', adminRoute(handleAdminTokens));
  router.post('/admin/tokens', adminRoute(handleAdminTokenCreate));
  router.post('/admin/tokens/:id/revoke', adminRoute(handleAdminTokenRevoke));
  router.get('/admin/settings', adminRoute(handleAdminSettingsGet));
  router.put('/admin/settings', adminRoute(handleAdminSettingsUpdate));
  router.post('/admin/settings', adminRoute(handleAdminSettingsUpdate));
  router.get('/admin/audit', adminRoute(handleAdminAudit));
  ctx.registerRouter('', router);

  ctx.registerWebSocket('/ws', {
    async authorize(meta) {
      const rawTicket = typeof meta?.query?.ticket === 'string' ? meta.query.ticket : '';
      const hash = rawTicket === '' ? null : hashTicket(rawTicket);
      const ticket = hash === null ? null : tickets.get(hash);
      if (!ticket) {
        return { ok: false, status: 401, code: 'WS_TICKET_INVALID', message: 'WebSocket ticket 无效或已使用' };
      }
      if (ticket.expiresAt <= Date.now()) {
        tickets.delete(hash);
        return { ok: false, status: 401, code: 'WS_TICKET_EXPIRED', message: 'WebSocket ticket 已过期' };
      }
      if (!ticketOriginAllowed(ticket, meta.origin)) {
        return { ok: false, status: 403, code: 'WS_ORIGIN_REJECTED', message: 'WebSocket 来源校验失败' };
      }
      try {
        await validateTicketSubject(ticket);
      } catch (error) {
        tickets.delete(hash);
        const apiError = asApiError(error, 'WS_TICKET_INVALID');
        return { ok: false, status: apiError.status, code: apiError.code, message: apiError.message };
      }
      tickets.delete(hash);
      approvedTickets.set(hash, { ticket, approvedAt: Date.now() });
      return { ok: true };
    },
    onOpen(conn, meta) {
      void openWebSocketSession(conn, meta).catch((error) => {
        const apiError = asApiError(error, 'CONNECTION_FAILED');
        closeSocketWithError(conn, apiError.code, apiError.message);
      });
    },
    onMessage(conn, data, isBinary) {
      handleSessionMessage(conn, data, isBinary);
    },
    onClose(conn, code, reason) {
      handleSessionClose(conn, code, reason);
    },
  });

  const cleanupTimer = setInterval(() => {
    purgeTickets();
    const now = Date.now();
    for (const [id, bucket] of tokenBuckets) {
      const token = store.findToken(id);
      const windowMs = ((token?.rateLimit?.windowSeconds ?? settings().tokenRateLimitWindowSeconds) * 1000);
      if (now - bucket.start >= windowMs) tokenBuckets.delete(id);
    }
  }, 15_000);
  cleanupTimer.unref?.();

  await ctx.ui.registerComponent({
    id: 'ssh-gateway-terminal',
    title: 'SSH 网关',
    icon: 'terminal',
    position: 'sidebar',
  });
  ctx.logger.info('ssh-gateway activated');

  return async function deactivate() {
    clearInterval(cleanupTimer);
    tickets.clear();
    approvedTickets.clear();
    const sessionFinishes = [];
    for (const session of [...sessions.values()]) {
      sessionFinishes.push(finishSession(session, {
        errorCode: 'PLUGIN_STOPPED',
        errorMessage: friendlyError('PLUGIN_STOPPED'),
        result: 'error',
        reason: 'plugin_stopped',
        closeCode: 1001,
      }));
    }
    for (const operation of [...operations.values()]) {
      if (operation.kind === 'exec') cancelOperation(operation, 'PLUGIN_STOPPED', friendlyError('PLUGIN_STOPPED'));
    }
    await Promise.allSettled(sessionFinishes);
    // Give in-flight HTTP operations a brief chance to run their finally blocks
    // and write their audit events before the child exits.
    const deadline = Date.now() + 300;
    while (operations.size > 0 && Date.now() < deadline) await sleep(10);
    await Promise.allSettled([...pendingAudits]);
  };
};
