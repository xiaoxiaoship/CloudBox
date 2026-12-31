import path from 'node:path';
import os from 'node:os';
import type { Db } from './db/connection.ts';
import { AuditRepository } from './db/repositories/auditRepo.ts';
import { AnnouncementRepository } from './db/repositories/announcementRepo.ts';
import { AiRepository } from './db/repositories/aiRepo.ts';
import { HostingRepository } from './db/repositories/hostingRepo.ts';
import { PluginRepository } from './db/repositories/pluginRepo.ts';
import { QuotaRepository } from './db/repositories/quotaRepo.ts';
import { ScanRepository } from './db/repositories/scanRepo.ts';
import { SessionRepository } from './db/repositories/sessionRepo.ts';
import { ShareRepository } from './db/repositories/shareRepo.ts';
import { SettingsRepository } from './db/repositories/settingsRepo.ts';
import { UserRepository } from './db/repositories/userRepo.ts';
import { UserIpRepository } from './db/repositories/userIpRepo.ts';
import { AuthService } from './services/authService.ts';
import { AuditService } from './services/auditService.ts';
import { AiService, type AiChatClient } from './services/aiService.ts';
import { ExtractionService } from './services/extractionService.ts';
import { CompressionService } from './services/compressionService.ts';
import { DownloaderService } from './services/downloaderService.ts';
import { DdnsConfigService } from './services/ddnsConfigService.ts';
import { DdnsService } from './services/ddnsService.ts';
import { AnnouncementService } from './services/announcementService.ts';
import { EventBus } from './services/eventBus.ts';
import { FileService } from './services/fileService.ts';
import { GuestLinkService } from './services/guestLinkService.ts';
import { HostingService } from './services/hostingService.ts';
import { MailService, type MailTransport } from './services/mailService.ts';
import { PluginService } from './services/pluginService.ts';
import { RegistrationService } from './services/registrationService.ts';
import {
  ScanService,
  type LocalScanner,
  type VirusTotalClient,
} from './services/scanService.ts';
import { ShareService } from './services/shareService.ts';
import { SettingsService, type SettingKey } from './services/settingsService.ts';
import { SecurityPolicyService } from './services/securityPolicyService.ts';
import { TaskService } from './services/taskService.ts';
import { TrafficService } from './services/trafficService.ts';
import { TrafficRepository } from './db/repositories/trafficRepo.ts';
import type { RequestContext } from './services/fileService.ts';
import { toPublicUser, toSessionUser } from './types/models.ts';
import { UpdateService } from './services/updateService.ts';
import { WebdavService } from './services/webdavService.ts';
import { AdminPersonalizationService } from './services/admin/adminPersonalizationService.ts';
import { SecretBox } from './security/secretBox.ts';
import { getTrafficSnapshot } from './services/trafficLive.ts';
import type { AdminPersonalizationKind, AdminPersonalizationUpdate } from '../shared/ipcTypes.ts';

const PLUGIN_APPEARANCE_UPDATE_KEYS = new Set([
  'enabled',
  'accentColor',
  'accentColorDark',
  'accentColorLight',
  'accentColorAuto',
  'opacity',
  'opacitySecondary',
  'uiColorDark',
  'uiColorLight',
  'uiColorAuto',
  'gradients',
  'maskEnabled',
  'maskOpacity',
  'maskBlur',
]);

export interface CoreServices {
  db: Db;
  dataDir: string;
  users: UserRepository;
  quotas: QuotaRepository;
  sessions: SessionRepository;
  loginIps: UserIpRepository;
  scans: ScanRepository;
  settings: SettingsService;
  securityPolicy: SecurityPolicyService;
  audit: AuditService;
  auth: AuthService;
  files: FileService;
  shares: ShareService;
  guestLinks: GuestLinkService;
  webdav: WebdavService;
  registration: RegistrationService;
  tasks: TaskService;
  traffic: TrafficService;
  scan: ScanService;
  extraction: ExtractionService;
  compression: CompressionService;
  downloader: DownloaderService;
  ddnsConfig: DdnsConfigService;
  ddns: DdnsService;
  announcements: AnnouncementService;
  events: EventBus;
  plugins: PluginService;
  ai: AiService;
  hosting: HostingService;
  mail: MailService;
  update: UpdateService;
}

