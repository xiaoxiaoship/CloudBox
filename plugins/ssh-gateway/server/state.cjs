'use strict';

const { createHash, randomBytes } = require('node:crypto');
const path = require('node:path');
const { utils: sshUtils } = require('ssh2');
const {
  ApiError,
  assertKeys,
  integerField,
  newId,
  readJsonFile,
  stringField,
  writeJsonAtomic,
} = require('./common.cjs');
const {
  normalizeProtectedHosts,
  resolveTargetHost,
} = require('./network.cjs');

const DEFAULT_SETTINGS = Object.freeze({
  idleTimeoutMs: 10 * 60 * 1000,
  maxSessionDurationMs: 60 * 60 * 1000,
  execTimeoutMs: 30 * 1000,
  connectTimeoutMs: 10 * 1000,
  maxConcurrent: 8,
  maxExecOutputBytes: 1024 * 1024,
  ticketTtlMs: 30 * 1000,
  protectedHosts: [],
  tokenRateLimitMax: 60,
  tokenRateLimitWindowSeconds: 60,
  tokenMaxConcurrent: 2,
});

const SETTING_LIMITS = Object.freeze({
  idleTimeoutMs: [1_000, 24 * 60 * 60 * 1000],
  maxSessionDurationMs: [1_000, 24 * 60 * 60 * 1000],
  execTimeoutMs: [100, 10 * 60 * 1000],
  connectTimeoutMs: [100, 2 * 60 * 1000],
  maxConcurrent: [1, 128],
  maxExecOutputBytes: [1024, 16 * 1024 * 1024],
  ticketTtlMs: [1_000, 5 * 60 * 1000],
  tokenRateLimitMax: [1, 100_000],
  tokenRateLimitWindowSeconds: [1, 86_400],
  tokenMaxConcurrent: [1, 64],
});

const TARGET_KEYS = new Set([
  'name', 'host', 'port', 'username', 'authType', 'password', 'privateKey', 'passphrase',
  'tags', 'description', 'enabled', 'execWhitelist', 'allowAnyExec', 'maxConcurrent',
]);
const TOKEN_KEYS = new Set(['name', 'configIds', 'permissions', 'rateLimit', 'maxConcurrent', 'expiresAt']);
const SETTINGS_KEYS = new Set([
  'idleTimeoutMs', 'maxSessionDurationMs', 'execTimeoutMs', 'connectTimeoutMs', 'maxConcurrent',
  'maxExecOutputBytes', 'ticketTtlMs', 'protectedHosts', 'tokenRateLimitMax',
  'tokenRateLimitWindowSeconds', 'tokenMaxConcurrent',
]);

function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const settings = {};
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    const value = source[key];
    if (key === 'protectedHosts') {
      try {
        settings[key] = normalizeProtectedHosts(Array.isArray(value) ? value : []);
      } catch {
        settings[key] = [];
      }
      continue;
    }
    const [min, max] = SETTING_LIMITS[key];
    settings[key] = Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
  }
  return settings;
}

function validateSettingsPatch(current, input) {
  assertKeys(input, SETTINGS_KEYS);
  const next = { ...current };
  for (const [key, value] of Object.entries(input)) {
    if (key === 'protectedHosts') {
      next[key] = normalizeProtectedHosts(value);
      continue;
    }
    const limits = SETTING_LIMITS[key];
    if (limits === undefined) throw new ApiError(400, 'UNKNOWN_FIELD', `未知设置：${key}`);
    next[key] = integerField(value, key, limits[0], limits[1]);
  }
  return next;
}

