import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createServer, connect as netConnect, type Server as NetServer, type Socket } from 'node:net';
import { request as httpRequest, createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CoreServices } from '../container.ts';
import type { SessionUser } from '../types/models.ts';
import type { RequestContext } from './fileService.ts';
import { FILE_ERROR, FileServiceError } from './fileService.ts';
import type { TaskRecord } from './taskService.ts';
import type { SettingsService } from './settingsService.ts';
import type { TaskService } from './taskService.ts';
import type { AuditService } from './auditService.ts';
import { downloadGate } from '../../server/concurrency.ts';
import { recordDownloadBytes, recordUploadBytes } from '../../server/traffic.ts';
import type { EventBus } from './eventBus.ts';
import { AntiLeechService } from './antiLeechService.ts';

const READ_ONLY_RPC = new Set([
  'aria2.tellStatus', 'aria2.tellActive', 'aria2.tellWaiting', 'aria2.tellStopped',
  'aria2.getPeers', 'aria2.getGlobalStat', 'aria2.getGlobalOption', 'aria2.getVersion',
]);

let staleAriaCleanup: Promise<void> | null = null;

function cleanupStaleAriaProcesses(): Promise<void> {
  if (staleAriaCleanup) return staleAriaCleanup;
  staleAriaCleanup = new Promise<void>((resolve) => {
    let pending = 2;
    const done = (): void => { pending -= 1; if (pending === 0) resolve(); };
    execFile('taskkill.exe', ['/F', '/IM', 'aria2c.exe'], { windowsHide: true }, done);
    execFile('taskkill.exe', ['/F', '/IM', 'aria2-next.exe'], { windowsHide: true }, done);
  });
  return staleAriaCleanup;
}

function base32ToHex(value: string): string | null {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of value.toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index < 0) return null;
    bits += index.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
  }
  return bytes.length === 20 ? Buffer.from(bytes).toString('hex') : null;
}

function bittorrentInfoHash(url: string): string | null {
  if (!url.toLowerCase().startsWith('magnet:?')) return null;
  const query = url.slice(url.indexOf('?') + 1);
  const xt = new URLSearchParams(query).get('xt');
  const match = /^urn:btih:([a-z0-9]+)$/i.exec(xt ?? '');
  if (!match) return null;
  const value = match[1]!;
  if (/^[0-9a-f]{40}$/i.test(value)) return value.toLowerCase();
  if (/^[a-z2-7]{32}$/i.test(value)) return base32ToHex(value);
  return null;
}

export interface DownloadPeer {
  ip: string;
  port: number;
  downloadSpeed: number;
  uploadSpeed: number;
  client: string;
  seeder: boolean;
  progress?: number;
  peerId?: string;
  country?: string;
  countryCode?: string;
  blocked?: boolean;
  blockReason?: string | null;
}

interface DownloadPayload {
  url: string;
  targetDir: string;
  name: string;
  kind: 'http' | 'ftp' | 'bt';
  displayName: string;
}

type EngineKind = 'legacy' | 'next';

interface Controller {
  taskId: string;
  engineKind: EngineKind;
  migrated: boolean;
  user: SessionUser;
  payload: DownloadPayload;
  tempRoot: string;
  ticket: ReturnType<typeof downloadGate.enqueue>;
  gid: string | null;
  lastCompletedBytes: number;
  lastUploadedBytes: number;
  startedAt: number;
  pausedAt: number;
  btMetadataSince: number;
  cancelled: boolean;
  paused: boolean;
  running: boolean;
}

interface Engine {
  kind: EngineKind;
  child: ChildProcess;
  port: number;
  secret: string;
  proxy: HttpServer;
  proxyPort: number;
}

interface AriaFile {
  path?: string;
  length?: string;
  completedLength?: string;
  selected?: string;
}

interface AriaStatus {
  status: string;
  completedLength: string;
  totalLength: string;
  downloadSpeed: string;
  uploadLength?: string;
  files?: AriaFile[];
  followedBy?: string[];
  following?: string;
  errorCode?: string;
  errorMessage?: string;
}

const PRIVATE_V4 = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^198\.(1[89])\./,
];

function normalizeIp(value: string): string {
  const mapped = value.startsWith('::ffff:') ? value.slice(7) : value;
  return mapped === '0:0:0:0:0:0:0:1' ? '::1' : mapped;
}

function isPrivateIp(value: string): boolean {
  const ip = normalizeIp(value);
  const version = isIP(ip);
  if (version === 4) return PRIVATE_V4.some((pattern) => pattern.test(ip));
  if (version === 6) {
    const lower = ip.toLowerCase();
    return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb');
  }
  return false;
}

function resolveAria2NextBinary(): string {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    path.join(resourcesPath ?? process.cwd(), 'bin', 'aria2-next.exe'),
    path.join(process.cwd(), 'resources', 'bin', 'aria2-next.exe'),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}

function resolveAria2Binary(): string {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    path.join(resourcesPath ?? process.cwd(), 'bin', 'aria2c.exe'),
    path.join(process.cwd(), 'resources', 'bin', 'aria2c.exe'),
    path.join(process.cwd(), 'resources', 'bin', 'aria2c'),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}

