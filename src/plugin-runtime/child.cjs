/* CloudBox plugin child runtime (CommonJS; forked, never required by main). */
'use strict';

const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const pluginDir = process.argv[2] || '';
const storageDir = process.argv[3] || '';
if (!pluginDir || !storageDir) process.exit(2);
mkdirSync(storageDir, { recursive: true });

const manifest = JSON.parse(readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));

function send(message) {
  if (process.send) process.send(message);
}
function normalizePart(value) {
  const trimmed = String(value || '').trim();
  if (trimmed === '' || trimmed === '/') return '';
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
}
function createRouter() {
  const routes = [];
  const register = (method) => (routePath, handler) => {
    routes.push({ method, path: normalizePart(routePath), handler });
  };
  return {
    routes,
    get: register('GET'),
    post: register('POST'),
    put: register('PUT'),
    patch: register('PATCH'),
    delete: register('DELETE'),
    all: register('ALL'),
  };
}
const routes = [];
const wsRoutes = new Map();
const aiHandlers = new Map();
const eventHandlers = new Map();
const configFile = path.join(storageDir, 'config.json');
function readConfig() {
  try {
    return JSON.parse(readFileSync(configFile, 'utf8'));
  } catch {
    return {};
  }
}
function safeStoragePath(name) {
  const target = path.resolve(storageDir, name);
  const rel = path.relative(storageDir, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('非法的插件存储路径');
  return target;
}
let rpcSeq = 0;
const rpcPending = new Map();
function callHost(method, ...args) {
  const id = String(++rpcSeq);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { rpcPending.delete(id); reject(new Error('插件宿主请求超时')); }, 15_000);
    rpcPending.set(id, { resolve, reject, timer });
    send({ type: 'context-request', id, method, args });
  });
}
function cronFieldMatch(field, value, min, max) {
  for (const part of String(field).split(',')) {
    const [range, stepRaw] = part.split('/');
    const step = Math.max(1, Number(stepRaw) || 1);
    const [startRaw, endRaw] = range.split('-');
    const start = startRaw === '*' ? min : Number(startRaw);
    const end = endRaw === undefined ? (startRaw === '*' ? max : start) : Number(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (value >= start && value <= end && (value - start) % step === 0) return true;
  }
  return false;
}
function cronMatches(expression, date) {
  const fields = String(expression).trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute, hour, day, month, weekday] = fields;
  return cronFieldMatch(minute, date.getMinutes(), 0, 59) && cronFieldMatch(hour, date.getHours(), 0, 23) && cronFieldMatch(day, date.getDate(), 1, 31) && cronFieldMatch(month, date.getMonth() + 1, 1, 12) && cronFieldMatch(weekday, date.getDay(), 0, 6);
}
const cronJobs = [];
setInterval(() => {
  const now = new Date();
  for (const job of cronJobs) {
    if (cronMatches(job.expression, now) && job.lastMinute !== now.getMinutes()) {
      job.lastMinute = now.getMinutes();
      try { Promise.resolve(job.handler()).catch((error) => send({ type: 'log', level: 'error', args: [String(error)] })); } catch (error) { send({ type: 'log', level: 'error', args: [String(error)] }); }
    }
  }
}, 30_000).unref();

