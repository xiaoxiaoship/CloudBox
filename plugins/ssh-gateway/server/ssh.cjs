'use strict';

const { createHash } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { Client, utils } = require('ssh2');
const { ApiError } = require('./common.cjs');

function hostKeyFingerprint(key) {
  const buffer = Buffer.isBuffer(key) ? key : Buffer.from(key);
  return `SHA256:${createHash('sha256').update(buffer).digest('base64').replace(/=+$/g, '')}`;
}

function hostKeyInfo(key) {
  const buffer = Buffer.isBuffer(key) ? key : Buffer.from(key);
  let algorithm = 'unknown';
  try {
    const parsed = utils.parseKey(buffer);
    if (!(parsed instanceof Error)) {
      algorithm = Array.isArray(parsed) ? String(parsed[0]?.type || 'unknown') : String(parsed.type || 'unknown');
    }
  } catch {
    // Fingerprint remains usable even when the algorithm name is unknown.
  }
  return { fingerprint: hostKeyFingerprint(buffer), algorithm };
}

function connectionError(error, keyFailure) {
  if (keyFailure instanceof ApiError) return keyFailure;
  const level = error && typeof error === 'object' ? error.level : '';
  const message = error instanceof Error ? error.message : '';
  if (level === 'client-timeout' || /timed out/i.test(message)) {
    return new ApiError(504, 'CONNECT_TIMEOUT', '连接 SSH 目标超时');
  }
  if (level === 'client-authentication') {
    return new ApiError(502, 'SSH_AUTH_FAILED', 'SSH 认证失败，请检查目标的用户名和凭据');
  }
  return new ApiError(502, 'SSH_CONNECT_FAILED', '无法连接到 SSH 目标');
}

function abortError(code) {
  if (code === 'TOKEN_REVOKED') return new ApiError(401, 'TOKEN_REVOKED', 'API Token 已撤销');
  if (code === 'TOKEN_EXPIRED') return new ApiError(401, 'TOKEN_EXPIRED', 'API Token 已过期');
  if (code === 'PLUGIN_STOPPED') return new ApiError(503, 'PLUGIN_STOPPED', 'SSH 网关插件已停止');
  if (code === 'HOST_POLICY_CHANGED') return new ApiError(403, 'HOST_POLICY_CHANGED', '目标主机已被安全策略禁止');
  return new ApiError(502, 'OPERATION_ABORTED', 'SSH 操作已中止');
}

/**
 * Connect with TOFU host-key verification. The callback persists a first-seen
 * key synchronously before the handshake continues; a pinned mismatch fails.
 */
function connectTarget(options) {
  const {
    target,
    auth,
    connectHost,
    readyTimeoutMs,
    onHostKey,
    onHostKeyMismatch,
    onClient,
  } = options;
  return new Promise((resolve, reject) => {
    const client = new Client();
    if (typeof onClient === 'function') onClient(client);
    const pinned = target.hostKey && typeof target.hostKey.fingerprint === 'string'
      ? { ...target.hostKey }
      : null;
    let settled = false;
    let keyFailure = null;
    let timer = null;
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(client);
    };
    client.on('error', (error) => {
      if (!settled) finish(connectionError(error, keyFailure));
    });
    client.on('ready', () => finish());
    client.on('close', () => {
      if (!settled) finish(keyFailure instanceof ApiError ? keyFailure : new ApiError(502, 'SSH_CONNECT_FAILED', 'SSH 连接在握手完成前关闭'));
    });
    timer = setTimeout(() => {
      if (!settled) {
        finish(new ApiError(504, 'CONNECT_TIMEOUT', '连接 SSH 目标超时'));
        try { client.end(); } catch { /* best effort */ }
      }
    }, Math.max(100, readyTimeoutMs + 500));
    timer.unref?.();

    const hostVerifier = (key) => {
      try {
        const info = hostKeyInfo(key);
        if (pinned === null) {
          if (typeof onHostKey === 'function') onHostKey(info);
          return true;
        }
        if (info.fingerprint !== pinned.fingerprint) {
          keyFailure = new ApiError(409, 'HOST_KEY_MISMATCH', 'SSH 主机密钥与已记录的指纹不一致，已拒绝连接');
          if (typeof onHostKeyMismatch === 'function') onHostKeyMismatch(info, pinned);
          return false;
        }
        return true;
      } catch {
        keyFailure = new ApiError(500, 'HOST_KEY_STORE_FAILED', '无法记录 SSH 主机密钥指纹');
        return false;
      }
    };

    try {
      client.connect({
        host: connectHost,
        port: target.port,
        username: target.username,
        readyTimeout: readyTimeoutMs,
        hostVerifier,
        tryKeyboard: false,
        ...auth,
      });
    } catch {
      finish(new ApiError(502, 'SSH_CONNECT_FAILED', '无法连接到 SSH 目标'));
    }
  });
}

function shellCloseError(error) {
  return new ApiError(502, 'SSH_SHELL_FAILED', '无法打开远程交互终端');
}

async function openShell(options) {
  const client = await connectTarget(options);
  try {
    const stream = await new Promise((resolve, reject) => {
      client.shell({ term: 'xterm-256color', cols: options.cols, rows: options.rows }, (error, channel) => {
        if (error) reject(shellCloseError(error));
        else resolve(channel);
      });
    });
    return { client, stream };
  } catch (error) {
    try { client.end(); } catch { /* best effort */ }
    throw error;
  }
}

