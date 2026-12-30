import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { ScanRepository, ScanStatus } from '../db/repositories/scanRepo.ts';
import type { SessionUser } from '../types/models.ts';
import type { AuditService } from './auditService.ts';
import {
  FILE_ERROR,
  FileServiceError,
  type DownloadTarget,
  type FileService,
  type RequestContext,
} from './fileService.ts';
import type { SettingsService } from './settingsService.ts';
import type { TaskService } from './taskService.ts';
import { scanGate } from '../../server/concurrency.ts';

export const SCAN_MAX_API_BYTES = 32 * 1024 * 1024;

export interface VirusTotalResult {
  positives: number;
  details?: unknown;
}

export interface VirusTotalClient {
  lookup(hash: string, apiKey: string): Promise<VirusTotalResult>;
}

export interface LocalScanResult {
  infected: boolean;
  details?: unknown;
}

export interface LocalScanOptions {
  maxFileBytes: number;
  maxScanBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface LocalScanner {
  scan(filePath: string, localPath: string, options?: LocalScanOptions): Promise<LocalScanResult>;
}

export interface ScanResult {
  status: 'clean' | 'infected';
  sha256: string;
  engine: string;
  details: unknown;
}

const defaultVirusTotalClient: VirusTotalClient = {
  async lookup(hash, apiKey) {
    const response = await fetch(
      `https://www.virustotal.com/api/v3/files/${encodeURIComponent(hash)}`,
      {
        headers: { 'x-apikey': apiKey },
        signal: AbortSignal.timeout(20_000),
      },
    );

    if (response.status === 404) {
      return { positives: 0, details: { notFound: true } };
    }
    if (!response.ok) {
      throw new Error(`VirusTotal 返回 HTTP ${response.status}`);
    }

    const body = (await response.json()) as {
      data?: {
        attributes?: {
          last_analysis_stats?: { positives?: number };
          meaningful_name?: string;
        };
      };
    };
    const positives = body.data?.attributes?.last_analysis_stats?.positives ?? 0;
    return {
      positives,
      details: {
        name: body.data?.attributes?.meaningful_name ?? null,
        stats: body.data?.attributes?.last_analysis_stats ?? null,
      },
    };
  },
};

function resolveClamscanBinary(localPath: string): string | null {
  const root = localPath.trim();
  if (!root) return null;

  try {
    if (statSync(root).isFile()) return root;
  } catch {
    return null;
  }

  for (const candidate of [
    path.join(root, 'clamscan.exe'),
    path.join(root, 'clamscan'),
    path.join(root, 'clamdscan.exe'),
    path.join(root, 'clamdscan'),
    path.join(root, 'bin', 'clamscan.exe'),
    path.join(root, 'bin', 'clamscan'),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function parseClamscanOutput(stdout: string): { infected: boolean; viruses: string[] } {
  const viruses: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    const found = /^.+?:\s+(.+?)\s+FOUND$/.exec(line);
    if (found !== null && found[1] !== undefined) {
      const name = found[1].trim();
      if (name !== '' && !viruses.includes(name)) viruses.push(name);
    }
  }
  return { infected: viruses.length > 0, viruses };
}

const defaultLocalScanner: LocalScanner = {
  scan(filePath, localPath, options) {
    const binary = resolveClamscanBinary(localPath);
    if (binary === null) {
      return Promise.reject(new Error('未在配置的 ClamAV 目录中找到 clamscan/clamdscan'));
    }
    if (options?.signal?.aborted) {
      return Promise.reject(new Error('ClamAV 扫描已取消'));
    }
    return new Promise<LocalScanResult>((resolve, reject) => {
      const isClamdscan = /^clamdscan(?:\.exe)?$/i.test(path.basename(binary));
      const args = isClamdscan
        ? ['--no-summary', '--stdout', filePath]
        : ['--no-summary', '--stdout', '--remove=no', '--scan-archive=yes', '-r', filePath];
      let settled = false;
      let stdout = '';
      let stderr = '';
      const child = spawn(binary, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const signal = options?.signal;
      let timer: NodeJS.Timeout | null = null;

      const finish = (error: Error | null, infected = false, viruses: string[] = []): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (error !== null) reject(error);
        else resolve({ infected, details: { viruses } });
      };
      const onAbort = (): void => {
        child.kill();
        finish(new Error('ClamAV 扫描已取消'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => {
        child.kill();
        finish(new Error('ClamAV 扫描超时'));
      }, options?.timeoutMs ?? 300_000);
      timer.unref?.();
      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < 65_536) stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 4_096) stderr += chunk.toString('utf8');
      });
      child.once('error', (error) => finish(error));
      child.once('close', (code) => {
        if (settled) return;
        const parsed = parseClamscanOutput(stdout);
        if (code === 0) {
          finish(null, parsed.infected, parsed.viruses);
        } else if (code === 1) {
          finish(null, true, parsed.viruses);
        } else {
          finish(new Error(`ClamAV 扫描失败（退出码 ${code ?? 'unknown'}）${stderr.trim() ? `：${stderr.trim()}` : ''}`));
        }
      });
    });
  },
};

async function sha256File(filePath: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    if (signal?.aborted) throw new Error('ClamAV 扫描已取消');
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

/**
 * 双模式云查杀：
 *  - api：SHA-256 + VirusTotal（>32MB 拒绝）
 *  - local：调用 ClamAV 的 clamscan/clamdscan
 * 查杀结果写入 file_scans，下载/分享/解压由 FileService 统一强制拦截。
 */
export class ScanService {
  private readonly files: FileService;
  private readonly scans: ScanRepository;
  private readonly settings: SettingsService;
  private readonly tasks: TaskService;
  private readonly audit: AuditService;
  private readonly virusTotal: VirusTotalClient;
  private readonly localScanner: LocalScanner;
  private readonly now: () => number;

  constructor(options: {
    files: FileService;
    scans: ScanRepository;
    settings: SettingsService;
    tasks: TaskService;
    audit: AuditService;
    virusTotal?: VirusTotalClient;
    localScanner?: LocalScanner;
    now?: () => number;
  }) {
    this.files = options.files;
    this.scans = options.scans;
    this.settings = options.settings;
    this.tasks = options.tasks;
    this.audit = options.audit;
    this.virusTotal = options.virusTotal ?? defaultVirusTotalClient;
    this.localScanner = options.localScanner ?? defaultLocalScanner;
    this.now = options.now ?? Date.now;
  }

  async start(
    user: SessionUser,
    filePath: string,
    ctx: RequestContext,
  ): Promise<{ taskId: string }> {
    if (!this.settings.get('allow_user_scan')) {
      throw new FileServiceError(FILE_ERROR.FEATURE_DISABLED, '管理员已关闭安全查杀权限', 403);
    }
    if (!this.settings.get('scan.enabled')) {
      throw new FileServiceError(FILE_ERROR.FEATURE_DISABLED, '安全查杀总开关未开启', 403);
    }

    // 允许重新扫描已标记 infected 的文件，便于复核
    const target = await this.files.inspectFile(user, filePath, ctx, 'file.scan', {
      allowInfected: true,
    });
    const mode = this.settings.get('scan.mode');

    if (mode === 'local' && target.size > this.settings.get('scan.localMaxBytes')) {
      const task = this.tasks.create(user.id, 'scan', 'skipped');
      this.tasks.update(task.id, {
        result: {
          filePath: target.relativePath,
          status: 'skipped',
          reason: 'LOCAL_SCAN_FILE_TOO_LARGE',
          maxBytes: this.settings.get('scan.localMaxBytes'),
        },
      });
      this.audit.record({
        actorType: 'user', actorId: user.id, action: 'file.scan', result: 'success',
        targetType: 'file', targetPath: target.relativePath, ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null, requestId: ctx.requestId ?? null,
        detail: { status: 'skipped', reason: 'LOCAL_SCAN_FILE_TOO_LARGE', size: target.size },
      });
      return { taskId: task.id };
    }

    if (mode === 'api' && target.size > SCAN_MAX_API_BYTES) {
      throw new FileServiceError(
        FILE_ERROR.FILE_TOO_LARGE,
        'API 模式仅支持 32MB 以内的文件',
        413,
      );
    }

    const task = this.tasks.create(user.id, 'scan', 'queued', { path: filePath });
    const ticket = scanGate.enqueue(this.settings.get('maxConcurrentScans'), undefined, (position) => {
      this.tasks.update(task.id, { queuePosition: position });
    });
    this.tasks.registerCancel(task.id, () => ticket.cancel());
    void ticket.promise.then(async () => {
      try {
        await this.run(task.id, user, target, ctx);
      } finally {
        ticket.release();
      }
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.tasks.update(task.id, { status: message.includes('cancelled') ? 'cancelled' : 'failed', error: message.includes('cancelled') ? '已取消' : message, queuePosition: null });
    });
    return { taskId: task.id };
  }

  private async run(
    taskId: string,
    user: SessionUser,
    target: DownloadTarget,
    ctx: RequestContext,
  ): Promise<void> {
    const queued = this.tasks.getForUser(taskId, user.id);
    if (queued === null || queued.status === 'cancelled' || queued.status === 'paused') return;
    this.tasks.update(taskId, { status: 'scanning', queuePosition: null });
    const mode = this.settings.get('scan.mode');
    let cancelled = false;
    let localAbort: AbortController | null = null;

    try {
      let result: ScanResult;

      if (mode === 'api') {
        const apiKey = this.settings.get('scan.api_key').trim();
        if (!apiKey) throw new Error('未配置 VirusTotal API Key');
        const sha256 = await sha256File(target.absolutePath);
        const vt = await this.virusTotal.lookup(sha256, apiKey);
        result = {
          status: vt.positives > 0 ? 'infected' : 'clean',
          sha256,
          engine: 'virustotal',
          details: { positives: vt.positives, ...((vt.details as object | undefined) ?? {}) },
        };
      } else {
        const localPath = this.settings.get('scan.local_path').trim();
        if (!localPath) throw new Error('未配置 ClamAV 目录');
        localAbort = new AbortController();
        this.tasks.registerCancel(taskId, () => {
          cancelled = true;
          localAbort?.abort();
        });
        const local = await this.localScanner.scan(target.absolutePath, localPath, {
          maxFileBytes: this.settings.get('scan.localMaxBytes'),
          maxScanBytes: this.settings.get('scan.localMaxBytes'),
          timeoutMs: this.settings.get('scan.localTimeoutSeconds') * 1_000,
          signal: localAbort.signal,
        });
        if (cancelled || this.tasks.getForUser(taskId, user.id)?.status === 'cancelled') return;
        result = {
          status: local.infected ? 'infected' : 'clean',
          sha256: await sha256File(target.absolutePath, localAbort.signal),
          engine: 'clamav',
          details: local.details ?? null,
        };
      }

      if (cancelled || this.tasks.getForUser(taskId, user.id)?.status === 'cancelled') return;
      const status: ScanStatus = result.status;
      const scannedAt = this.now();
      this.scans.upsert({
        userId: user.id,
        filePath: target.relativePath,
        status,
        sha256: result.sha256,
        engine: result.engine,
        details: JSON.stringify(result.details),
        scannedAt,
      });

      this.tasks.update(taskId, {
        status: result.status,
        result: {
          filePath: target.relativePath,
          status: result.status,
          sha256: result.sha256,
          engine: result.engine,
          details: result.details,
        },
      });

      this.audit.record({
        actorType: 'user',
        actorId: user.id,
        action: 'file.scan',
        result: 'success',
        targetType: 'file',
        targetPath: target.relativePath,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        requestId: ctx.requestId ?? null,
        detail: { status: result.status, engine: result.engine, sha256: result.sha256 },
      });
    } catch (error) {
      if (cancelled || this.tasks.getForUser(taskId, user.id)?.status === 'cancelled') return;
      const message = error instanceof Error ? error.message : String(error);
      // 重新扫描失败时不能覆盖之前已确认的 infected 结论，否则会意外解锁下载。
      const previous = this.scans.get(user.id, target.relativePath);
      if (previous?.status !== 'infected') {
        this.scans.upsert({
          userId: user.id,
          filePath: target.relativePath,
          status: 'failed',
          sha256: null,
          engine: mode === 'api' ? 'virustotal' : 'clamav',
          details: JSON.stringify({ error: message }),
          scannedAt: this.now(),
        });
      }
      this.tasks.update(taskId, { status: 'failed', error: message });
      this.audit.record({
        actorType: 'user',
        actorId: user.id,
        action: 'file.scan',
        result: 'error',
        targetType: 'file',
        targetPath: target.relativePath,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        requestId: ctx.requestId ?? null,
        detail: { message },
      });
    } finally {
      this.tasks.unregisterCancel(taskId);
    }
  }
}
