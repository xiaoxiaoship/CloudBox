/* CloudBox chat-room plugin (CommonJS child process). */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_MESSAGES = 200;
const MAX_TEXT_LENGTH = 500;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 30;
const DEFAULT_MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES_CAP = 100 * 1024 ** 3;
const MAX_PATH_LENGTH = 2000;

module.exports = async function activate(ctx) {
  const rateBuckets = new Map();
  const storeFile = path.join(ctx.storage.dir, 'messages.json');
  const loaded = loadMessages();
  const messages = loaded.messages;
  let nextId = loaded.nextId;
  let lastTime = loaded.lastTime;
  if (messages.length > 0) ctx.logger.info(`chat-room loaded ${messages.length} persisted messages`);

  await ctx.ui.registerComponent({
    id: 'chat-room-entry',
    title: '聊天室',
    icon: 'message-circle',
    position: 'sidebar',
  });

  const router = ctx.createRouter();

  router.get('/messages', async (req) => {
    const user = await resolveUser(req);
    if (!user) return unauthorized();
    let since = 0;
    if (req.query?.since !== undefined && req.query.since !== '') {
      since = Number(req.query.since);
      if (!Number.isFinite(since) || since < 0) {
        return error(400, 'INVALID_SINCE', 'since 必须是非负时间戳');
      }
    }
    const rows = (since > 0 ? messages.filter((message) => message.time > since) : messages).slice(-MAX_MESSAGES);
    return { status: 200, headers: { 'content-type': 'application/json' }, body: rows.map(publicMessage) };
  });

  router.get('/me', async (req) => {
    const user = await resolveUser(req);
    if (!user) return unauthorized();
    return { status: 200, headers: { 'content-type': 'application/json' }, body: { id: user.id, username: user.username } };
  });

  router.get('/config', async (req) => {
    const user = await resolveUser(req);
    if (!user) return unauthorized();
    return { status: 200, headers: { 'content-type': 'application/json' }, body: { maxAttachmentBytes: maxAttachmentBytes() } };
  });

  router.get('/files', async (req) => {
    const user = await resolveUser(req);
    if (!user) return unauthorized();
    const dir = typeof req.query?.path === 'string' ? req.query.path : '';
    if (dir.length > MAX_PATH_LENGTH) return error(400, 'INVALID_PATH', '目录路径过长');
    try {
      const listing = await ctx.file.list(user.id, dir);
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: {
          path: listing.path,
          parent: listing.parent,
          truncated: listing.truncated,
          entries: listing.entries.map((entry) => ({
            name: entry.name,
            path: entry.path,
            type: entry.type,
            size: entry.size,
            modifiedAt: entry.modifiedAt,
          })),
        },
      };
    } catch (cause) {
      return error(400, 'FILES_ERROR', cause instanceof Error ? cause.message : '读取网盘目录失败');
    }
  });

  router.post('/send', async (req) => {
    const user = await resolveUser(req);
    if (!user) return unauthorized();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    let text = typeof body.text === 'string' ? body.text : '';
    const filePathInput = typeof body.filePath === 'string' ? body.filePath.trim() : '';
    let file = null;

    if (filePathInput === '') {
      const validationError = validateText(text);
      if (validationError) return validationError;
    } else {
      if (filePathInput.length > MAX_PATH_LENGTH) return error(400, 'INVALID_PATH', '文件路径过长');
      if (text.trim() === '') text = '';
      else {
        const validationError = validateText(text);
        if (validationError) return validationError;
      }
      let inspected;
      try {
        inspected = await ctx.file.inspect(user.id, filePathInput);
      } catch (cause) {
        return error(400, 'FILE_NOT_AVAILABLE', cause instanceof Error ? cause.message : '无法读取所选文件');
      }
      if (!inspected || typeof inspected.path !== 'string' || inspected.path === ''
        || typeof inspected.name !== 'string' || inspected.name === ''
        || !Number.isFinite(inspected.size) || inspected.size < 0) {
        return error(400, 'FILE_NOT_AVAILABLE', '所选文件信息不合法');
      }
      const maxBytes = maxAttachmentBytes();
      if (inspected.size > maxBytes) {
        return error(413, 'FILE_TOO_LARGE', `文件超过聊天附件大小上限（${formatBytes(maxBytes)}）`);
      }
      file = { path: inspected.path, name: inspected.name, size: Math.trunc(inspected.size) };
    }

    const ip = typeof req.ip === 'string' && req.ip !== '' ? req.ip : 'unknown';
    const now = Date.now();
    let bucket = rateBuckets.get(ip);
    if (!bucket || now - bucket.start >= RATE_WINDOW_MS) {
      bucket = { start: now, count: 0 };
      rateBuckets.set(ip, bucket);
    }
    if (bucket.count >= RATE_LIMIT) {
      return {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'retry-after': String(Math.max(1, Math.ceil((bucket.start + RATE_WINDOW_MS - now) / 1000))),
        },
        body: { code: 'RATE_LIMITED', message: '发送消息过于频繁，请稍后再试' },
      };
    }

    const candidateId = nextId;
    const candidateTime = Math.max(now, lastTime + 1);
    const message = {
      id: candidateId,
      userId: user.id,
      username: user.username,
      text,
      time: candidateTime,
      ...(file !== null ? { file } : {}),
    };
    const nextMessages = messages.concat(message);
    if (nextMessages.length > MAX_MESSAGES) nextMessages.splice(0, nextMessages.length - MAX_MESSAGES);
    try {
      persistMessages(nextMessages);
    } catch (cause) {
      ctx.logger.error('chat-room failed to persist message', cause instanceof Error ? cause.message : String(cause));
      return error(500, 'STORAGE_ERROR', '消息保存失败，请稍后重试');
    }
    messages.splice(0, messages.length, ...nextMessages);
    nextId = candidateId + 1;
    lastTime = candidateTime;
    bucket.count += 1;
    if (rateBuckets.size > 2_000) {
      for (const [key, value] of rateBuckets) if (now - value.start >= RATE_WINDOW_MS) rateBuckets.delete(key);
    }
    return { status: 200, headers: { 'content-type': 'application/json' }, body: publicMessage(message) };
  });

  router.post('/copy', async (req) => {
    const user = await resolveUser(req);
    if (!user) return unauthorized();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const messageId = Number(body.messageId);
    const targetDir = typeof body.targetDir === 'string' ? body.targetDir : '';
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return error(400, 'INVALID_MESSAGE', '消息 ID 不合法');
    if (targetDir.length > MAX_PATH_LENGTH) return error(400, 'INVALID_PATH', '目录路径过长');
    const message = messages.find((entry) => entry.id === messageId);
    if (!message || !message.file) return error(404, 'FILE_NOT_FOUND', '该消息没有可复制的文件');
    const maxBytes = maxAttachmentBytes();
    if (message.file.size > maxBytes) {
      return error(413, 'FILE_TOO_LARGE', `文件超过聊天附件大小上限（${formatBytes(maxBytes)}）`);
    }
    try {
      const result = await ctx.file.copyShared({
        sourceUserId: message.userId,
        sourcePath: message.file.path,
        targetUserId: user.id,
        targetDir,
        targetName: message.file.name,
        maxBytes,
      });
      return { status: 200, headers: { 'content-type': 'application/json' }, body: result };
    } catch (cause) {
      const messageText = cause instanceof Error ? cause.message : String(cause);
      if (/配额/.test(messageText)) return error(413, 'QUOTA_EXCEEDED', '可用配额不足，无法复制文件');
      if (/大小|上限/.test(messageText)) return error(413, 'FILE_TOO_LARGE', messageText);
      if (/已存在|同名/.test(messageText)) return error(409, 'FILE_EXISTS', '目标目录已存在同名文件');
      if (/不存在|找不到/.test(messageText)) return error(404, 'FILE_NOT_FOUND', '源文件或目标目录不存在');
      ctx.logger.warn('chat-room file copy failed', messageText);
      return error(400, 'COPY_FAILED', '复制文件失败，请检查目录或稍后重试');
    }
  });

  ctx.registerRouter('', router);
  ctx.logger.info('chat-room activated');

  function maxAttachmentBytes() {
    const raw = Number(ctx.config.get('maxAttachmentBytes', DEFAULT_MAX_ATTACHMENT_BYTES));
    if (!Number.isFinite(raw) || raw < 1) return DEFAULT_MAX_ATTACHMENT_BYTES;
    return Math.min(Math.floor(raw), MAX_ATTACHMENT_BYTES_CAP);
  }

  async function resolveUser(req) {
    if (req.user && Number.isSafeInteger(req.user.id) && req.user.id > 0) {
      return { id: req.user.id, username: String(req.user.username || '') };
    }
    const token = req.headers && (req.headers['x-auth-token'] || req.headers['X-Auth-Token']);
    if (typeof token !== 'string' || token.length < 16 || token.length > 512) return null;
    try {
      const user = await ctx.ui.resolveToken(token);
      if (user && Number.isSafeInteger(user.id) && user.status === 'active') {
        return { id: user.id, username: String(user.username || '') };
      }
    } catch { /* invalid or expired UI token */ }
    return null;
  }

  function unauthorized() {
    return error(401, 'UNAUTHORIZED', '请先登录 CloudBox 后再使用聊天室');
  }

  function error(status, code, message) {
    return { status, headers: { 'content-type': 'application/json' }, body: { code, message } };
  }

  function validateText(text) {
    if (text.trim() === '') return error(400, 'EMPTY_MESSAGE', '消息不能为空或纯空白');
    if (Array.from(text).length > MAX_TEXT_LENGTH) return error(400, 'MESSAGE_TOO_LONG', '消息不能超过 500 个字符');
    if (/[\u0000-\u001f\u007f]/.test(text)) return error(400, 'CONTROL_CHARACTER', '消息不能包含控制字符');
    return null;
  }

  function formatBytes(bytes) {
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  }

  function publicMessage(message) {
    const result = {
      id: message.id,
      userId: message.userId,
      username: message.username,
      text: message.text,
      time: message.time,
    };
    if (message.file) result.file = { name: message.file.name, size: message.file.size };
    return result;
  }

  function normalizeStoredFile(value) {
    if (value === null || typeof value !== 'object') return null;
    if (typeof value.path !== 'string' || value.path === '' || value.path.length > MAX_PATH_LENGTH) return null;
    if (typeof value.name !== 'string' || value.name === '' || value.name.length > 255) return null;
    if (!Number.isSafeInteger(value.size) || value.size < 0) return null;
    return { path: value.path, name: value.name, size: value.size };
  }

  function loadMessages() {
    let raw;
    try {
      raw = ctx.storage.read('messages.json');
    } catch (cause) {
      ctx.logger.warn('chat-room failed to read message store', cause instanceof Error ? cause.message : String(cause));
      return { messages: [], nextId: 1, lastTime: 0 };
    }
    if (raw === null || raw.trim() === '') return { messages: [], nextId: 1, lastTime: 0 };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      ctx.logger.warn('chat-room message store is corrupt; starting with an empty list');
      return { messages: [], nextId: 1, lastTime: 0 };
    }
    if (!Array.isArray(parsed)) return { messages: [], nextId: 1, lastTime: 0 };

    const result = [];
    let maxId = 0;
    let maxTime = 0;
    for (const row of parsed) {
      if (row === null || typeof row !== 'object') continue;
      if (!Number.isSafeInteger(row.id) || row.id <= 0) continue;
      if (!Number.isSafeInteger(row.userId) || row.userId <= 0) continue;
      if (typeof row.username !== 'string' || row.username === '' || row.username.length > 200) continue;
      if (typeof row.text !== 'string') continue;
      let file = null;
      if (row.file !== undefined) {
        file = normalizeStoredFile(row.file);
        if (file === null) continue;
        if (row.text.trim() !== '' && validateText(row.text) !== null) continue;
      } else if (validateText(row.text) !== null) continue;
      if (typeof row.time !== 'number' || !Number.isFinite(row.time) || row.time < 0) continue;
      const message = {
        id: row.id,
        userId: row.userId,
        username: row.username,
        text: row.text,
        time: Math.trunc(row.time),
      };
      if (file !== null) message.file = file;
      result.push(message);
      maxId = Math.max(maxId, row.id);
      maxTime = Math.max(maxTime, Math.trunc(row.time));
    }
    result.sort((a, b) => (a.time - b.time) || (a.id - b.id));
    if (result.length > MAX_MESSAGES) result.splice(0, result.length - MAX_MESSAGES);
    return {
      messages: result,
      nextId: maxId >= Number.MAX_SAFE_INTEGER ? 1 : maxId + 1,
      lastTime: maxTime,
    };
  }

  function persistMessages(list) {
    const temporary = path.join(ctx.storage.dir, `messages.json.${process.pid}.tmp`);
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(list)}\n`, 'utf8');
      fs.renameSync(temporary, storeFile);
    } catch (cause) {
      try { fs.unlinkSync(temporary); } catch { /* temp file may not exist */ }
      throw cause;
    }
  }
};
