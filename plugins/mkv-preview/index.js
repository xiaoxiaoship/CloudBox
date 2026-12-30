/* CloudBox mkv-preview plugin (CommonJS child process). */
'use strict';

const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const TOKEN_TTL_MS = 60 * 60 * 1000;
const CACHE_TTL_MS = 60 * 60 * 1000;
const FFMPEG_TIMEOUT_MS = 15 * 60 * 1000;
const tokens = new Map();
const jobs = new Map();

module.exports = async function activate(ctx) {
  ctx.logger.info('mkv-preview activated');

  // A small process-local queue keeps ffmpeg work bounded by configuration.
  // The host still owns authentication, safePath and Range streaming.
  const queue = createQueue(() => {
    const raw = Number(ctx.config.get('maxConcurrent', 1));
    return Number.isFinite(raw) ? Math.max(1, Math.min(4, Math.floor(raw))) : 1;
  });

  ctx.schedule('*/10 * * * *', () => {
    void cleanup().catch((error) => ctx.logger.error('cleanup failed', String(error)));
  });

  const router = ctx.createRouter();

  router.get('/preview', async () => {
    return {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' },
      body: fs.readFileSync(path.join(__dirname, 'preview.html'), 'utf8'),
    };
  });

  router.get('/prepare', async (req) => {
    const user = requireUser(req);
    const requested = typeof req.query.path === 'string' ? req.query.path : '';
    if (requested.trim() === '') return error(400, 'MISSING_PATH', '缺少文件路径', 'Missing file path');
    const jobId = randomBytes(16).toString('hex');
    const job = { id: jobId, userId: user.id, status: 'queued', createdAt: Date.now() };
    jobs.set(jobId, job);
    void queue.run(async () => {
      job.status = 'running';
      job.startedAt = Date.now();
      try {
        const result = await prepare(user, requested);
        job.result = result;
        job.status = result && result.ok ? 'done' : 'error';
      } catch (cause) {
        const message = messageOf(cause);
        job.result = {
          ok: false,
          code: 'PREPARE_FAILED',
          message: `预览准备失败：${message}`,
          messageEn: `Could not prepare preview: ${message}`,
        };
        job.status = 'error';
      } finally {
        job.finishedAt = Date.now();
      }
    }).catch((cause) => {
      job.status = 'error';
      job.finishedAt = Date.now();
      job.result = { ok: false, code: 'PREPARE_FAILED', message: messageOf(cause), messageEn: messageOf(cause) };
    });
    return { status: 202, headers: { 'content-type': 'application/json' }, body: { ok: true, jobId, status: 'queued' } };
  });

  router.get('/status', async (req) => {
    const user = requireUser(req);
    const job = jobs.get(String(req.query.jobId || ''));
    if (!job || job.userId !== user.id) {
      return error(404, 'JOB_NOT_FOUND', '预览任务不存在或已过期', 'Preview job not found or expired');
    }
    if (job.status === 'queued' || job.status === 'running') {
      return { status: 200, headers: { 'content-type': 'application/json' }, body: { ok: true, status: job.status } };
    }
    if (job.status === 'done') {
      return { status: 200, headers: { 'content-type': 'application/json' }, body: { ...job.result, status: 'done' } };
    }
    return { status: 200, headers: { 'content-type': 'application/json' }, body: { ...(job.result || { ok: false }), status: 'error' } };
  });

  router.get('/stream', async (req) => {
    const user = requireUser(req);
    const entry = tokens.get(String(req.query.token || ''));
    if (!entry || entry.userId !== user.id) return error(404, 'STREAM_NOT_FOUND', '预览已过期，请重新打开', 'Preview expired; reopen the file');
    if (!fs.existsSync(entry.absolutePath)) return error(404, 'STREAM_NOT_FOUND', '预览文件已过期，请重新打开', 'Preview file expired; reopen the file');
    return {
      status: 200,
      headers: { 'cache-control': 'private, no-store' },
      body: {
        __cloudboxFile: entry.relativePath,
        mime: entry.mime,
        name: entry.name,
      },
    };
  });

  ctx.registerRouter('', router);

  async function prepare(user, requested) {
    // Runs as a background job; /prepare itself returns immediately.
    // Host bridge: user + relative path in, private plugin storage path out.
    // No host filesystem path is ever returned to the plugin.
    const material = await ctx.file.preparePreview(user.id, requested);
    const materialPath = path.join(ctx.storage.dir, ...String(material.path || '').split('/'));
    const downloadUrl = await ctx.file.getUrl(user.id, requested)
      .then((value) => value && typeof value.url === 'string' ? value.url : '')
      .catch(() => '');

    try {
      return await (async () => {
        let streams;
        try {
          streams = await probe(materialPath);
        } catch (cause) {
          return {
            ok: false,
            code: 'FFPROBE_FAILED',
            message: `无法检测 MKV 编码：${messageOf(cause)}`,
            messageEn: `Could not inspect the MKV codec: ${messageOf(cause)}`,
            downloadUrl,
          };
        }
        const video = streams.find((stream) => stream.codec_type === 'video');
        const audio = streams.find((stream) => stream.codec_type === 'audio');
        if (!video) {
          return {
            ok: false,
            code: 'NO_VIDEO',
            message: '这个 MKV 没有可播放的视频轨道，请下载观看。',
            messageEn: 'This MKV has no playable video track. Download it to watch.',
            downloadUrl,
          };
        }
        const videoCodec = String(video.codec_name || '').toLowerCase();
        const audioCodec = audio ? String(audio.codec_name || '').toLowerCase() : '';
        const compatible = videoCodec === 'h264' && (audioCodec === '' || audioCodec === 'aac');
        const allowTranscode = ctx.config.get('allowTranscode', true) !== false;
        if (!compatible && !allowTranscode) {
          return {
            ok: false,
            code: 'UNSUPPORTED_CODEC',
            videoCodec,
            audioCodec,
            message: `当前编码浏览器不支持（视频 ${videoCodec || '未知'}，音频 ${audioCodec || '无'}），请下载观看。`,
            messageEn: `This codec is not supported by the browser (video ${videoCodec || 'unknown'}, audio ${audioCodec || 'none'}). Download to watch.`,
            downloadUrl,
          };
        }

        const previewDirectory = path.join(ctx.storage.dir, 'previews');
        await fsp.mkdir(previewDirectory, { recursive: true });
        const jobId = randomBytes(20).toString('hex');
        const relativePath = `previews/${jobId}.mp4`;
        const outputPath = path.join(previewDirectory, `${jobId}.mp4`);
        try {
          if (compatible) {
            await runBinary('ffmpegPath', 'ffmpeg', [
              '-nostdin', '-y', '-i', materialPath,
              '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
              '-movflags', '+faststart', outputPath,
            ], FFMPEG_TIMEOUT_MS);
          } else {
            await runBinary('ffmpegPath', 'ffmpeg', [
              '-nostdin', '-y', '-i', materialPath,
              '-map', '0:v:0', '-map', '0:a:0?',
              '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
              '-c:a', 'aac', '-b:a', '128k',
              '-movflags', '+faststart', outputPath,
            ], FFMPEG_TIMEOUT_MS);
          }
        } catch (cause) {
          await fsp.unlink(outputPath).catch(() => {});
          return {
            ok: false,
            code: 'FFMPEG_FAILED',
            message: `无法生成浏览器预览：${messageOf(cause)}`,
            messageEn: `Could not create a browser preview: ${messageOf(cause)}`,
            downloadUrl,
          };
        }
        const token = randomBytes(24).toString('hex');
        tokens.set(token, {
          userId: user.id,
          relativePath,
          absolutePath: outputPath,
          name: `${path.basename(requested)}.mp4`,
          mime: 'video/mp4',
          createdAt: Date.now(),
        });
        return {
          ok: true,
          token,
          streamUrl: `/api/plugins/mkv-preview/stream?token=${encodeURIComponent(token)}`,
          downloadUrl,
          videoCodec,
          audioCodec,
          transcoded: !compatible,
        };
      })();
    } finally {
      await fsp.unlink(materialPath).catch(() => {});
    }
  }

  async function probe(materialPath) {
    const result = await runBinary('ffprobePath', 'ffprobe', [
      '-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', materialPath,
    ], 30_000);
    const parsed = JSON.parse(result.stdout || '{}');
    return Array.isArray(parsed.streams) ? parsed.streams : [];
  }

  async function runBinary(configKey, fallback, args, timeoutMs) {
    const configured = String(ctx.config.get(configKey, fallback) || fallback).trim() || fallback;
    const candidates = [configured];
    if (process.platform === 'win32') {
      candidates.push(`C:\\Tools\\ffmpeg\\${fallback}.exe`);
    }
    let lastError = null;
    for (const candidate of [...new Set(candidates)]) {
      try {
        const result = await spawnResult(candidate, args, timeoutMs);
        return result;
      } catch (cause) {
        lastError = cause;
        if (cause && cause.code !== 'ENOENT') break;
      }
    }
    throw lastError || new Error(`${fallback} 不可用`);
  }

  async function cleanup() {
    const cutoff = Date.now() - CACHE_TTL_MS;
    for (const folder of ['preview-materials', 'previews']) {
      const directory = path.join(ctx.storage.dir, folder);
      for (const name of await fsp.readdir(directory).catch(() => [])) {
        const target = path.join(directory, name);
        try {
          const info = await fsp.stat(target);
          if (info.isFile() && info.mtimeMs < cutoff) await fsp.unlink(target);
        } catch { /* race */ }
      }
    }
    for (const [token, entry] of tokens) {
      if (entry.createdAt < cutoff || !fs.existsSync(entry.absolutePath)) tokens.delete(token);
    }
    for (const [id, job] of jobs) {
      const finished = job.finishedAt || job.startedAt || job.createdAt;
      if (finished < cutoff) jobs.delete(id);
    }
  }
};