export interface CreateCoreServicesOptions {
  db: Db;
  storageRoot: string;
  tempDir: string;
  dataDir?: string;
  now?: () => number;
  virusTotalClient?: VirusTotalClient;
  localScanner?: LocalScanner;
  sevenZipBinary?: string;
  aria2Binary?: string;
  aria2NextBinary?: string;
  ddnsBinaryPath?: string | null;
  pluginRoot?: string;
  pluginChildScript?: string;
  pluginExecPath?: string;
  /** Extra variables passed only to plugin child processes (never inherit the host env). */
  pluginEnv?: NodeJS.ProcessEnv;
  secretPath?: string;
  secretLegacyPath?: string;
  aiClient?: AiChatClient;
  mailTransport?: MailTransport;
  /** Enable the Windows typeperf disk sampler (production services only). */
  diskMetrics?: boolean;
}

/**
 * 组装领域服务（不依赖 HTTP / Electron）。
 * 服务端、测试、以及后续 Electron 主进程共用同一套装配逻辑。
 */
export function createCoreServices(options: CreateCoreServicesOptions): CoreServices {
  const { db, storageRoot, tempDir, now } = options;
  const dataDir = options.dataDir ?? path.dirname(storageRoot);

  const users = new UserRepository(db);
  const quotas = new QuotaRepository(db);
  const sessions = new SessionRepository(db);
  const loginIps = new UserIpRepository(db);
  const scans = new ScanRepository(db);
  const audit = new AuditService(new AuditRepository(db), now);
  const settings = new SettingsService(new SettingsRepository(db), now, audit);
  const events = new EventBus();
  const securityPolicy = new SecurityPolicyService(db, settings, now);
  securityPolicy.onBan = (ban) => events.emit('security.banned', { ...ban });
  const tasks = new TaskService({
    now,
    storeFile: path.join(storageRoot, '.tasks.json'),
    ttlMs: () => settings.getLowLevel().taskRetentionHours * 60 * 60 * 1_000,
  });
  const traffic = new TrafficService({
    repo: new TrafficRepository(db),
    now,
    diskMetrics: options.diskMetrics === true,
    events,
    getLowLevel: () => settings.getLowLevel(),
  });
  const pluginRoot = options.pluginRoot ?? path.join(storageRoot, '.plugins');
  const plugins = new PluginService({
    plugins: new PluginRepository(db),
    events,
    pluginRoot,
    childScript: options.pluginChildScript,
    execPath: options.pluginExecPath,
    startTimeoutMs: settings.getLowLevel().pluginStartTimeoutMs,
    requestTimeoutMs: settings.getLowLevel().pluginRequestTimeoutMs,
    settings,
    childEnv: options.pluginEnv,
  });
  const auth = new AuthService({ users, sessions, settings, audit, loginIps, securityPolicy, now });
  const files = new FileService({
    db,
    storageRoot,
    tempDir,
    quotas,
    scans,
    settings,
    audit,
    events,
    now,
  });
  const shares = new ShareService({
    shares: new ShareRepository(db),
    users,
    files,
    audit,
    now,
  });
  const guestLinks = new GuestLinkService({ users, settings, storageRoot, now });
  const webdav = new WebdavService({ users, settings, storageRoot, now });
  const registration = new RegistrationService({
    db,
    users,
    quotas,
    settings,
    audit,
    events,
    storageRoot,
    now,
  });
  const scan = new ScanService({
    files,
    scans,
    settings,
    tasks,
    audit,
    virusTotal: options.virusTotalClient,
    localScanner: options.localScanner,
    now,
  });
  const extraction = new ExtractionService({
    files,
    storageRoot,
    quotas,
    tasks,
    audit,
    settings,
    sevenZipBinary: options.sevenZipBinary,
    now,
  });
  const compression = new CompressionService({
    storageRoot,
    settings,
    tasks,
    quotas,
    audit,
  });
  const downloader = new DownloaderService({
    files,
    users,
    settings,
    tasks,
    quotas,
    audit,
    events,
    storageRoot,
    tempDir,
    dataDir,
    aria2Binary: options.aria2Binary,
    aria2NextBinary: options.aria2NextBinary,
    traffic,
  });
  const announcements = new AnnouncementService({ repo: new AnnouncementRepository(db), users, now });
  const secrets = new SecretBox(
    options.secretPath ?? path.join(storageRoot, '.ai-secret'),
    options.secretLegacyPath,
  );
  const ai = new AiService({
    files,
    users,
    ai: new AiRepository(db),
    settings,
    audit,
    secrets,
    client: options.aiClient,
    now,
  });
  ai.setPluginBridge({
    tools: () => plugins.getAiTools().map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })),
    prompts: () => plugins.getPromptInjections(),
    call: (name, args) => plugins.callAiTool(name, args),
  });

  const hosting = new HostingService({
    repo: new HostingRepository(db),
    users,
    files,
    settings,
    storageRoot,
    now,
  });
  const update = new UpdateService({ settings, now });
  const ddnsConfig = new DdnsConfigService({ settings, secrets });
  const ddns = new DdnsService({ dataDir, configService: ddnsConfig, binaryPath: options.ddnsBinaryPath });
  const mail = new MailService({
    settings,
    secrets,
    events,
    transport: options.mailTransport,
    now,
  });

  const pluginCtx = (): RequestContext => ({ ip: null, userAgent: 'cloudbox-plugin', requestId: `plugin-${Date.now()}` });
  const appearance = new AdminPersonalizationService({ dataDir, settings, audit, events });

  plugins.setHost({
    getSystemStats: () => ({
      cpu: os.loadavg(),
      memory: { total: os.totalmem(), free: os.freemem(), used: os.totalmem() - os.freemem() },
      processMemory: process.memoryUsage(),
      onlineUsers: sessions.countOnline(now?.() ?? Date.now()),
      uptimeSeconds: Math.round(process.uptime()),
      platform: process.platform,
    }),
    getSystemOverview: (date) => {
      const trafficHistory = traffic.getTrafficRateHistory();
      const resourceHistory = traffic.getResourceHistory();
      const latestTraffic = trafficHistory.at(-1);
      const snapshot = getTrafficSnapshot();
      return {
        generatedAt: now?.() ?? Date.now(),
        traffic: {
          current: {
            uploadedBytesPerSecond: latestTraffic?.uploadedBytesPerSecond ?? 0,
            downloadedBytesPerSecond: latestTraffic?.downloadedBytesPerSecond ?? 0,
          },
          sinceStart: {
            uploadedBytes: snapshot.uploadedBytes,
            downloadedBytes: snapshot.downloadedBytes,
          },
          history: trafficHistory,
        },
        daily: traffic.getDaily(date),
        resources: {
          current: resourceHistory.at(-1) ?? null,
          history: resourceHistory,
        },
      };
    },
    getAppearance: () => appearance.getPublic(),
    updateAppearance: (pluginName, input) => {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('外观更新参数必须是对象');
      }
      for (const key of Object.keys(input as Record<string, unknown>)) {
        if (!PLUGIN_APPEARANCE_UPDATE_KEYS.has(key)) {
          throw new Error(`不允许通过 appearance.update 修改字段：${key}`);
        }
      }
      const updateInput = { ...(input as AdminPersonalizationUpdate) };
      if (updateInput.opacity === undefined) updateInput.opacity = appearance.get().opacity;
      appearance.update(updateInput, null, pluginName);
      return appearance.getPublic();
    },
    applyAppearancePreset: (pluginName) => {
      appearance.applyPreset(null, pluginName);
      return appearance.getPublic();
    },
    resetAppearance: (pluginName) => {
      appearance.reset(null, pluginName);
      return appearance.getPublic();
    },
    importAppearanceAsset: (pluginName, kind, fileName, bytes) => {
      appearance.importAsset(kind as AdminPersonalizationKind, fileName, bytes, null, pluginName);
      return appearance.getPublic();
    },
    removeAppearanceAsset: (pluginName, kind) => {
      appearance.removeAsset(kind as AdminPersonalizationKind, null, pluginName);
      return appearance.getPublic();
    },
    getBannedList: () => securityPolicy.listActive().map((ban) => ({ ...ban })),
    getSetting: (key) => settings.get(key as SettingKey),
    setSetting: (key, value) => {
      settings.set(key as SettingKey, value as never, null);
      audit.record({
        actorType: 'system',
        actorId: null,
        action: 'settings.plugin.update',
        result: 'success',
        targetType: 'settings',
        detail: { source: 'plugin', key, value },
      });
      return true;
    },
    getUser: (userId) => {
      const user = users.findById(userId);
      return user === null ? null : toPublicUser(user);
    },
    updateQuota: (userId, quotaBytes) => {
      if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('userId 非法');
      const value = quotaBytes === null ? null : Number(quotaBytes);
      if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new Error('配额非法');
      if (!quotas.setQuota(userId, value, now?.() ?? Date.now())) throw new Error('用户配额不存在');
      return { userId, quotaBytes: value };
    },
    getMeta: (userId, key) => {
      const row = db.prepare('SELECT meta_value FROM plugin_user_meta WHERE user_id = ? AND meta_key = ?').get(userId, key) as { meta_value: string } | undefined;
      return row ? JSON.parse(row.meta_value) : null;
    },
    setMeta: (userId, key, value) => {
      if (!Number.isSafeInteger(userId) || userId <= 0 || !/^[a-zA-Z0-9._-]{1,100}$/.test(key)) throw new Error('用户元数据键非法');
      const text = JSON.stringify(value);
      if (text.length > 64 * 1024) throw new Error('用户元数据超过 64KB');
      db.prepare('INSERT INTO plugin_user_meta (user_id, meta_key, meta_value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, meta_key) DO UPDATE SET meta_value = excluded.meta_value, updated_at = excluded.updated_at').run(userId, key, text, now?.() ?? Date.now());
      return true;
    },
    fileRead: async (userId, filePath) => {
      const user = users.findById(userId); if (user === null) throw new Error('用户不存在');
      return files.readText(toSessionUser(user), filePath, pluginCtx());
    },
    fileWrite: async (userId, filePath, content) => {
      const user = users.findById(userId); if (user === null) throw new Error('用户不存在');
      if (typeof content !== 'string' || content.length > 2 * 1024 * 1024) throw new Error('写入内容过大');
      return files.writeText(toSessionUser(user), filePath, content, true, pluginCtx());
    },
    fileList: async (userId, dir) => {
      const user = users.findById(userId); if (user === null) throw new Error('用户不存在');
      return files.list(toSessionUser(user), dir, pluginCtx());
    },
    fileGetUrl: async (userId, filePath) => {
      const user = users.findById(userId); if (user === null) throw new Error('用户不存在');
      const created = await shares.create(toSessionUser(user), filePath, 3_600, pluginCtx());
      return { token: created.token, url: `/api/public/s/${created.token}`, expiresAt: created.expiresAt };
    },
    filePreparePreview: async (userId, filePath) => {
      const user = users.findById(userId); if (user === null) throw new Error('用户不存在');
      if (!settings.get('allow_user_preview_video')) throw new Error('管理员已关闭视频在线预览');
      const target = await files.inspectFile(toSessionUser(user), filePath, pluginCtx(), 'file.preview');
      return { absolutePath: target.absolutePath, name: target.name, size: target.size };
    },
    fileInspect: async (userId, filePath) => {
      const user = users.findById(userId);
      if (user === null) throw new Error('用户不存在');
      const target = await files.inspectFile(toSessionUser(user), filePath, pluginCtx(), 'file.chat-attachment');
      return {
        path: target.relativePath,
        name: target.name,
        size: target.size,
        modifiedAt: target.modifiedAt,
      };
    },
    fileCopyShared: async (sourceUserId, sourcePath, targetUserId, targetDir, targetName, maxBytes) => {
      const source = users.findById(sourceUserId);
      if (source === null) throw new Error('源用户不存在');
      const target = users.findById(targetUserId);
      if (target === null || target.status !== 'active') throw new Error('目标用户不存在或已停用');
      return files.copySharedFile(
        toSessionUser(source),
        sourcePath,
        toSessionUser(target),
        targetDir,
        targetName,
        maxBytes,
        pluginCtx(),
      );
    },
    trafficReport: (uploadedBytes, downloadedBytes, internalUploadedBytes, internalDownloadedBytes) =>
      traffic.reportPluginTraffic(uploadedBytes, downloadedBytes, internalUploadedBytes, internalDownloadedBytes),
    encryptSecret: (plaintext) => secrets.encrypt(plaintext),
    decryptSecret: (ciphertext) => {
      if (typeof ciphertext !== 'string' || !ciphertext.startsWith('enc:v1:')) {
        throw new Error('密文格式不合法');
      }
      const plaintext = secrets.decrypt(ciphertext);
      if (plaintext === '') throw new Error('密文无法解密');
      return plaintext;
    },
    recordPluginAudit: (pluginName, event) => {
      const input = event as {
        actorType?: 'admin' | 'user' | 'system' | 'anonymous';
        actorId?: number | null;
        action?: string;
        result?: 'success' | 'denied' | 'error';
        targetType?: string | null;
        targetId?: string | null;
        targetPath?: string | null;
        ip?: string | null;
        userAgent?: string | null;
        requestId?: string | null;
        detail?: unknown;
      };
      return audit.record({
        actorType: input.actorType ?? 'system',
        actorId: input.actorId ?? null,
        action: `plugin.${pluginName}.${input.action ?? 'event'}`,
        result: input.result ?? 'success',
        targetType: input.targetType ?? null,
        targetId: input.targetId ?? null,
        targetPath: input.targetPath ?? null,
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
        requestId: input.requestId ?? null,
        detail: input.detail,
      });
    },
    listPluginAudit: (pluginName, options) =>
      audit.list({
        limit: options.limit,
        offset: options.offset,
        actionPrefix: `plugin.${pluginName}.`,
      }),
    downloadList: (userId) => {
      const rows = userId === undefined
        ? tasks.listAll(100).filter((task) => task.type === 'download')
        : tasks.listForUser(userId, 20).filter((task) => task.type === 'download');
      return rows.map(({ residualPaths: _residualPaths, ...task }) => task);
    },
    downloadPeers: async (taskId) => {
      const task = tasks.get(taskId);
      if (!task || task.type !== 'download') throw new Error('下载任务不存在');
      return downloader.peers(task.userId, taskId);
    },
    downloadCreate: async (userId, url, targetPath) => {
      const user = users.findById(userId); if (user === null) throw new Error('用户不存在');
      return downloader.start(toSessionUser(user), { url, targetPath }, pluginCtx());
    },
    downloadPause: (taskId) => {
      const task = tasks.get(taskId);
      if (!task || task.type !== 'download') throw new Error('下载任务不存在');
      return tasks.pause(taskId, task.userId);
    },
    downloadCancel: (taskId) => {
      const task = tasks.get(taskId);
      if (!task || task.type !== 'download') throw new Error('下载任务不存在');
      return tasks.cancel(taskId, task.userId);
    },
  });

  return {
    db,
    dataDir,
    users,
    quotas,
    sessions,
    loginIps,
    scans,
    settings,
    securityPolicy,
    audit,
    auth,
    files,
    shares,
    guestLinks,
    webdav,
    registration,
    tasks,
    traffic,
    scan,
    extraction,
    compression,
    downloader,
    ddnsConfig,
    ddns,
    announcements,
    events,
    plugins,
    ai,
    hosting,
    mail,
    update,
  };
}
