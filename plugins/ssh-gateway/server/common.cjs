'use strict';

const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class ApiError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function response(status, body, headers = {}) {
  return {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
    body,
  };
}

function ok(body = {}, status = 200) {
  return response(status, { ok: true, ...body });
}

function fail(status, code, message, headers = {}) {
  return response(status, { ok: false, code, message }, headers);
}

function route(handler, ctx) {
  return async (req) => {
    try {
      return await handler(req);
    } catch (error) {
      if (error instanceof ApiError) {
        return fail(error.status, error.code, error.message, error.headers);
      }
      ctx.logger.error('ssh-gateway request failed', error && typeof error.code === 'string' ? error.code : 'INTERNAL_ERROR');
      return fail(500, 'INTERNAL_ERROR', 'SSH 网关内部错误');
    }
  };
}

function bodyObject(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'INVALID_BODY', '请求体必须是 JSON 对象');
  }
  return body;
}

function assertKeys(object, allowed, required = []) {
  const keys = Object.keys(object);
  const unknown = keys.filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new ApiError(400, 'UNKNOWN_FIELDS', `请求包含不允许的字段：${unknown.slice(0, 5).join(', ')}`);
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(object, key) || object[key] === undefined || object[key] === null) {
      throw new ApiError(400, 'MISSING_FIELD', `缺少必填字段：${key}`);
    }
  }
}

function stringField(value, name, { min = 1, max = 255, trim = true, allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw new ApiError(400, 'INVALID_FIELD', `${name} 必须是字符串`);
  const result = trim ? value.trim() : value;
  if (!allowEmpty && result.length === 0) throw new ApiError(400, 'INVALID_FIELD', `${name} 不能为空`);
  if (result.length < min || result.length > max) throw new ApiError(400, 'INVALID_FIELD', `${name} 长度必须在 ${min}-${max} 之间`);
  if (result.includes('\u0000')) throw new ApiError(400, 'INVALID_FIELD', `${name} 不能包含空字符`);
  return result;
}

function integerField(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ApiError(400, 'INVALID_FIELD', `${name} 必须是 ${min}-${max} 的整数`);
  }
  return value;
}

function newId(prefix) {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}

function readJsonFile(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed === null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch { /* best effort */ }
    throw error;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  ApiError,
  assertKeys,
  bodyObject,
  fail,
  integerField,
  newId,
  ok,
  readJsonFile,
  response,
  route,
  sleep,
  stringField,
  writeJsonAtomic,
};