function requireUser(req) {
  if (!req || !req.user || !Number.isSafeInteger(req.user.id)) {
    const error = new Error('未登录');
    error.status = 401;
    throw error;
  }
  return req.user;
}

function error(status, code, message, messageEn) {
  return { status, headers: { 'content-type': 'application/json' }, body: { ok: false, code, message, messageEn } };
}

function messageOf(cause) {
  return cause instanceof Error ? cause.message : String(cause);
}

function createQueue(maxConcurrent) {
  let active = 0;
  const pending = [];
  return {
    run(task) {
      return new Promise((resolve, reject) => {
        pending.push({ task, resolve, reject });
        pump();
      });
    },
  };

  function pump() {
    while (active < maxConcurrent() && pending.length > 0) {
      const item = pending.shift();
      active += 1;
      Promise.resolve()
        .then(item.task)
        .then(item.resolve, item.reject)
        .finally(() => {
          active -= 1;
          pump();
        });
    }
  }
}

function spawnResult(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(reject, new Error('ffmpeg 处理超时'));
    }, timeoutMs);
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (cause) {
      finish(reject, cause);
      return;
    }
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (cause) => finish(reject, cause));
    child.on('close', (code) => {
      if (code === 0) finish(resolve, { stdout, stderr });
      else finish(reject, new Error(stderr.trim().split(/\r?\n/).slice(-5).join(' ').slice(0, 800) || `退出码 ${code}`));
    });
  });
}