function normalizeTags(value) {
  if (!Array.isArray(value) || value.length > 20) {
    throw new ApiError(400, 'INVALID_FIELD', 'tags 必须是最多 20 项的字符串数组');
  }
  const seen = new Set();
  const tags = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new ApiError(400, 'INVALID_FIELD', 'tags 只能包含字符串');
    const tag = item.trim();
    if (tag.length === 0) continue;
    if (tag.length > 32 || /[\u0000-\u001f\u007f]/.test(tag)) {
      throw new ApiError(400, 'INVALID_FIELD', '标签格式不合法（最多 32 字符）');
    }
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

function normalizeWhitelist(value) {
  if (!Array.isArray(value)) throw new ApiError(400, 'INVALID_FIELD', 'execWhitelist 必须是字符串数组');
  if (value.length > 500) throw new ApiError(400, 'INVALID_FIELD', 'exec 白名单最多 500 条');
  const result = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') throw new ApiError(400, 'INVALID_FIELD', 'exec 白名单只能包含字符串');
    const command = item.trim();
    if (command.length === 0) continue;
    if (command.length > 512 || /[\u0000\r\n]/.test(command)) {
      throw new ApiError(400, 'INVALID_FIELD', '白名单命令必须为单行且不超过 512 字符');
    }
    if (!seen.has(command)) {
      seen.add(command);
      result.push(command);
    }
  }
  if (result.length > 200) throw new ApiError(400, 'INVALID_FIELD', 'exec 白名单最多 200 条非空命令');
  return result;
}

function validateAuthType(value, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (value !== 'password' && value !== 'privateKey') {
    throw new ApiError(400, 'INVALID_FIELD', 'authType 只能是 password 或 privateKey');
  }
  return value;
}

function validateSecretInput(value, name, maxLength = 65_536) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new ApiError(400, 'INVALID_FIELD', `${name} 必须是字符串`);
  if (value.length > maxLength) throw new ApiError(400, 'INVALID_FIELD', `${name} 过长`);
  return value;
}

function parsedKeyIsValid(privateKey, passphrase) {
  try {
    const parsed = sshUtils.parseKey(privateKey, passphrase || undefined);
    return !(parsed instanceof Error);
  } catch {
    return false;
  }
}