function runExec(options) {
  const {
    target,
    auth,
    connectHost,
    readyTimeoutMs,
    onHostKey,
    onHostKeyMismatch,
    command,
    timeoutMs,
    maxOutputBytes,
    tokenExpiresAt,
  } = options;

  let abortCode = null;
  let client = null;
  let abortCurrent = null;
  const aborted = () => {
    if (abortCode !== null) throw abortError(abortCode);
  };

  const promise = (async () => {
    try {
      const connection = await connectTarget({
        target,
        auth,
        connectHost,
        readyTimeoutMs,
        onHostKey,
        onHostKeyMismatch,
        onClient: (value) => { client = value; },
      });
      client = connection;
      aborted();
      if (Number.isFinite(tokenExpiresAt) && Date.now() >= tokenExpiresAt) {
        throw new ApiError(401, 'TOKEN_EXPIRED', 'API Token 已过期');
      }
      return await new Promise((resolve, reject) => {
        let settled = false;
        let timer = null;
        let channelClosed = false;
        const stdoutChunks = [];
        const stderrChunks = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let stdoutTruncated = false;
        let stderrTruncated = false;
        let stderrDecoder = null;
        let stream = null;

        const cleanup = () => {
          if (timer !== null) clearTimeout(timer);
          timer = null;
          abortCurrent = null;
          try { client.end(); } catch { /* best effort */ }
        };
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (error) reject(error);
          else resolve(value);
        };
        const failWithAbort = () => {
          if (abortCode !== null) finish(abortError(abortCode));
          return abortCode !== null;
        };
        abortCurrent = () => {
          if (!failWithAbort()) {
            try { stream?.close(); } catch { /* best effort */ }
            finish(abortError(abortCode || 'OPERATION_ABORTED'));
          }
        };
        if (abortCode !== null) {
          abortCurrent();
          return;
        }
        const startedAt = Date.now();
        const remainingByToken = Number.isFinite(tokenExpiresAt) ? tokenExpiresAt - startedAt : Infinity;
        const deadlineMs = Math.min(timeoutMs, remainingByToken);
        const timeoutCode = remainingByToken < timeoutMs ? 'TOKEN_EXPIRED' : 'EXEC_TIMEOUT';
        timer = setTimeout(() => {
          if (timeoutCode === 'TOKEN_EXPIRED') {
            finish(new ApiError(401, 'TOKEN_EXPIRED', 'API Token 已过期'));
          } else {
            finish(new ApiError(504, 'EXEC_TIMEOUT', '远程命令执行超时'));
          }
          try { stream?.close(); } catch { /* best effort */ }
        }, Math.max(1, deadlineMs));
        timer.unref?.();

        client.on('error', (error) => {
          if (failWithAbort()) return;
          finish(new ApiError(502, 'SSH_CONNECTION_LOST', '远程命令执行期间 SSH 连接中断'));
        });
        client.on('close', () => {
          if (settled) return;
          // Give the channel's own close event a moment to deliver its exit code.
          const check = setTimeout(() => {
            if (settled || channelClosed) return;
            if (failWithAbort()) return;
            finish(new ApiError(502, 'SSH_CONNECTION_LOST', '远程命令执行期间 SSH 连接中断'));
          }, 100);
          check.unref?.();
        });

        client.exec(command, (error, channel) => {
          if (settled) {
            try { channel?.close(); } catch { /* best effort */ }
            return;
          }
          if (error) {
            finish(new ApiError(502, 'SSH_EXEC_FAILED', 'SSH 服务器拒绝执行命令'));
            return;
          }
          stream = channel;
          stderrDecoder = new StringDecoder('utf8');
          channel.on('data', (chunk) => {
            if (stdoutBytes >= maxOutputBytes) {
              stdoutTruncated = true;
              return;
            }
            const remaining = maxOutputBytes - stdoutBytes;
            const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
            if (slice.length < chunk.length) stdoutTruncated = true;
            stdoutChunks.push(slice);
            stdoutBytes += slice.length;
          });
          if (channel.stderr) {
            channel.stderr.on('data', (chunk) => {
              if (stderrBytes >= maxOutputBytes) {
                stderrTruncated = true;
                return;
              }
              const remaining = maxOutputBytes - stderrBytes;
              const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
              if (slice.length < chunk.length) stderrTruncated = true;
              stderrChunks.push(slice);
              stderrBytes += slice.length;
            });
            channel.stderr.on('error', () => { /* stdout/close carries the result */ });
          }
          channel.on('error', () => {
            if (failWithAbort()) return;
            finish(new ApiError(502, 'SSH_EXEC_FAILED', '远程命令执行失败'));
          });
          channel.on('close', (code, signal) => {
            channelClosed = true;
            if (settled) return;
            const stdout = Buffer.concat(stdoutChunks).toString('utf8');
            const stderr = Buffer.concat(stderrChunks).toString('utf8') + (stderrDecoder ? stderrDecoder.end() : '');
            finish(null, {
              stdout,
              stderr,
              exitCode: Number.isInteger(code) ? code : null,
              signal: typeof signal === 'string' ? signal : null,
              timedOut: false,
              truncated: stdoutTruncated || stderrTruncated,
              stdoutTruncated,
              stderrTruncated,
              durationMs: Date.now() - startedAt,
              ok: true,
            });
          });
        });
      });
    } catch (error) {
      if (abortCode !== null) throw abortError(abortCode);
      throw error;
    }
  })();

  return {
    promise,
    abort(code) {
      if (abortCode !== null) return;
      abortCode = code;
      try { abortCurrent?.(); } catch { /* best effort */ }
      try { client?.end(); } catch { /* best effort */ }
    },
  };
}

module.exports = {
  connectTarget,
  hostKeyFingerprint,
  hostKeyInfo,
  openShell,
  runExec,
};