async function findFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function formatBytesPerSecond(value: number): number {
  return Math.max(0, Math.trunc(value));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class DownloaderService {
  private readonly files: CoreServices['files'];
  private readonly users: CoreServices['users'] | null;
  private readonly settings: SettingsService;
  private readonly tasks: TaskService;
  private readonly quotas: CoreServices['quotas'];
  private readonly audit: AuditService;
  private readonly events: EventBus | null;
  private readonly storageRoot: string;
  private readonly tempDir: string;
  private readonly antiLeech: AntiLeechService;
  private readonly aria2Binary: string;
  private readonly aria2NextBinary: string;
  private readonly engines = new Map<EngineKind, Engine>();
  private readonly engineStarting = new Map<EngineKind, Promise<Engine>>();
  private readonly rpcInFlight = new Map<string, Promise<unknown>>();
  private readonly controllers = new Map<string, Controller>();
  private reconcileTimer: NodeJS.Timeout | null = null;
  private antiLeechTimer: NodeJS.Timeout | null = null;
  private antiLeechScanInFlight: Promise<void> | null = null;
  private readonly recentBans: Array<{ ip: string; reason: string; client: string; taskId: string; at: number }> = [];

  constructor(options: {
    files: CoreServices['files'];
    users?: CoreServices['users'];
    settings: SettingsService;
    tasks: TaskService;
    quotas: CoreServices['quotas'];
    audit: AuditService;
    events?: EventBus;
    storageRoot: string;
    tempDir: string;
    dataDir?: string;
    aria2Binary?: string;
    aria2NextBinary?: string;
  }) {
    this.files = options.files;
    this.users = options.users ?? null;
    this.settings = options.settings;
    this.tasks = options.tasks;
    this.quotas = options.quotas;
    this.audit = options.audit;
    this.events = options.events ?? null;
    this.storageRoot = options.storageRoot;
    this.tempDir = options.tempDir;
    this.antiLeech = new AntiLeechService({ dataDir: options.dataDir ?? path.dirname(options.storageRoot) });
    void this.antiLeech.loadImported();
    this.aria2Binary = options.aria2Binary ?? resolveAria2Binary();
    this.aria2NextBinary = options.aria2NextBinary ?? resolveAria2NextBinary();
    process.once('exit', () => {
      for (const engine of this.engines.values()) { engine.child.kill(); engine.proxy.close(); }
    });
    setTimeout(() => { void this.sweepOrphans().catch(() => {}); }, 1_000).unref?.();
    setTimeout(() => {
      void this.recoverLegacyPausedTasks().catch(() => {});
    }, 1_500).unref?.();
  }

  async start(
    user: SessionUser,
    input: { url: string; targetPath?: string; name?: string },
    ctx: RequestContext,
  ): Promise<{ taskId: string }> {
    if (!this.settings.get('allow_user_download')) {
      throw new FileServiceError(FILE_ERROR.FEATURE_DISABLED, '管理员已关闭离线下载功能', 403);
    }
    const source = await this.inspectSource(input.url);
    const suggested = (input.name ?? '').trim() || source.suggestedName;
    const prepared = this.files.prepareDownload(user, input.targetPath ?? '', suggested, ctx);
    const task = this.tasks.create(user.id, 'download', 'queued', {
      url: source.url,
      targetDir: prepared.targetDir,
      name: prepared.name,
      kind: source.kind,
      displayName: prepared.name,
    });
    // Keep the working path short: torrent-internal names can already be long
    // enough that adding a full user path and UUID exceeds Windows MAX_PATH.
    const shortId = this.shortTaskId(task.id);
    const tempRoot = path.join(this.tempDir, 'downloads', shortId);
    const residual = `downloads/${shortId}`;
    await mkdir(tempRoot, { recursive: true });
    this.tasks.update(task.id, { residualPaths: [residual] });
    this.events?.emit('download.started', { taskId: task.id, userId: user.id, url: source.url, targetDir: prepared.targetDir, name: prepared.name, kind: source.kind });

    const controller: Controller = {
      taskId: task.id,
      engineKind: source.kind === 'ftp' ? 'legacy' : 'next',
      migrated: false,
      user,
      payload: {
        url: source.url,
        targetDir: prepared.targetDir,
        name: prepared.name,
        kind: source.kind,
        displayName: prepared.name,
      },
      tempRoot,
      ticket: downloadGate.enqueue(this.settings.getLowLevel().downloadConcurrent, undefined, (position) => {
        this.tasks.update(task.id, { queuePosition: position });
      }),
      gid: null,
      lastCompletedBytes: 0,
      lastUploadedBytes: 0,
      startedAt: 0,
      pausedAt: 0,
      btMetadataSince: 0,
      cancelled: false,
      paused: false,
      running: false,
    };
    this.controllers.set(task.id, controller);
    this.registerController(controller, task, true);
    return { taskId: task.id };
  }

  private registerController(controller: Controller, task: TaskRecord, autoStart: boolean): void {
    this.tasks.registerCancel(task.id, () => {
      controller.cancelled = true;
      controller.ticket.cancel();
      if (controller.gid) void this.rpcForController(controller, 'aria2.forceRemove', [controller.gid]).catch(() => {});
      void this.cleanup(controller, !controller.migrated);
    });
    this.tasks.registerPause(task.id, () => {
      controller.paused = true;
      if (controller.pausedAt === 0) controller.pausedAt = Date.now();
      if (controller.gid) void this.rpcForController(controller, 'aria2.pause', [controller.gid]).catch(() => {});
    });
    this.tasks.registerResume(task.id, () => {
      if (controller.pausedAt > 0) {
        const pausedFor = Date.now() - controller.pausedAt;
        if (controller.startedAt > 0) controller.startedAt += pausedFor;
        if (controller.btMetadataSince > 0) controller.btMetadataSince += pausedFor;
        controller.pausedAt = 0;
      }
      controller.paused = false;
      if (controller.gid) void this.rpcForController(controller, 'aria2.unpause', [controller.gid]).catch(() => {});
      if (!controller.running && !controller.cancelled) void this.runController(controller);
    });

    if (autoStart) {
      void controller.ticket.promise
        .then(() => this.runController(controller))
        .catch((error: unknown) => {
          if (controller.cancelled) return;
          const message = error instanceof Error ? error.message : String(error);
          this.tasks.update(task.id, { status: 'failed', error: message, queuePosition: null });
          void this.cleanup(controller, !controller.migrated);
        });
    }
  }

  /**
   * Paused tasks created by the legacy aria2 engine have no controller after a
   * service restart. Re-attach them to aria2-next without touching their temp
   * directory; the first resume rechecks the existing pieces before continuing.
   */
  private async recoverLegacyPausedTasks(): Promise<void> {
    if (this.users === null) return;
    for (const task of this.tasks.listAll(500)) {
      if (task.type !== 'download' || task.status !== 'paused') continue;
      if (this.controllers.has(task.id)) continue;
      const payload = task.payload as Partial<DownloadPayload> | null | undefined;
      if (!payload?.url || (payload.kind !== 'bt' && payload.kind !== 'http')) continue;
      const residual = task.residualPaths?.[0];
      if (!residual) continue;
      const tempRoot = path.resolve(this.tempDir, residual);
      const relative = path.relative(this.tempDir, tempRoot);
      if (relative.startsWith('..') || path.isAbsolute(relative) || !existsSync(tempRoot)) continue;
      const user = this.users.findById(task.userId);
      if (!user || user.status !== 'active') continue;
      const { passwordHash: _passwordHash, ...sessionUser } = user;
      const name = payload.name ?? payload.displayName ?? 'download';
      const controller: Controller = {
        taskId: task.id,
        engineKind: 'next',
        migrated: true,
        user: sessionUser,
        payload: {
          url: payload.url,
          targetDir: payload.targetDir ?? '',
          name,
          kind: payload.kind,
          displayName: payload.displayName ?? name,
        },
        tempRoot,
        ticket: downloadGate.enqueue(this.settings.getLowLevel().downloadConcurrent, undefined, (position) => {
          this.tasks.update(task.id, { queuePosition: position });
        }),
        gid: null,
        lastCompletedBytes: 0,
        lastUploadedBytes: 0,
        startedAt: 0,
        pausedAt: Date.now(),
        btMetadataSince: 0,
        cancelled: false,
        paused: true,
        running: false,
      };
      this.controllers.set(task.id, controller);
      this.registerController(controller, task, false);
      this.tasks.update(task.id, { speed: 0, queuePosition: null });
      this.audit.record({
        actorType: 'system',
        actorId: 0,
        action: 'download.migrate_recheck',
        result: 'success',
        targetType: 'task',
        targetId: task.id,
        targetPath: null,
        ip: null,
        userAgent: null,
        requestId: null,
        detail: { engine: 'aria2-next', tempRoot, progress: task.progress },
      });
    }
  }

  private async rpcForController(
    controller: Controller,
    method: string,
    params: unknown[],
    timeoutMs?: number,
  ): Promise<unknown> {
    const engine = this.engines.get(controller.engineKind);
    if (!engine) throw new Error('下载引擎未启动');
    return this.rpc(engine, method, params, timeoutMs);
  }

  private engineForTask(taskId: string): Engine | null {
    const controller = this.controllers.get(taskId);
    return controller ? this.engines.get(controller.engineKind) ?? null : null;
  }
  async resume(user: SessionUser, taskId: string): Promise<{ taskId: string }> {
    const task = this.tasks.getForUser(taskId, user.id);
    if (!task || task.type !== 'download') {
      throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '下载任务不存在', 404);
    }
    const resumed = this.tasks.resume(taskId, user.id);
    if (!resumed) throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '该任务不能继续', 409);
    return { taskId };
  }

  /**
   * Before restarting a magnet task, clear only stale stopped results.
   * An active/waiting task with the same infohash is still owned by another
   * task, so the caller must not create a duplicate registration.
   */
  async prepareRestart(url: string): Promise<boolean> {
    const infoHash = bittorrentInfoHash(url);
    const engine = this.engines.get('next');
    if (infoHash === null || !engine) return true;
    try {
      const [active, waiting, stopped] = await Promise.all([
        this.rpc(engine, 'aria2.tellActive', []) as Promise<Array<{ gid?: string; infoHash?: string }>>,
        this.rpc(engine, 'aria2.tellWaiting', [0, 200]) as Promise<Array<{ gid?: string; infoHash?: string }>>,
        this.rpc(engine, 'aria2.tellStopped', [0, 200]) as Promise<Array<{ gid?: string; infoHash?: string }>>,
      ]);
      const busy = [...active, ...waiting].some(
        (row) => row.gid !== undefined && String(row.infoHash ?? '').toLowerCase() === infoHash,
      );
      if (busy) return false;
      await Promise.all(
        stopped
          .filter((row) => row.gid !== undefined && String(row.infoHash ?? '').toLowerCase() === infoHash)
          .map((row) => this.rpc(engine, 'aria2.removeDownloadResult', [row.gid!]).catch(() => {})),
      );
      return true;
    } catch {
      // Let the normal addUri path report engine errors if RPC is unhealthy.
      return true;
    }
  }

  async importPeerBlocklist(text: string): Promise<{ rules: number; bytes: number }> {
    if (Buffer.byteLength(text, 'utf8') > 5 * 1024 * 1024) {
      throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, 'Peer 黑名单文件不能超过 5MB', 400);
    }
    const result = await this.antiLeech.importIpFilter(text);
    const engine = this.engines.get('next');
    if (engine) await this.applyPeerBlocklist(engine);
    return result;
  }

  peerBanInfo(): Array<{ ip: string; reason: string; client: string; taskId: string; at: number }> {
    return this.recentBans.slice(0, 100);
  }

  async cleanupPeerBlocklistCache(): Promise<void> {
    await this.antiLeech.cleanupOldVersions();
  }

  peerBlocklistInfo(): { rules: number; bytes: number; imported: boolean } {
    const rules = this.antiLeech.getBlocklistRules().length;
    return {
      rules,
      bytes: this.antiLeech.importedSize(),
      imported: this.antiLeech.hasImported(),
    };
  }

  peerBlocklistRules(limit = 500): { total: number; rules: string[] } {
    const all = this.antiLeech.getBlocklistRules();
    const bounded = Math.max(1, Math.min(2_000, Math.trunc(limit)));
    return { total: all.length, rules: all.slice(0, bounded) };
  }
  async peers(userId: number, taskId: string): Promise<DownloadPeer[]> {
    const task = this.tasks.getForUser(taskId, userId);
    if (!task || task.type !== 'download') {
      throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '下载任务不存在', 404);
    }
    const payload = task.payload as Partial<DownloadPayload> | undefined;
    if (payload?.kind !== 'bt') {
      throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '只有 BT / 磁力任务才有节点详情', 400);
    }
    const controller = this.controllers.get(taskId);
    if (!controller?.gid || task.status !== 'running') return [];
    const engine = this.engines.get(controller.engineKind);
    if (!engine) return [];
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await this.rpc(
        engine,
        'aria2.getPeers',
        [controller.gid],
        this.settings.getLowLevel().downloadPeersTimeoutSeconds * 1_000,
      ) as Array<Record<string, unknown>>;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/No peer data is available|aborted due to timeout|timeout/i.test(message)) return [];
      throw error;
    }
    const low = this.settings.getLowLevel();
    const inspected = this.antiLeech.inspect(taskId, rows, { low, enabled: this.settings.get('download.antiLeech') });
    if (inspected.bans.length > 0) {
      await this.banPeers(taskId, controller, engine, inspected.bans);
    }
    return inspected.peers.map((peer) => ({
      ip: peer.ip,
      port: peer.port,
      downloadSpeed: formatBytesPerSecond(peer.downloadSpeed),
      uploadSpeed: formatBytesPerSecond(peer.uploadSpeed),
      client: peer.client,
      progress: peer.progress,
      peerId: peer.peerId,
      country: peer.country,
      countryCode: peer.countryCode,
      blocked: peer.blocked,
      blockReason: peer.blockReason,
      seeder: peer.seeder,
    }));
  }

  private async banPeers(
    taskId: string,
    controller: Controller,
    engine: Engine,
    bans: Array<{ ip: string; reason: string; client: string }>,
  ): Promise<void> {
    if (!this.settings.get('download.antiLeech') || engine.kind !== 'next') return;
    for (const ban of bans) {
      this.audit.record({
        actorType: 'system',
        actorId: 0,
        action: 'download.peer_ban',
        result: 'success',
        targetType: 'task',
        targetId: taskId,
        targetPath: null,
        ip: ban.ip,
        userAgent: null,
        requestId: null,
        detail: { reason: ban.reason, client: ban.client, userId: controller.user.id },
      });
    }
    await this.applyPeerBlocklist(engine);
  }

  private async applyPeerBlocklist(engine: Engine): Promise<void> {
    if (engine.kind !== 'next' || !this.settings.get('download.antiLeech')) return;
    const rules = this.antiLeech.getBlocklistRules();
    if (rules.length === 0) return;
    await this.rpc(engine, 'aria2.setBtPeerBlocklist', [rules], 10_000).catch(() => {});
  }
  private async inspectSource(raw: string): Promise<{ url: string; kind: DownloadPayload['kind']; suggestedName: string }> {
    const value = raw.trim();
    const low = this.settings.getLowLevel();
    if (!value || value.length > low.downloadUrlMaxLength || /[\r\n]/.test(value)) {
      throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '下载地址不合法', 400);
    }
    if (/^magnet:/i.test(value)) {
      if (!this.settings.get('allow_user_bt')) {
        throw new FileServiceError(FILE_ERROR.FEATURE_DISABLED, '管理员已关闭 BT / DHT 下载', 403);
      }
      let url: URL;
      try { url = new URL(value); } catch { throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '磁力链接不合法', 400); }
      const params = url.searchParams;
      const hasInfoHash = params.getAll('xt').some((item) => /^urn:btih:[a-z0-9]+$/i.test(item));
      if (!hasInfoHash) throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '磁力链接缺少 BTIH', 400);
      // Tracker listings in the wild often contain dead or private hosts.
      // Drop only the unsafe/unreachable tracker parameters and keep the rest
      // of the magnet (DHT and the healthy trackers still work).
      const sanitized = new URL(value);
      const kept = new URLSearchParams();
      const seenTrackers = new Set<string>();
      let trackerCount = 0;
      for (const [key, candidate] of params) {
        if (key === 'tr' && trackerCount >= low.downloadTrackerLimit) continue;
        if (key === 'xs' || key === 'as' || key === 'ws' || key === 'tr') {
          let tracker: URL;
          try {
            tracker = new URL(candidate);
          } catch {
            continue;
          }
          if (key === 'tr') {
            const normalizedTracker = tracker.toString();
            if (seenTrackers.has(normalizedTracker)) continue;
            seenTrackers.add(normalizedTracker);
          }
          if (['http:', 'https:', 'udp:'].includes(tracker.protocol)) {
            try {
              await this.assertPublicHost(tracker.hostname);
            } catch {
              continue;
            }
          }
        }
        kept.append(key, candidate);
        if (key === 'tr') trackerCount += 1;
      }
      // Only fall back to admin-configured trackers when the magnet has no
      // usable tracker of its own. Tracker URLs are validated with the same
      // public-host check as the magnet's original trackers.
      if (kept.getAll('tr').length === 0) {
        const configured = this.settings.get('download.extraTrackers')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== '')
          .slice(0, 10);
        for (const candidate of configured) {
          let tracker: URL;
          try {
            tracker = new URL(candidate);
          } catch {
            continue;
          }
          if (!['http:', 'https:', 'udp:'].includes(tracker.protocol)) continue;
          if (tracker.username !== '' || tracker.password !== '') continue;
          try {
            await this.assertPublicHost(tracker.hostname);
          } catch {
            continue;
          }
          kept.append('tr', tracker.toString());
        }
      }
      sanitized.search = kept.toString();
      const name = (params.get('dn') ?? '').trim();
      return {
        url: sanitized.toString(),
        kind: 'bt',
        suggestedName: name || `magnet-${(params.getAll('xt')[0] ?? '').slice(-8)}`,
      };
    }

    let url: URL;
    try { url = new URL(value); } catch { throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '下载地址不合法', 400); }
    if (!['http:', 'https:', 'ftp:'].includes(url.protocol)) {
      throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '仅支持 HTTP / HTTPS / FTP / 磁力链接', 400);
    }
    await this.assertPublicHost(url.hostname);
    const isTorrent = url.pathname.toLowerCase().endsWith('.torrent');
    if (isTorrent && !this.settings.get('allow_user_bt')) {
      throw new FileServiceError(FILE_ERROR.FEATURE_DISABLED, '管理员已关闭 BT / DHT 下载', 403);
    }
    let suggestedName = decodeURIComponent(path.posix.basename(url.pathname)) || 'download';
    if (isTorrent) suggestedName = suggestedName.replace(/\.torrent$/i, '');
    return { url: url.toString(), kind: isTorrent ? 'bt' : (url.protocol === 'ftp:' ? 'ftp' : 'http'), suggestedName };
  }

  private async assertPublicHost(hostname: string): Promise<void> {
    const host = hostname.replace(/^\[|\]$/g, '');
    let addresses: string[];
    if (isIP(host) !== 0) {
      addresses = [host];
    } else {
      try {
        const rows = await Promise.race([
          lookup(host, { all: true, verbatim: true }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dns_timeout')), 5_000)),
        ]);
        addresses = rows.map((row) => row.address);
      } catch {
        throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '下载地址无法解析', 400);
      }
    }
    if (addresses.length === 0) throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '下载地址无法解析', 400);
    if (addresses.some((address) => isPrivateIp(address))) {
      throw new FileServiceError(FILE_ERROR.INVALID_OPERATION, '禁止下载内网或本机地址', 403);
    }
  }

  private async runController(controller: Controller): Promise<void> {
    if (controller.running || controller.cancelled) return;
    controller.running = true;
    try {
      const engine = await this.ensureEngine(controller.engineKind);
      if (controller.startedAt === 0) controller.startedAt = Date.now();
      let rpcFailures = 0;
      while (!controller.cancelled) {
        if (controller.paused) { await sleep(500); continue; }
        if (controller.gid === null) {
          controller.gid = await this.addDownload(engine, controller);
          this.tasks.update(controller.taskId, { status: 'running', queuePosition: null });
        }
        let status: AriaStatus;
        try {
          status = await this.rpc(engine, 'aria2.tellStatus', [
            controller.gid,
            ['status', 'completedLength', 'totalLength', 'downloadSpeed', 'uploadLength', 'files', 'followedBy', 'following', 'errorCode', 'errorMessage'],
          ]) as AriaStatus;
          rpcFailures = 0;
        } catch (error) {
          if (controller.cancelled) return;
          rpcFailures += 1;
          if (rpcFailures >= 5) throw error;
          await sleep(1_000);
          continue;
        }
        if (controller.cancelled) return;
        // A magnet first completes a metadata GID, then aria2 follows it with
        // a new GID for the actual payload. Follow that GID instead of treating
        // the metadata completion as the whole task.
        const followedBy = status.followedBy?.[0];
        if (followedBy && followedBy !== controller.gid) {
          controller.gid = followedBy;
          controller.btMetadataSince = 0;
          continue;
        }
        if (status.status === 'complete') {
          if (controller.payload.kind === 'bt') {
            const usable = (status.files ?? []).some((file) => {
              const filePath = String(file.path ?? '');
              return filePath !== ''
                && !filePath.startsWith('[METADATA]')
                && Number(file.length ?? 0) > 0;
            });
            if (!usable) {
              if (controller.btMetadataSince === 0) controller.btMetadataSince = Date.now();
              const waitedMs = Date.now() - controller.btMetadataSince;
              const metadataTimeoutMs = this.settings.getLowLevel().downloadBtMetadataTimeoutSeconds * 1_000;
              // Metadata can be reported complete before aria2 transitions to
              // the actual torrent download. Wait the configured long grace
              // period instead of failing on a single poll.
              if (waitedMs < metadataTimeoutMs) {
                await sleep(1_000);
                continue;
              }
              const minutes = Math.ceil(metadataTimeoutMs / 60_000);
              await this.fail(controller, `仅获取到种子信息，${minutes} 分钟内未下载到实际文件`);
              return;
            }
          }
          await this.finish(controller);
          return;
        }
        controller.btMetadataSince = 0;
        if (status.status === 'error' || status.status === 'removed') {
          const message = status.errorMessage || (status.status === 'removed' ? '下载已取消' : `aria2 错误 ${status.errorCode ?? ''}`.trim());
          await this.fail(controller, message);
          return;
        }
        if (controller.startedAt > 0 && Date.now() - controller.startedAt > this.settings.getLowLevel().downloadTimeoutSeconds * 1_000) {
          await this.fail(controller, '下载超时');
          return;
        }
        const completed = Number(status.completedLength ?? 0);
        const uploaded = Number((status as AriaStatus & { uploadLength?: string }).uploadLength ?? 0);
        if (completed > controller.lastCompletedBytes) {
          recordDownloadBytes(completed - controller.lastCompletedBytes);
          controller.lastCompletedBytes = completed;
        }
        if (uploaded > controller.lastUploadedBytes) {
          recordUploadBytes(uploaded - controller.lastUploadedBytes);
          controller.lastUploadedBytes = uploaded;
        }
        const quota = this.quotas.get(controller.user.id);
        if (quota !== null && quota.quotaBytes !== null && completed + quota.usedBytes > quota.quotaBytes) {
          await this.fail(controller, '配额不足', true);
          return;
        }
        const total = Number(status.totalLength ?? 0);
        const speed = Number(status.downloadSpeed ?? 0);
        const progress = total > 0 ? Math.min(1, completed / total) : 0;
        this.tasks.update(controller.taskId, {
          status: 'running',
          progress,
          speed,
          completedBytes: completed,
          totalBytes: total,
        });
        await sleep(1_000);
      }
    } catch (error) {
      if (!controller.cancelled) {
        const message = error instanceof Error ? error.message : String(error);
        await this.fail(controller, message);
      }
    } finally {
      controller.running = false;
      controller.ticket.release();
    }
  }

  private async addDownload(engine: Engine, controller: Controller): Promise<string> {
    const low = this.settings.getLowLevel();
    const base = {
      dir: controller.tempRoot,
      'max-connection-per-server': String(low.downloadMaxConnectionsPerServer),
      'split': String(low.downloadMaxConnectionsPerServer),
      'min-split-size': '1M',
      'auto-file-renaming': 'false',
      'allow-overwrite': 'true',
      'follow-torrent': 'mem',
      ...(controller.migrated ? { 'check-integrity': 'true' } : {}),
    } as Record<string, string>;
    if (controller.payload.kind !== 'bt') {
      base.out = controller.payload.name;
    } else {
      base['bt-max-peers'] = String(low.downloadBtMaxPeers);
      base['bt-enable-lpd'] = String(this.settings.get('download.btLpd'));
      base['seed-time'] = '0';
    }
    const gid = await this.rpc(engine, 'aria2.addUri', [[controller.payload.url], base]);
    return String(gid);
  }

  private async finish(controller: Controller): Promise<void> {
    try {
      const result = await this.files.runExclusive(controller.user.id, async () => {
        return await this.files.commitDownloaded(
          controller.user,
          controller.payload.targetDir,
          controller.tempRoot,
          controller.payload.name,
          { ip: null, userAgent: 'cloudbox-downloader', requestId: `download-${controller.taskId}` },
        );
      });
      this.tasks.update(controller.taskId, {
        status: 'completed',
        progress: 1,
        result: { files: result.files.map((file) => file.path), bytes: result.totalBytes },
        residualPaths: [],
        error: null,
        speed: 0,
      });
      this.events?.emit('download.completed', {
        taskId: controller.taskId,
        userId: controller.user.id,
        files: result.files.map((file) => file.path),
        bytes: result.totalBytes,
      });
      this.audit.record({
        actorType: 'user',
        actorId: controller.user.id,
        action: 'file.download',
        result: 'success',
        targetType: 'file',
        targetPath: controller.payload.targetDir,
        ip: null,
        userAgent: 'cloudbox-downloader',
        requestId: null,
        detail: { bytes: result.totalBytes, files: result.files.length, url: controller.payload.url },
      });
      await rm(controller.tempRoot, { recursive: true, force: true }).catch(() => {});
      this.controllers.delete(controller.taskId);
    } catch (error) {
      await this.fail(controller, error instanceof Error ? error.message : String(error));
    }
  }

  private async fail(controller: Controller, message: string, quota = false): Promise<void> {
    if (controller.gid) {
      const engine = this.engines.get(controller.engineKind);
      if (engine) await this.rpc(engine, 'aria2.forceRemove', [controller.gid]).catch(() => {});
    }
    const cleaned = await this.cleanup(controller, !controller.migrated);
    this.tasks.update(controller.taskId, {
      status: 'failed',
      error: quota ? '配额不足' : message,
      speed: 0,
      ...(cleaned ? { residualPaths: [] } : {}),
      queuePosition: null,
    });
    this.controllers.delete(controller.taskId);
  }

  /** Short directory name keeps torrent-internal paths under Windows MAX_PATH. */
  private shortTaskId(taskId: string): string {
    return taskId.replace(/-/g, '').slice(0, 12);
  }

  /** Remove abandoned aria2 temp dirs left after task-list clearing or service crashes. */
  private async sweepOrphans(): Promise<void> {
    const activeStatuses = new Set(['pending', 'queued', 'running', 'paused', 'scanning']);
    const activeIds = this.tasks.listAll(500)
      .filter((task) => activeStatuses.has(task.status))
      .map((task) => task.id);
    const knownShort = new Set(activeIds.map((taskId) => this.shortTaskId(taskId)));

    // Current temp layout.
    const tempRoot = path.join(this.tempDir, 'downloads');
    const entries = await readdir(tempRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || knownShort.has(entry.name)) continue;
      try {
        await rm(path.join(tempRoot, entry.name), { recursive: true, force: true });
      } catch {
        // retry on the next startup / cache cleanup
      }
    }

    // Legacy layout left by older builds. It cannot be resumed by the new
    // controller/engine, so remove it instead of leaking hidden partial data.
    const users = await readdir(this.storageRoot, { withFileTypes: true }).catch(() => []);
    for (const userDir of users) {
      if (!userDir.isDirectory()) continue;
      const legacyRoot = path.join(this.storageRoot, userDir.name, '.cloudbox-downloads');
      const legacyEntries = await readdir(legacyRoot, { withFileTypes: true }).catch(() => []);
      for (const entry of legacyEntries) {
        if (!entry.isDirectory()) continue;
        try {
          await rm(path.join(legacyRoot, entry.name), { recursive: true, force: true });
        } catch {
          // retry on the next startup / cache cleanup
        }
      }
    }
  }

  private async cleanup(controller: Controller, removeTemp: boolean): Promise<boolean> {
    if (!removeTemp) return false;
    try {
      await rm(controller.tempRoot, { recursive: true, force: true });
    } catch {
      return false;
    }
    this.tasks.update(controller.taskId, { residualPaths: [] });
    return true;
  }

  async shutdown(): Promise<void> {
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    for (const controller of this.controllers.values()) {
      controller.cancelled = true;
      const engine = this.engines.get(controller.engineKind);
      if (controller.gid && engine) await this.rpc(engine, 'aria2.forceRemove', [controller.gid]).catch(() => {});
    }
    this.controllers.clear();
    for (const engine of this.engines.values()) { engine.child.kill(); engine.proxy.close(); }
    this.engines.clear();
  }

  private upstreamProxy(): { host: string; port: number; auth: string | null } | null {
    const raw = this.settings.get('download.proxyUrl').trim();
    if (raw === '') return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:') return null;
      return {
        host: parsed.hostname,
        port: Number(parsed.port || 80),
        auth: parsed.username
          ? `Basic ${Buffer.from(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`).toString('base64')}`
          : null,
      };
    } catch {
      return null;
    }
  }

  private async startProxy(): Promise<{ server: HttpServer; port: number }> {
    const getUpstreamProxy = (): ReturnType<DownloaderService['upstreamProxy']> => this.upstreamProxy();
    const server = createHttpServer((req, res) => {
      void (async () => {
        try {
          const upstreamProxy = getUpstreamProxy();
          const raw = req.url ?? '';
          const target = new URL(raw);
          await this.assertPublicHost(target.hostname);
          const headers = { ...req.headers, host: target.host } as Record<string, string | string[] | undefined>;
          if (upstreamProxy?.auth) headers['proxy-authorization'] = upstreamProxy.auth;
          const upstream = upstreamProxy
            ? httpRequest({
                hostname: upstreamProxy.host,
                port: upstreamProxy.port,
                path: target.toString(),
                method: req.method,
                headers,
              }, handleResponse)
            : httpRequest({
                hostname: target.hostname,
                port: target.port || 80,
                path: `${target.pathname}${target.search}`,
                method: req.method,
                headers,
              }, handleResponse);
          function handleResponse(response: import('node:http').IncomingMessage): void {
            if ((response.statusCode ?? 0) >= 300 && (response.statusCode ?? 0) < 400) {
              res.writeHead(403, { 'content-type': 'text/plain' });
              res.end('redirect blocked');
              response.destroy();
              return;
            }
            res.writeHead(response.statusCode ?? 502, response.headers);
            response.pipe(res);
          }
          upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
          req.pipe(upstream);
        } catch {
          res.writeHead(403, { 'content-type': 'text/plain' });
          res.end('blocked');
        }
      })();
    });
    server.on('connect', (req: any, clientSocket: Socket, head: Buffer) => {
      void (async () => {
        try {
          const upstreamProxy = getUpstreamProxy();
          const [host, portRaw] = String(req.url ?? '').split(':');
          await this.assertPublicHost(host ?? '');
          const port = Number(portRaw || 443);
          if (upstreamProxy === null) {
            const upstream = netConnect(port, host, () => {
              clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
              if (head.length > 0) upstream.write(head);
              upstream.pipe(clientSocket);
              clientSocket.pipe(upstream);
            });
            upstream.on('error', () => clientSocket.destroy());
            clientSocket.on('error', () => upstream.destroy());
            return;
          }
          const upstream = netConnect(upstreamProxy.port, upstreamProxy.host, () => {
            const auth = upstreamProxy.auth ? `Proxy-Authorization: ${upstreamProxy.auth}\r\n` : '';
            upstream.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Connection: Keep-Alive\r\n${auth}\r\n`);
            let responseBuffer = Buffer.alloc(0);
            const onResponse = (chunk: Buffer): void => {
              responseBuffer = Buffer.concat([responseBuffer, chunk]);
              const end = responseBuffer.indexOf('\r\n\r\n');
              if (end < 0) return;
              upstream.off('data', onResponse);
              const statusLine = responseBuffer.subarray(0, end).toString('latin1').split('\r\n')[0] ?? '';
              if (!/^HTTP\/\d\.\d 200\b/i.test(statusLine)) {
                clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                upstream.destroy();
                return;
              }
              clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
              const extra = responseBuffer.subarray(end + 4);
              if (head.length > 0) upstream.write(head);
              if (extra.length > 0) clientSocket.write(extra);
              upstream.pipe(clientSocket);
              clientSocket.pipe(upstream);
            };
            upstream.on('data', onResponse);
          });
          upstream.on('error', () => clientSocket.destroy());
          clientSocket.on('error', () => upstream.destroy());
        } catch {
          clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        }
      })();
    });
    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        resolve(typeof address === 'object' && address !== null ? address.port : 0);
      });
    });
    return { server, port };
  }

  private killStaleEngines(): Promise<void> {
    return cleanupStaleAriaProcesses();
  }

  private startAntiLeechTimer(): void {
    if (this.antiLeechTimer) return;
    this.antiLeechTimer = setInterval(() => { void this.scanAntiLeech().catch(() => {}); }, 10_000);
    this.antiLeechTimer.unref?.();
  }

  private async scanAntiLeech(): Promise<void> {
    if (this.antiLeechScanInFlight) return this.antiLeechScanInFlight;
    const run = this.scanAntiLeechOnce().finally(() => { this.antiLeechScanInFlight = null; });
    this.antiLeechScanInFlight = run;
    return run;
  }

  private async scanAntiLeechOnce(): Promise<void> {
    if (!this.settings.get('download.antiLeech')) return;
    const low = this.settings.getLowLevel();
    for (const controller of this.controllers.values()) {
      if (controller.cancelled || controller.paused || controller.payload.kind !== 'bt') continue;
      if (!controller.gid || controller.engineKind !== 'next') continue;
      const engine = this.engines.get('next');
      if (!engine) continue;
      try {
        const rows = await this.rpc(
          engine,
          'aria2.getPeers',
          [controller.gid],
          Math.min(low.downloadPeersTimeoutSeconds, 15) * 1_000,
        ) as Array<Record<string, unknown>>;
        const inspected = this.antiLeech.inspect(controller.taskId, rows, { low, enabled: this.settings.get('download.antiLeech') });
        if (inspected.bans.length > 0) {
          await this.banPeers(controller.taskId, controller, engine, inspected.bans);
        }
      } catch {
        // Peer inspection must never affect task lifecycle.
      }
    }
  }
  private startReconcileTimer(): void {
    if (this.reconcileTimer) return;
    this.reconcileTimer = setInterval(() => { void this.reconcile().catch(() => {}); }, 30_000);
    this.reconcileTimer.unref?.();
  }

  /** Remove aria2 tasks that no longer belong to a live TaskService controller. */
  private async reconcile(): Promise<void> {
    for (const [kind, engine] of this.engines) {
      const controllers = [...this.controllers.values()].filter(
        (controller) => controller.engineKind === kind && !controller.cancelled,
      );
      if (controllers.some((controller) => controller.gid === null)) continue;
      const owned = new Set(
        controllers.filter((controller) => controller.gid !== null).map((controller) => controller.gid as string),
      );
      const ownedHashes = new Set(
        controllers
          .map((controller) => bittorrentInfoHash(controller.payload.url))
          .filter((hash): hash is string => hash !== null),
      );
      try {
        const active = await this.rpc(engine, 'aria2.tellActive', []) as Array<{ gid?: string; infoHash?: string }>;
        const waiting = await this.rpc(engine, 'aria2.tellWaiting', [0, 100]) as Array<{ gid?: string; infoHash?: string }>;
        for (const row of [...active, ...waiting]) {
          const gid = row.gid;
          if (!gid || owned.has(gid)) continue;
          if (row.infoHash && ownedHashes.has(row.infoHash.toLowerCase())) continue;
          await this.rpc(engine, 'aria2.forceRemove', [gid]).catch(() => {});
        }
      } catch { /* engine may be shutting down */ }
    }
    for (const task of this.tasks.listAll(500)) {
      if (task.type !== 'download' || task.status !== 'running') continue;
      if (!this.controllers.has(task.id)) {
        this.tasks.update(task.id, { status: 'failed', error: '下载进程已丢失', speed: 0 });
      }
    }
  }
  private async ensureEngine(kind: EngineKind): Promise<Engine> {
    const existing = this.engines.get(kind);
    if (existing) return existing;
    const starting = this.engineStarting.get(kind);
    if (starting) return starting;
    const promise = (async () => {
      const binary = kind === 'next' ? this.aria2NextBinary : this.aria2Binary;
      if (!existsSync(binary)) {
        throw new Error(`未找到 ${kind === 'next' ? 'aria2-next.exe' : 'aria2c.exe'}，请放入 ${binary}`);
      }
      const low = this.settings.getLowLevel();
      const port = await findFreePort();
      const proxy = await this.startProxy();
      const secret = randomBytes(24).toString('hex');
      const stateDir = path.join(this.tempDir, 'aria2-next-state');
      if (kind === 'next') await mkdir(stateDir, { recursive: true });
      const common = [
        '--enable-rpc',
        '--rpc-listen-all=false',
        `--http-proxy=http://127.0.0.1:${proxy.port}`,
        `--https-proxy=http://127.0.0.1:${proxy.port}`,
        `--rpc-listen-port=${port}`,
        `--rpc-secret=${secret}`,
        '--rpc-allow-origin-all=false',
        `--max-overall-download-limit=${low.downloadMaxOverallDownloadLimit}`,
        `--max-overall-upload-limit=${low.downloadMaxOverallUploadLimit}`,
        `--max-concurrent-downloads=${low.downloadConcurrent}`,
        `--max-connection-per-server=${low.downloadMaxConnectionsPerServer}`,
        `--bt-max-peers=${low.downloadBtMaxPeers}`,
        `--file-allocation=${this.settings.get('download.fileAllocation')}`,
        `--bt-enable-lpd=${this.settings.get('download.btLpd')}`,
        '--seed-time=0',
        '--summary-interval=0',
        '--console-log-level=warn',
        '--auto-file-renaming=false',
        '--allow-overwrite=true',
      ];
      const args = kind === 'next'
        ? [
            ...common,
            ...(this.settings.get('download.antiLeech')
              ? [
                  `--max-upload-limit=${low.downloadMaxUploadLimit}`,
                  `--seed-ratio=${low.downloadSeedRatio}`,
                  '--bt-encryption=required',
                ]
              : []),
            `--state-dir=${stateDir}`,
            ...(this.settings.get('download.antiLeech') && this.peerBlocklistPath()
              ? [`--bt-peer-blocklist=${this.peerBlocklistPath()}`]
              : []),
          ]
        : [
            ...common,
          ];
      const child = spawn(binary, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-3000);
      });
      const engine: Engine = { kind, child, port, secret, proxy: proxy.server, proxyPort: proxy.port };
      this.engines.set(kind, engine);
      child.once('exit', () => {
        if (this.engines.get(kind) === engine) this.engines.delete(kind);
        proxy.server.close();
      });
      const started = Date.now();
      while (Date.now() - started < 10_000) {
        try {
          await this.rpc(engine, 'aria2.getVersion', []);
          this.startReconcileTimer();
          return engine;
        } catch {
          await sleep(200);
        }
      }
      child.kill();
      proxy.server.close();
      this.engines.delete(kind);
      throw new Error(`${kind === 'next' ? 'aria2-next' : 'aria2c'} RPC 启动超时 ${stderr}`);
    })().finally(() => { this.engineStarting.delete(kind); });
    this.engineStarting.set(kind, promise);
    return promise;
  }

  private peerBlocklistPath(): string | null {
    const file = this.antiLeech.blocklistPath;
    return existsSync(file) ? file : null;
  }

  private async rpc(engine: Engine, method: string, params: unknown[], timeoutMs?: number): Promise<unknown> {
    const key = `${engine.kind}:${method}:${JSON.stringify(params)}`;
    const coalesce = READ_ONLY_RPC.has(method);
    if (coalesce) {
      const existing = this.rpcInFlight.get(key);
      if (existing) return existing;
    }
    const request = (async () => {
      const response = await fetch(`http://127.0.0.1:${engine.port}/jsonrpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: randomBytes(4).toString('hex'),
          method,
          params: [`token:${engine.secret}`, ...params],
        }),
        signal: AbortSignal.timeout(
          timeoutMs ?? this.settings.getLowLevel().downloadRpcTimeoutSeconds * 1_000,
        ),
      });
      const body = await response.json() as { result?: unknown; error?: { message?: string } };
      if (!response.ok || body.error) throw new Error(body.error?.message ?? `aria2 RPC 失败：${response.status}`);
      return body.result;
    })();
    if (!coalesce) return request;
    this.rpcInFlight.set(key, request);
    try {
      return await request;
    } finally {
      this.rpcInFlight.delete(key);
    }
  }}

/** Read helpers are exported for the plugin bridge without exposing aria2 details. */
export async function measureDirectory(root: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const rows = await readdir(root, { withFileTypes: true });
  for (const row of rows) {
    const target = path.join(root, row.name);
    if (row.isFile()) {
      files += 1;
      bytes += (await stat(target)).size;
    } else if (row.isDirectory()) {
      const child = await measureDirectory(target);
      files += child.files;
      bytes += child.bytes;
    }
  }
  return { files, bytes };
}