function createStore(ctx) {
  const directory = ctx.storage.dir;
  const targetFile = path.join(directory, 'targets.json');
  const tokenFile = path.join(directory, 'tokens.json');
  const settingsFile = path.join(directory, 'settings.json');
  const rawTargets = readJsonFile(targetFile, []);
  const rawTokens = readJsonFile(tokenFile, []);
  const targets = Array.isArray(rawTargets)
    ? rawTargets.filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string')
    : [];
  const tokens = Array.isArray(rawTokens)
    ? rawTokens.filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string')
    : [];
  let settings = normalizeSettings(readJsonFile(settingsFile, {}));

  function saveTargets() {
    writeJsonAtomic(targetFile, targets);
  }
  function saveTokens() {
    writeJsonAtomic(tokenFile, tokens);
  }
  function saveSettings() {
    writeJsonAtomic(settingsFile, settings);
  }

  async function encrypt(value) {
    return ctx.secrets.encrypt(value);
  }
  async function decrypt(value) {
    if (typeof value !== 'string' || value === '') return '';
    try {
      const result = await ctx.secrets.decrypt(value);
      return typeof result === 'string' ? result : '';
    } catch {
      return '';
    }
  }

  function findTarget(id) {
    return targets.find((target) => target.id === id) || null;
  }
  function findToken(id) {
    return tokens.find((token) => token.id === id) || null;
  }

  function publicTarget(target) {
    return {
      id: target.id,
      name: target.name,
      tags: Array.isArray(target.tags) ? target.tags : [],
      description: typeof target.description === 'string' ? target.description : '',
      enabled: target.enabled === true,
      status: target.enabled === true ? 'enabled' : 'disabled',
    };
  }

  function adminTarget(target) {
    return {
      id: target.id,
      name: target.name,
      host: target.host,
      port: target.port,
      username: target.username,
      authType: target.authType,
      tags: Array.isArray(target.tags) ? target.tags : [],
      description: target.description || '',
      enabled: target.enabled === true,
      execWhitelist: Array.isArray(target.execWhitelist) ? target.execWhitelist : [],
      allowAnyExec: target.allowAnyExec === true,
      maxConcurrent: Number.isSafeInteger(target.maxConcurrent) ? target.maxConcurrent : 0,
      passwordSet: typeof target.passwordCipher === 'string' && target.passwordCipher !== '',
      privateKeySet: typeof target.privateKeyCipher === 'string' && target.privateKeyCipher !== '',
      passphraseSet: typeof target.passphraseCipher === 'string' && target.passphraseCipher !== '',
      hostKey: target.hostKey && typeof target.hostKey.fingerprint === 'string'
        ? {
          fingerprint: target.hostKey.fingerprint,
          algorithm: typeof target.hostKey.algorithm === 'string' ? target.hostKey.algorithm : 'unknown',
          firstSeenAt: Number.isFinite(target.hostKey.firstSeenAt) ? target.hostKey.firstSeenAt : null,
          pinnedAt: Number.isFinite(target.hostKey.pinnedAt) ? target.hostKey.pinnedAt : null,
          pinnedBy: Number.isSafeInteger(target.hostKey.pinnedBy) ? target.hostKey.pinnedBy : null,
        }
        : null,
      createdAt: target.createdAt,
      updatedAt: target.updatedAt,
    };
  }

  async function createTarget(input) {
    assertKeys(input, TARGET_KEYS, ['name', 'host', 'username']);
    const name = stringField(input.name, 'name', { min: 1, max: 80 });
    const host = stringField(input.host, 'host', { min: 1, max: 300 });
    const port = input.port === undefined ? 22 : integerField(input.port, 'port', 1, 65_535);
    const username = stringField(input.username, 'username', { min: 1, max: 128 });
    if (/[\s\u0000-\u001f\u007f]/.test(username)) throw new ApiError(400, 'INVALID_FIELD', '用户名不能包含空白或控制字符');
    const authType = validateAuthType(input.authType, 'password');
    const tags = input.tags === undefined ? [] : normalizeTags(input.tags);
    const description = input.description === undefined ? '' : stringField(input.description, 'description', { min: 0, max: 500, allowEmpty: true });
    const enabled = input.enabled === undefined ? true : input.enabled;
    if (typeof enabled !== 'boolean') throw new ApiError(400, 'INVALID_FIELD', 'enabled 必须是布尔值');
    const execWhitelist = input.execWhitelist === undefined ? [] : normalizeWhitelist(input.execWhitelist);
    const allowAnyExec = input.allowAnyExec === undefined ? false : input.allowAnyExec;
    if (typeof allowAnyExec !== 'boolean') throw new ApiError(400, 'INVALID_FIELD', 'allowAnyExec 必须是布尔值');
    const maxConcurrent = input.maxConcurrent === undefined ? 0 : integerField(input.maxConcurrent, 'maxConcurrent', 0, 64);

    const password = validateSecretInput(input.password, 'password');
    const privateKey = validateSecretInput(input.privateKey, 'privateKey');
    const passphrase = validateSecretInput(input.passphrase, 'passphrase');
    if (authType === 'password' && (password === undefined || password === '')) {
      throw new ApiError(400, 'MISSING_CREDENTIAL', '密码认证需要填写密码');
    }
    if (authType === 'privateKey') {
      if (privateKey === undefined || privateKey.trim() === '') {
        throw new ApiError(400, 'MISSING_CREDENTIAL', '私钥认证需要填写私钥');
      }
      if (!parsedKeyIsValid(privateKey, passphrase || '')) {
        throw new ApiError(400, 'INVALID_PRIVATE_KEY', '私钥无法解析或口令不正确');
      }
    }
    const resolved = await resolveTargetHost(host, port, settings);

    const now = Date.now();
    const target = {
      id: newId('tgt'),
      name,
      host: resolved.host,
      port,
      username,
      authType,
      passwordCipher: authType === 'password' ? await encrypt(password) : '',
      privateKeyCipher: authType === 'privateKey' ? await encrypt(privateKey) : '',
      passphraseCipher: passphrase ? await encrypt(passphrase) : '',
      tags,
      description,
      enabled,
      execWhitelist,
      allowAnyExec,
      maxConcurrent,
      hostKey: null,
      createdAt: now,
      updatedAt: now,
    };
    targets.push(target);
    saveTargets();
    return target;
  }

  async function updateTarget(id, input) {
    const target = findTarget(id);
    if (target === null) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
    assertKeys(input, TARGET_KEYS);
    const next = { ...target };

    if (input.name !== undefined) next.name = stringField(input.name, 'name', { min: 1, max: 80 });
    if (input.username !== undefined) {
      next.username = stringField(input.username, 'username', { min: 1, max: 128 });
      if (/[\s\u0000-\u001f\u007f]/.test(next.username)) throw new ApiError(400, 'INVALID_FIELD', '用户名不能包含空白或控制字符');
    }
    if (input.port !== undefined) next.port = integerField(input.port, 'port', 1, 65_535);
    if (input.host !== undefined) next.host = stringField(input.host, 'host', { min: 1, max: 300 });
    if (input.authType !== undefined) next.authType = validateAuthType(input.authType, target.authType);
    if (input.tags !== undefined) next.tags = normalizeTags(input.tags);
    if (input.description !== undefined) next.description = stringField(input.description, 'description', { min: 0, max: 500, allowEmpty: true });
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') throw new ApiError(400, 'INVALID_FIELD', 'enabled 必须是布尔值');
      next.enabled = input.enabled;
    }
    if (input.execWhitelist !== undefined) next.execWhitelist = normalizeWhitelist(input.execWhitelist);
    if (input.allowAnyExec !== undefined) {
      if (typeof input.allowAnyExec !== 'boolean') throw new ApiError(400, 'INVALID_FIELD', 'allowAnyExec 必须是布尔值');
      next.allowAnyExec = input.allowAnyExec;
    }
    if (input.maxConcurrent !== undefined) next.maxConcurrent = integerField(input.maxConcurrent, 'maxConcurrent', 0, 64);

    const password = validateSecretInput(input.password, 'password');
    const privateKey = validateSecretInput(input.privateKey, 'privateKey');
    const passphrase = validateSecretInput(input.passphrase, 'passphrase');
    const nextPassphraseCipher = passphrase && passphrase !== '' ? await encrypt(passphrase) : target.passphraseCipher;
    const effectivePassphrase = passphrase && passphrase !== ''
      ? passphrase
      : await decrypt(target.passphraseCipher);

    if (privateKey !== undefined && privateKey.trim() !== '') {
      if (!parsedKeyIsValid(privateKey, effectivePassphrase)) {
        throw new ApiError(400, 'INVALID_PRIVATE_KEY', '私钥无法解析或口令不正确');
      }
      next.privateKeyCipher = await encrypt(privateKey);
    } else if (input.privateKey !== undefined && privateKey === '' && target.privateKeyCipher === '') {
      // Empty input means "keep existing"; it does not erase a key.
    } else if (nextPassphraseCipher !== target.passphraseCipher && target.privateKeyCipher !== '') {
      const existingKey = await decrypt(target.privateKeyCipher);
      if (existingKey === '' || !parsedKeyIsValid(existingKey, effectivePassphrase)) {
        throw new ApiError(400, 'INVALID_PRIVATE_KEY', '私钥无法使用新口令解析');
      }
    }
    if (password !== undefined && password !== '') {
      next.passwordCipher = await encrypt(password);
    }
    next.passphraseCipher = nextPassphraseCipher;
    if (next.authType === 'password' && !next.passwordCipher) {
      throw new ApiError(400, 'MISSING_CREDENTIAL', '密码认证需要先设置密码');
    }
    if (next.authType === 'privateKey' && !next.privateKeyCipher) {
      throw new ApiError(400, 'MISSING_CREDENTIAL', '私钥认证需要先设置私钥');
    }

    if (input.host !== undefined || input.port !== undefined) {
      const resolved = await resolveTargetHost(next.host, next.port, settings);
      next.host = resolved.host;
      if (resolved.host !== target.host || next.port !== target.port) {
        // A different endpoint gets its own TOFU record.
        next.hostKey = null;
      }
    }
    next.updatedAt = Date.now();
    Object.assign(target, next);
    saveTargets();
    return target;
  }

  function deleteTarget(id) {
    const index = targets.findIndex((target) => target.id === id);
    if (index < 0) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
    const [removed] = targets.splice(index, 1);
    saveTargets();
    return removed;
  }

  function setHostKey(targetId, hostKey) {
    const target = findTarget(targetId);
    if (target === null) return null;
    target.hostKey = hostKey;
    target.updatedAt = Date.now();
    saveTargets();
    return target;
  }

  function clearHostKey(targetId) {
    const target = findTarget(targetId);
    if (target === null) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
    target.hostKey = null;
    target.updatedAt = Date.now();
    saveTargets();
    return target;
  }

  function pinHostKey(targetId, fingerprint, adminId) {
    const target = findTarget(targetId);
    if (target === null) throw new ApiError(404, 'TARGET_NOT_FOUND', 'SSH 目标不存在');
    if (!target.hostKey || typeof target.hostKey.fingerprint !== 'string') {
      throw new ApiError(409, 'NO_HOST_KEY', '该目标尚无已记录的主机密钥指纹');
    }
    if (fingerprint !== undefined && fingerprint !== null && fingerprint !== target.hostKey.fingerprint) {
      throw new ApiError(409, 'HOST_KEY_FINGERPRINT_MISMATCH', '提供的指纹与当前记录不一致');
    }
    target.hostKey = {
      ...target.hostKey,
      pinnedAt: Date.now(),
      pinnedBy: Number.isSafeInteger(adminId) ? adminId : null,
    };
    target.updatedAt = Date.now();
    saveTargets();
    return target;
  }

  function adminToken(token) {
    const now = Date.now();
    return {
      id: token.id,
      name: token.name,
      configIds: Array.isArray(token.configIds) ? token.configIds : [],
      permissions: {
        connect: token.permissions?.connect === true,
        exec: token.permissions?.exec === true,
      },
      rateLimit: {
        maxRequests: token.rateLimit?.maxRequests ?? settings.tokenRateLimitMax,
        windowSeconds: token.rateLimit?.windowSeconds ?? settings.tokenRateLimitWindowSeconds,
      },
      maxConcurrent: token.maxConcurrent ?? settings.tokenMaxConcurrent,
      expiresAt: Number.isFinite(token.expiresAt) ? token.expiresAt : null,
      createdAt: token.createdAt,
      revokedAt: Number.isFinite(token.revokedAt) ? token.revokedAt : null,
      lastUsedAt: Number.isFinite(token.lastUsedAt) ? token.lastUsedAt : null,
      status: Number.isFinite(token.revokedAt) ? 'revoked' : (Number.isFinite(token.expiresAt) && token.expiresAt <= now ? 'expired' : 'active'),
    };
  }

  function createToken(input) {
    assertKeys(input, TOKEN_KEYS, ['name']);
    const name = stringField(input.name, 'name', { min: 1, max: 80 });
    const configIds = input.configIds === undefined ? [] : input.configIds;
    if (!Array.isArray(configIds) || configIds.length > 100) {
      throw new ApiError(400, 'INVALID_FIELD', 'configIds 必须是最多 100 项的字符串数组');
    }
    const allowedConfigIds = [];
    for (const id of configIds) {
      if (typeof id !== 'string' || id.length === 0 || id.length > 80) {
        throw new ApiError(400, 'INVALID_FIELD', 'configIds 只能包含合法的目标 id');
      }
      if (!allowedConfigIds.includes(id)) allowedConfigIds.push(id);
    }
    const permissionsInput = input.permissions === undefined ? { connect: true, exec: true } : input.permissions;
    if (permissionsInput === null || typeof permissionsInput !== 'object' || Array.isArray(permissionsInput)) {
      throw new ApiError(400, 'INVALID_FIELD', 'permissions 必须是对象');
    }
    assertKeys(permissionsInput, new Set(['connect', 'exec']));
    const permissions = {
      connect: permissionsInput.connect === undefined ? true : permissionsInput.connect,
      exec: permissionsInput.exec === undefined ? true : permissionsInput.exec,
    };
    if (typeof permissions.connect !== 'boolean' || typeof permissions.exec !== 'boolean') {
      throw new ApiError(400, 'INVALID_FIELD', 'permissions.connect/exec 必须是布尔值');
    }
    let rateLimit = {
      maxRequests: settings.tokenRateLimitMax,
      windowSeconds: settings.tokenRateLimitWindowSeconds,
    };
    if (input.rateLimit !== undefined) {
      if (input.rateLimit === null || typeof input.rateLimit !== 'object' || Array.isArray(input.rateLimit)) {
        throw new ApiError(400, 'INVALID_FIELD', 'rateLimit 必须是对象');
      }
      assertKeys(input.rateLimit, new Set(['maxRequests', 'windowSeconds']));
      rateLimit = {
        maxRequests: input.rateLimit.maxRequests === undefined
          ? rateLimit.maxRequests
          : integerField(input.rateLimit.maxRequests, 'rateLimit.maxRequests', 1, 100_000),
        windowSeconds: input.rateLimit.windowSeconds === undefined
          ? rateLimit.windowSeconds
          : integerField(input.rateLimit.windowSeconds, 'rateLimit.windowSeconds', 1, 86_400),
      };
    }
    const maxConcurrent = input.maxConcurrent === undefined
      ? settings.tokenMaxConcurrent
      : integerField(input.maxConcurrent, 'maxConcurrent', 1, 64);
    let expiresAt = null;
    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= Date.now() || input.expiresAt > Date.now() + 10 * 365 * 24 * 60 * 60 * 1000) {
        throw new ApiError(400, 'INVALID_EXPIRY', 'expiresAt 必须是未来的毫秒时间戳（最多 10 年）');
      }
      expiresAt = input.expiresAt;
    }
    const rawToken = `cbssh_${randomBytes(32).toString('base64url')}`;
    const token = {
      id: newId('tok'),
      name,
      hash: createHash('sha256').update(rawToken, 'utf8').digest('hex'),
      configIds: allowedConfigIds,
      permissions,
      rateLimit,
      maxConcurrent,
      expiresAt,
      createdAt: Date.now(),
      revokedAt: null,
      lastUsedAt: null,
    };
    tokens.push(token);
    saveTokens();
    return { token, rawToken };
  }

  function revokeToken(id) {
    const token = findToken(id);
    if (token === null) throw new ApiError(404, 'TOKEN_NOT_FOUND', 'API Token 不存在');
    if (!Number.isFinite(token.revokedAt)) {
      token.revokedAt = Date.now();
      saveTokens();
    }
    return token;
  }

  function markTokenUsed(token) {
    token.lastUsedAt = Date.now();
    saveTokens();
  }

  function updateSettings(input) {
    settings = validateSettingsPatch(settings, input);
    saveSettings();
    return settings;
  }

  function targetHasExecPermission(target, command) {
    if (target.allowAnyExec === true) return true;
    return Array.isArray(target.execWhitelist) && target.execWhitelist.includes(command);
  }

  return {
    data: { targets, tokens },
    get settings() { return settings; },
    findTarget,
    findToken,
    publicTarget,
    adminTarget,
    adminToken,
    createTarget,
    updateTarget,
    deleteTarget,
    setHostKey,
    clearHostKey,
    pinHostKey,
    createToken,
    revokeToken,
    markTokenUsed,
    updateSettings,
    encrypt,
    decrypt,
    targetHasExecPermission,
  };
}

module.exports = {
  DEFAULT_SETTINGS,
  SETTING_LIMITS,
  createStore,
  normalizeSettings,
};