const ctx = {
  manifest,
  config: {
    get(key, fallback = null) { const config = readConfig(); return Object.prototype.hasOwnProperty.call(config, key) ? config[key] : fallback; },
    set(key, value) { const config = readConfig(); config[key] = value; writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8'); },
  },
  schedule(expression, handler) { if (typeof expression !== 'string' || typeof handler !== 'function') throw new Error('schedule 参数不合法'); cronJobs.push({ expression, handler }); },
  system: {
    getStats: () => callHost('system.getStats'),
    getOverview: (input) => callHost('system.getOverview', input),
  },
  appearance: {
    get: () => callHost('appearance.get'),
    update: (input) => callHost('appearance.update', input),
    applyPreset: () => callHost('appearance.applyPreset'),
    reset: () => callHost('appearance.reset'),
    importAsset: (kind, fileName, bytes) => {
      let content;
      if (bytes instanceof Uint8Array) {
        content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      } else if (bytes instanceof ArrayBuffer) {
        content = Buffer.from(bytes);
      } else {
        throw new Error('appearance.importAsset 的 bytes 必须是 Uint8Array、Buffer 或 ArrayBuffer');
      }
      if (content.length === 0) throw new Error('素材内容不能为空');
      return callHost('appearance.importAsset', kind, fileName, content.toString('base64'));
    },
    removeAsset: (kind) => callHost('appearance.removeAsset', kind),
  },
  security: { getBannedList: () => callHost('security.getBannedList') },
  secrets: {
    encrypt: (plaintext) => callHost('secrets.encrypt', plaintext),
    decrypt: (ciphertext) => callHost('secrets.decrypt', ciphertext),
  },
  audit: {
    /** Records an event under the host audit log as `plugin.<manifest.name>.<action>`. */
    record: (event) => callHost('audit.record', event),
    /** Lists only this plugin's own audit events. */
    list: (options) => callHost('audit.list', options || {}),
  },
  settings: {
    get: (key) => callHost('settings.get', key),
    set: (key, value) => callHost('settings.set', key, value),
  },
  user: {
    getInfo: (userId) => callHost('user.getInfo', userId),
    updateQuota: (userId, bytes) => callHost('user.updateQuota', userId, bytes),
    getMeta: (userId, key) => callHost('user.getMeta', userId, key),
    setMeta: (userId, key, value) => callHost('user.setMeta', userId, key, value),
  },
  file: {
    read: (userId, filePath) => callHost('file.read', userId, filePath),
    write: (userId, filePath, content) => callHost('file.write', userId, filePath, content),
    list: (userId, dir) => callHost('file.list', userId, dir),
    getUrl: (userId, filePath) => callHost('file.getUrl', userId, filePath),
    preparePreview: (userId, filePath) => callHost('file.preparePreview', userId, filePath),
    inspect: (userId, filePath) => callHost('file.inspect', userId, filePath),
    copyShared: (input) => callHost(
      'file.copyShared',
      input.sourceUserId,
      input.sourcePath,
      input.targetUserId,
      input.targetDir,
      input.targetName,
      input.maxBytes,
    ),
  },
  traffic: {
    report: (input) => callHost('traffic.report', input),
  },
  download: {
    list: (userId) => callHost('download.list', userId),
    getPeers: (taskId) => callHost('download.getPeers', taskId),
    create: (userId, url, targetPath) => callHost('download.create', userId, url, targetPath),
    pause: (taskId) => callHost('download.pause', taskId),
    cancel: (taskId) => callHost('download.cancel', taskId),
  },
  frp: {
    status: () => callHost('frp.status'),
    start: () => callHost('frp.start'),
    stop: () => callHost('frp.stop'),
    restart: () => callHost('frp.restart'),
  },
  ai: {
    registerTool(name, description, parametersSchema, handler) {
      if (typeof handler !== 'function') throw new Error('AI 工具 handler 必须是函数');
      aiHandlers.set(name, handler);
      return callHost('ai.registerTool', { name, description, parameters: parametersSchema });
    },
    injectPrompt(promptText) { return callHost('ai.injectPrompt', promptText); },
  },
  ui: {
    registerComponent(component) { return callHost('ui.register', component); },
    resolveToken(token) { return callHost('ui.resolveToken', token); },
  },

  createRouter,
  registerWebSocket(routePath, handlers) {
    if (!handlers || typeof handlers !== 'object') throw new Error('registerWebSocket 需要 handler 对象');
    wsRoutes.set(normalizePart(routePath), handlers);
  },
  registerRouter(prefix, router) {
    let cleanPrefix = normalizePart(prefix);
    const own = `/api/plugins/${manifest.name}`;
    if (cleanPrefix.startsWith(own)) cleanPrefix = normalizePart(cleanPrefix.slice(own.length));
    for (const route of router.routes || []) {
      routes.push({ ...route, path: normalizePart(`${cleanPrefix}${route.path}`) });
    }
  },
  on(event, handler) {
    const list = eventHandlers.get(event) || [];
    list.push(handler);
    eventHandlers.set(event, list);
  },
  storage: {
    dir: storageDir,
    get(key, fallback = null) {
      const config = readConfig();
      return Object.prototype.hasOwnProperty.call(config, key) ? config[key] : fallback;
    },
    set(key, value) {
      const config = readConfig();
      config[key] = value;
      writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    },
    read(name) {
      const target = safeStoragePath(name);
      return existsSync(target) ? readFileSync(target, 'utf8') : null;
    },
    write(name, value) {
      writeFileSync(safeStoragePath(name), value, 'utf8');
    },
  },
  logger: {
    info: (...args) => send({ type: 'log', level: 'info', args }),
    warn: (...args) => send({ type: 'log', level: 'warn', args }),
    error: (...args) => send({ type: 'log', level: 'error', args }),
  },
};

function matchRoute(method, requestPath) {
  for (const route of routes) {
    if (route.method !== 'ALL' && route.method !== method) continue;
    if (route.path === requestPath) return route;
    const routeParts = route.path.split('/').filter(Boolean);
    const requestParts = requestPath.split('/').filter(Boolean);
    if (routeParts.length !== requestParts.length) continue;
    let matched = true;
    for (let i = 0; i < routeParts.length; i += 1) {
      if (!routeParts[i].startsWith(':') && routeParts[i] !== requestParts[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return route;
  }
  return null;
}

async function handleHttp(message) {
  const request = message.request;
  const route = matchRoute(request.method, request.path);
  if (!route) {
    send({
      type: 'http-response',
      id: message.id,
      status: 404,
      headers: { 'content-type': 'application/json' },
      body: { code: 'PLUGIN_ROUTE_NOT_FOUND', message: '插件路由不存在' },
    });
    return;
  }
  try {
    const result = await route.handler(request);
    const response =
      result && typeof result === 'object' &&
      ('status' in result || 'body' in result || 'headers' in result)
        ? result
        : { body: result };
    send({
      type: 'http-response',
      id: message.id,
      status: response.status || 200,
      headers: response.headers || {},
      body: response.body === undefined ? null : response.body,
    });
  } catch (error) {
    send({
      type: 'http-response',
      id: message.id,
      status: 500,
      headers: { 'content-type': 'application/json' },
      body: { code: 'PLUGIN_ERROR', message: error instanceof Error ? error.message : String(error) },
    });
  }
}

process.on('message', (message) => {
  if (!message) return;
  if (message.type === 'http') {
    void handleHttp(message);
    return;
  }
  if (message.type === 'context-response') {
    const pending = rpcPending.get(String(message.id));
    if (pending) {
      rpcPending.delete(String(message.id));
      clearTimeout(pending.timer);
      if (message.ok) pending.resolve(message.result);
      else pending.reject(new Error(message.error || '插件宿主调用失败'));
    }
    return;
  }
  if (message.type === 'ai-tool-call') {
    const handler = aiHandlers.get(message.name);
    Promise.resolve(handler ? handler(message.args || {}) : null).then(
      (result) => send({ type: 'ai-tool-result', id: message.id, ok: true, result }),
      (error) => send({ type: 'ai-tool-result', id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) }),
    );
    return;
  }
  if (message.type === 'ws-authorize') {
    const handler = wsRoutes.get(normalizePart(message.path));
    if (!handler) {
      send({ type: 'ws-authorize-result', id: message.id, ok: false, status: 404, code: 'PLUGIN_WEBSOCKET_NOT_FOUND', message: '插件 WebSocket 路由不存在' });
      return;
    }
    Promise.resolve()
      .then(() => (typeof handler.authorize === 'function' ? handler.authorize(message.meta || {}) : { ok: true }))
      .then(
        (decision) => {
          if (decision === true || decision === undefined) {
            send({ type: 'ws-authorize-result', id: message.id, ok: true, status: 101, code: '', message: '' });
            return;
          }
          if (decision && typeof decision === 'object' && decision.ok === true) {
            send({ type: 'ws-authorize-result', id: message.id, ok: true, status: 101, code: '', message: '' });
            return;
          }
          const denied = decision && typeof decision === 'object' ? decision : {};
          send({
            type: 'ws-authorize-result',
            id: message.id,
            ok: false,
            status: Number.isInteger(denied.status) && denied.status >= 400 && denied.status <= 599 ? denied.status : 403,
            code: typeof denied.code === 'string' ? denied.code : 'PLUGIN_WEBSOCKET_DENIED',
            message: typeof denied.message === 'string' ? denied.message : '插件拒绝 WebSocket 连接',
          });
        },
        (error) => {
          send({
            type: 'ws-authorize-result',
            id: message.id,
            ok: false,
            status: 403,
            code: 'PLUGIN_WEBSOCKET_DENIED',
            message: error instanceof Error ? error.message : '插件拒绝 WebSocket 连接',
          });
        },
      );
    return;
  }
  if (message.type === 'ws-open') {
    const handler = wsRoutes.get(normalizePart(message.path));
    const conn = createWebSocketConnection(message.id);
    wsConnections.set(message.id, { handler, conn });
    try {
      if (handler && typeof handler.onOpen === 'function') handler.onOpen(conn, message.meta || {});
    } catch (error) {
      send({ type: 'ws-close', id: message.id, code: 1011, reason: 'PLUGIN_WEBSOCKET_ERROR' });
      send({ type: 'log', level: 'error', args: [error instanceof Error ? error.message : String(error)] });
    }
    return;
  }
  if (message.type === 'ws-message') {
    const entry = wsConnections.get(message.id);
    if (!entry) return;
    try {
      if (typeof entry.handler?.onMessage === 'function') {
        entry.handler.onMessage(entry.conn, message.data, message.isBinary === true);
      }
    } catch (error) {
      send({ type: 'log', level: 'error', args: [error instanceof Error ? error.message : String(error)] });
    }
    return;
  }
  if (message.type === 'ws-close') {
    const entry = wsConnections.get(message.id);
    if (!entry) return;
    wsConnections.delete(message.id);
    try {
      if (typeof entry.handler?.onClose === 'function') entry.handler.onClose(entry.conn, message.code, message.reason);
    } catch (error) {
      send({ type: 'log', level: 'error', args: [error instanceof Error ? error.message : String(error)] });
    }
    return;
  }
  if (message.type === 'event') {
    for (const handler of eventHandlers.get(message.event) || []) {
      try {
        handler(message.payload);
      } catch (error) {
        send({ type: 'log', level: 'error', args: [String(error)] });
      }
    }
    return;
  }
  if (message.type === 'shutdown') {
    void shutdown();
    return;
  }
});

const wsConnections = new Map();
function createWebSocketConnection(id) {
  return {
    id,
    send(data) {
      if (typeof data === 'string') send({ type: 'ws-send', id, data, isBinary: false });
      else send({ type: 'ws-send', id, data: Buffer.from(data).toString('base64'), isBinary: true });
    },
    close(code = 1000, reason = '') {
      send({ type: 'ws-close', id, code: Number.isInteger(code) ? code : 1000, reason: String(reason || '').slice(0, 123) });
    },
  };
}

let deactivate = null;
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    if (typeof deactivate === 'function') await deactivate();
  } catch (error) {
    send({ type: 'log', level: 'error', args: ['插件清理失败', error instanceof Error ? error.message : String(error)] });
  }
  process.exit(0);
}

(async () => {
  try {
    const entry = path.join(pluginDir, 'index.js');
    const mod = require(entry);
    const activate = typeof mod === 'function' ? mod : mod.activate;
    if (typeof activate !== 'function') throw new Error('插件 index.js 必须导出 activate(ctx) 函数');
    const result = await activate(ctx);
    if (typeof result === 'function') deactivate = result;
    else if (typeof mod.deactivate === 'function') deactivate = mod.deactivate;
    send({ type: 'ready', routeCount: routes.length });
  } catch (error) {
    send({ type: 'fatal', message: error && error.stack ? error.stack : String(error) });
    process.exit(1);
  }
})();
