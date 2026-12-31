/** 主进程 <-> 预加载 <-> 管理员渲染层共享的 IPC 契约（仅类型 + 通道常量） */

import type { LowLevelSecurity } from './lowLevelSecurity.ts';

export type UserRole = 'admin' | 'user';
export type UserStatus = 'active' | 'disabled';

export interface AdminUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  securityMode: boolean;
  mustChangePassword: boolean;
  lastLoginAt: number | null;
  avatarDataUrl: string | null;
  createdAt: number;
}

export interface UserSummary extends AdminUser {
  quotaBytes: number | null;
  usedBytes: number;
  failedAttempts: number;
  lockedUntil: number | null;
  renameLimitedUntil: number | null;
  activeSessions?: number;
  online: boolean;
  lastIp?: string | null;
  onlineIp?: string | null;
  ipAddresses?: string[];
}

export interface SecurityBanEntry {
  id: number;
  scope: 'ip' | 'account';
  target: string;
  feature: string;
  until: number;
  createdAt: number;
}

export interface UserIpHistoryEntry {
  ip: string;
  firstSeenAt: number;
  lastSeenAt: number;
  loginCount: number;
}

export interface UserSessionInfo {
  sessionId: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export type AdminPersonalizationKind = 'background-dark' | 'background-light' | 'font';

/**
 * One shared counterpart colour for every built-in gradient. Empty strings
 * keep each target's v1.0.9 default; `auto` derives one colour per mode from
 * the active theme accent using OKLCH instead of using the manual values.
 */
export interface GradientSettings {
  auto: boolean;
  colorDark: string;
  colorLight: string;
}

export const DEFAULT_GRADIENT_SETTINGS: GradientSettings = {
  auto: false,
  colorDark: '',
  colorLight: '',
};

export interface AdminPersonalizationAsset {
  name: string;
  mimeType: string;
  size: number;
  updatedAt: number;
  dataUrl: string;
}

export interface AdminPersonalization {
  /** Master switch; false restores the pre-personalization appearance. */
  enabled: boolean;
  /** Compatibility alias for the single accent colour; prefer accentColorDark / accentColorLight. */
  accentColor: string;
  /** #rrggbb dark-theme accent; empty string keeps the default theme accent. */
  accentColorDark: string;
  /** #rrggbb light-theme accent; empty string keeps the default theme accent. */
  accentColorLight: string;
  /** Derive the accent from the active background image's vibrant swatch. */
  accentColorAuto: boolean;
  /** Primary-window surface opacity, 0.4–1.0. */
  opacity: number;
  /** Secondary-and-above window (dialogs, toasts) surface opacity, 0.4–1.0. */
  opacitySecondary: number;
  /** Custom UI base (surface/background) color per theme; empty string keeps the built-in colors. */
  uiColorDark: string;
  uiColorLight: string;
  /** Derive the UI base color from the active background image's vibrant swatch. */
  uiColorAuto: boolean;
  /** Secondary colours for the built-in gradients and whether they are auto-derived. */
  gradients: GradientSettings;
  /** Optional mask layer between the background image and the UI. */
  maskEnabled: boolean;
  /** Mask color opacity, 0–1. */
  maskOpacity: number;
  /** Background blur in pixels while the mask is enabled, 0–40. */
  maskBlur: number;
  backgroundDark: AdminPersonalizationAsset | null;
  backgroundLight: AdminPersonalizationAsset | null;
  font: AdminPersonalizationAsset | null;
}

export interface PublicPersonalizationAsset {
  name: string;
  mimeType: string;
  size: number;
  updatedAt: number;
  url: string;
}

export interface PublicPersonalization {
  enabled: boolean;
  accentColor: string;
  accentColorDark: string;
  accentColorLight: string;
  accentColorAuto: boolean;
  opacity: number;
  opacitySecondary: number;
  uiColorDark: string;
  uiColorLight: string;
  uiColorAuto: boolean;
  gradients: GradientSettings;
  maskEnabled: boolean;
  maskOpacity: number;
  maskBlur: number;
  backgroundDark: PublicPersonalizationAsset | null;
  backgroundLight: PublicPersonalizationAsset | null;
  font: PublicPersonalizationAsset | null;
}

export interface AdminPersonalizationUpdate {
  /** Omitted by older clients; keep the saved master-switch state. */
  enabled?: boolean;
  /** Legacy single accent; sets both dark and light accents when the split fields are absent. */
  accentColor?: string;
  accentColorDark?: string;
  accentColorLight?: string;
  /** Omitted by older clients; keep the saved manual accent. */
  accentColorAuto?: boolean;
  opacity: number;
  /** Omitted by older clients; keep the saved secondary-window opacity. */
  opacitySecondary?: number;
  uiColorDark?: string;
  uiColorLight?: string;
  uiColorAuto?: boolean;
  /** Omitted by older clients; keep the saved shared gradient colour. */
  gradients?: Partial<GradientSettings>;
  maskEnabled?: boolean;
  maskOpacity?: number;
  maskBlur?: number;
}

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseNotes: string;
  downloadUrl: string;
  assetName?: string;
  assetUrl?: string;
  assetSize?: number | null;
  assetDigest?: string | null;
}

export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'restarting' | 'error';

export interface UpdateStatus {
  phase: UpdatePhase;
  progress: number;
  downloadedBytes: number;
  totalBytes: number | null;
  currentVersion: string;
  latestVersion: string | null;
  assetName: string | null;
  error: string | null;
  checkedAt: number | null;
  verified?: boolean;
  sha256?: string | null;
  source?: 'github' | 'manual' | null;
  packageMode?: 'gui' | 'server' | null;
}

export interface AdminStatus {
  needsSetup: boolean;
  authenticated: boolean;
  user: AdminUser | null;
  version: string;
  dataDir: string;
  storageDir: string;
  pluginsDir: string;
}

export interface PluginConfigField {
  type: 'string' | 'boolean' | 'number';
  default?: unknown;
  label?: string;
  description?: string;
  secret?: boolean;
}

export interface PluginInfo {
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  running: boolean;
  allowWebOverride: boolean;
  hasAdminUi: boolean;
  hasTheme: boolean;
  hasWebOverride: boolean;
  adminUiUrl: string | null;
  directory: string;
  configSchema: Record<string, PluginConfigField>;
  config: Record<string, unknown>;
  scopes: string[];
  grantedScopes: string[];
}

export interface CertificateInfo {
  configured: boolean;
  certFileName: string | null;
  keyFileName: string | null;
  subject: string | null;
  issuer: string | null;
  validFrom: string | null;
  validTo: string | null;
  fingerprint: string | null;
  error: string | null;
}

export interface CaInfo {
  exists: boolean;
  caDir: string;
  certFileName: string | null;
  keyFileName: string | null;
  subject: string | null;
  issuer: string | null;
  validFrom: string | null;
  validTo: string | null;
  fingerprint: string | null;
  installed: boolean;
  error: string | null;
}

export interface AdminSessionInfo {
  current: boolean;
  ip: string | null;
  userAgent: string | null;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface ClientCertExport {
  saved: boolean;
  fileName?: string;
  password?: string;
}

export type AnnouncementCategory = 'critical' | 'warning' | 'info';
export interface AnnouncementInput {
  category: AnnouncementCategory;
  audience: 'all' | 'user';
  targetUserId?: number | null;
  body: string;
}
export interface AnnouncementView {
  id: number;
  authorId: number;
  category: AnnouncementCategory;
  audience: 'all' | 'user';
  targetUserId: number | null;
  body: string;
  createdAt: number;
  read: boolean;
  targetUsername: string | null;
}

export interface AdminSettings {
  allowPublicRegistration: boolean;
  trustProxy: boolean;
  adminWeb: { intranetOnly: boolean };
  security: {
    mode: 'simple' | 'advanced';
    enabled: boolean;
    maxLoginFailures: number;
    lockBaseMinutes: number;
    lockMaxMinutes: number;
    ipLoginLimit: number;
    ipWindowMinutes: number;
    ipLockMinutes: number;
    simpleRegisterLimit: number;
    renameEnabled: boolean;
    renameLimit: number;
    renameWindowHours: number;
    renameLockHours: number;
    capEnabled: boolean;
    capLoginFailures: number;
    capRegistrationLimit: number;
    capShareLimit: number;
    policy: string;
    adminIdleEnabled: boolean;
    adminIdleMinutes: number;
    lowLevel: LowLevelSecurity;
  };
  cacheCleanup: {
    autoEnabled: boolean;
    intervalHours: number;
  };
  resources: {
    maxConcurrentExtractions: number;
    maxConcurrentScans: number;
    maxConcurrentHeavyPreviews: number;
    maxConcurrentPreviewsPerUser: number;
    maxLogSizeMB: number;
  };
  defaultQuotaBytes: number;
  permissions: {
    allowUserPreviewImage: boolean;
    allowUserPreviewVideo: boolean;
    allowUserPreviewPdf: boolean;
    allowUserPreviewOffice: boolean;
    allowUserExtract: boolean;
    allowUserScan: boolean;
    allowUserCompress: boolean;
    allowUserDownload: boolean;
    allowUserBt: boolean;
    allowUserDirectShare: boolean;
    allowUserArchivePreview: boolean;
    allowGuestMode: boolean;
    allowUserWebdav: boolean;
    allowUserCertificate: boolean;
  };
  download: {
    fileAllocation: 'none' | 'trunc';
    btLpd: boolean;
    antiLeech: boolean;
    extraTrackers: string;
    proxyUrl: string;
  };
  scan: {
    enabled: boolean;
    mode: 'api' | 'local';
    apiKey: string;
    localPath: string;
  };
  ai: {
    enabled: boolean;
    mode: 'admin' | 'user';
    baseUrl: string;
    model: string;
    hasApiKey: boolean;
    apiKeyMasked: string;
    dailyLimit: number;
  };
  hosting: {
    enabled: boolean;
    baseUrl: string;
    baseDomain: string;
    mode: 'auto' | 'public';
  };
  guestAddressMode: 'auto' | 'public';
  guestBaseUrl: string;
  webdavAddressMode: 'auto' | 'public';
  webdavBaseUrl: string;
  shareAddressMode: 'auto' | 'public';
  shareBaseUrl: string;
  mail: {
    enabled: boolean;
    host: string;
    port: number;
    secure: boolean;
    user: string;
    from: string;
    to: string;
    hasPass: boolean;
    passMasked: string;
    events: {
      userRegistered: boolean;
      securityAlert: boolean;
      securityLimit: boolean;
      resourceAlert: boolean;
      systemError: boolean;
    };
  };
}

export interface FeaturePermissions {
  allowUserPreviewImage: boolean;
  allowUserPreviewVideo: boolean;
  allowUserPreviewPdf: boolean;
  allowUserPreviewOffice: boolean;
  allowUserExtract: boolean;
  allowUserScan: boolean;
  allowUserCompress: boolean;
  allowUserDownload: boolean;
  allowUserBt: boolean;
  allowUserDirectShare: boolean;
  allowUserArchivePreview: boolean;
  allowGuestMode: boolean;
  allowUserWebdav: boolean;
  allowUserCertificate: boolean;
}

export interface ScanConfig {
  enabled: boolean;
  mode: 'api' | 'local';
  apiKey: string;
  localPath: string;
}

export interface ServerScheduleConfig {
  enabled: boolean;
  start: string;
  end: string;
}

export interface ServerStatus {
  running: boolean;
  port: number;
  bind: string;
  protocol: 'http' | 'https';
  httpsEnabled: boolean;
  mtlsEnabled: boolean;
  certificate: CertificateInfo;
  urls: string[];
  lanIps: string[];
  startedAt: number | null;
  uploadedBytes: number;
  downloadedBytes: number;
  trafficHistory: TrafficRatePoint[];
  resourceHistory: ResourceUsagePoint[];
  error: string | null;
  autoStart: boolean;
}

export interface TrafficRatePoint {
  at: number;
  uploadedBytesPerSecond: number;
  downloadedBytesPerSecond: number;
}

export interface ResourceUsagePoint {
  at: number;
  cpuPercent: number;
  cpuFrequencyMHz: number;
  memoryPercent: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  diskReadBytesPerSecond: number;
  diskWriteBytesPerSecond: number;
  diskActivityPercent: number;
}

export interface DailyTrafficHour {
  hour: number;
  uploadedBytes: number;
  downloadedBytes: number;
  totalBytes: number;
  internalBytes: number;
  publicBytes: number;
}

export interface DailyTraffic {
  date: string;
  timezone: string;
  uploadedBytes: number;
  downloadedBytes: number;
  totalBytes: number;
  internalBytes: number;
  publicBytes: number;
  shareUploadedBytes: number;
  shareDownloadedBytes: number;
  shareBytes: number;
  frpUploadedBytes: number;
  frpDownloadedBytes: number;
  frpBytes: number;
  pluginUploadedBytes: number;
  pluginDownloadedBytes: number;
  pluginBytes: number;
  pluginInternalBytes: number;
  pluginPublicBytes: number;
  mainInternalBytes: number;
  mainPublicBytes: number;
  cumulative: TrafficCumulative;
  hours: DailyTrafficHour[];
}

export interface TrafficCumulative {
  uploadedBytes: number;
  downloadedBytes: number;
  totalBytes: number;
  internalBytes: number;
  publicBytes: number;
  shareUploadedBytes: number;
  shareDownloadedBytes: number;
  shareBytes: number;
  frpUploadedBytes: number;
  frpDownloadedBytes: number;
  frpBytes: number;
  pluginUploadedBytes: number;
  pluginDownloadedBytes: number;
  pluginBytes: number;
  pluginInternalBytes: number;
  pluginPublicBytes: number;
  mainInternalBytes: number;
  mainPublicBytes: number;
}

export interface FrpConfig {
  serverAddr: string;
  serverPort: number;
  remotePort: number;
  token: string;
  user: string;
  proxyName: string;
  tunnelType: 'tcp' | 'http' | 'https';
  customDomain: string;
  proxyProtocol: boolean;
  healthCheckMux: boolean;
}

export interface FrpStatus {
  available: boolean;
  binaryPath: string | null;
  running: boolean;
  pid: number | null;
  config: FrpConfig;
  configPath: string;
  logs: string[];
  error: string | null;
}

export type DdnsProvider = 'alidns' | 'tencentcloud' | 'cloudflare' | 'huaweicloud';

export interface DdnsConfigInput {
  provider: DdnsProvider;
  secretId?: string;
  secretKey?: string;
  domain: string;
  ipv4: boolean;
  ipv6: boolean;
  ttl: string;
}

export interface DdnsConfigView {
  provider: DdnsProvider;
  domain: string;
  ipv4: boolean;
  ipv6: boolean;
  ttl: string;
  hasSecretId: boolean;
  hasSecretKey: boolean;
  secretIdMasked: string;
  secretKeyMasked: string;
}

export interface DdnsStatus {
  available: boolean;
  binaryPath: string | null;
  running: boolean;
  pid: number | null;
  port: number | null;
  configPath: string;
  logs: string[];
  error: string | null;
  config: DdnsConfigView;
}

export interface FileEntryDto {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size: number | null;
  modifiedAt: number;
}

export interface FileListingDto {
  path: string;
  parent: string | null;
  entries: FileEntryDto[];
  truncated: boolean;
}

export type Result<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

export interface CloudboxApi {
  auth: {
    status: () => Promise<Result<AdminStatus>>;
    setup: (input: { username: string; password: string; token?: string }) => Promise<Result<AdminUser>>;
    login: (input: { username: string; password: string }) => Promise<Result<AdminUser>>;
    logout: () => Promise<Result<null>>;
    changePassword: (input: {
      currentPassword: string;
      newPassword: string;
    }) => Promise<Result<null>>;
    sessions?: () => Promise<Result<AdminSessionInfo[]>>;
    revokeAllSessions?: () => Promise<Result<null>>;
  };
  users: {
    list: () => Promise<Result<UserSummary[]>>;
    create: (input: {
      username: string;
      password: string;
      quotaBytes: number | null;
    }) => Promise<Result<UserSummary>>;
    setQuota: (input: { userId: number; quotaBytes: number | null }) => Promise<Result<null>>;
    resetPassword: (input: { userId: number; newPassword: string }) => Promise<Result<null>>;
    unlock: (input: { userId: number }) => Promise<Result<null>>;
    setStatus: (input: {
      userId: number;
      status: UserStatus;
    }) => Promise<Result<null>>;
    setSecurityMode: (input: { userId: number; enabled: boolean }) => Promise<Result<null>>;
    clearRenameLimit: (input: { userId: number }) => Promise<Result<null>>;
    ipHistory: (input: { userId: number }) => Promise<Result<UserIpHistoryEntry[]>>;
    onlineSessions: (input: { userId: number }) => Promise<Result<UserSessionInfo[]>>;
    revokeSession: (input: { userId: number; sessionId: string }) => Promise<Result<null>>;
    remove: (input: { userId: number; deleteFiles: boolean }) => Promise<Result<null>>;
    renameSelf: (input: { username: string }) => Promise<Result<{ username: string }>>;
  };
  server: {
    status: () => Promise<Result<ServerStatus>>;
    setOnline: (input: { enabled: boolean }) => Promise<Result<ServerStatus>>;
    setAutoStart: (input: { enabled: boolean }) => Promise<Result<ServerStatus>>;
    getSchedule: () => Promise<Result<ServerScheduleConfig>>;
    setSchedule: (input: ServerScheduleConfig) => Promise<Result<ServerScheduleConfig>>;
    setPort: (input: { port: number }) => Promise<Result<ServerStatus>>;
    applyNetwork: (input: {
      protocol: 'http' | 'https';
      port: number;
      mtlsEnabled?: boolean;
    }) => Promise<Result<ServerStatus>>;
    certificate: () => Promise<Result<CertificateInfo>>;
    importCertificate: (input: {
      kind: 'cert' | 'key';
      fileName?: string;
      content?: string;
    }) => Promise<Result<{ imported: boolean; certificate: CertificateInfo }>>;
  };
  ca: {
    info: () => Promise<Result<CaInfo>>;
    create: () => Promise<Result<CaInfo>>;
    install: () => Promise<Result<CaInfo>>;
    uninstall: () => Promise<Result<CaInfo>>;
    issueServerCert: (input: { extraHosts: string }) => Promise<Result<CertificateInfo>>;
    exportClientCert: () => Promise<Result<ClientCertExport>>;
  };
  settings: {
    get: () => Promise<Result<AdminSettings>>;
    setPublicRegistration: (
      input: { enabled: boolean },
    ) => Promise<Result<AdminSettings>>;
    setTrustProxy: (input: { enabled: boolean }) => Promise<Result<AdminSettings>>;
    setAdminWeb: (input: { intranetOnly: boolean }) => Promise<Result<AdminSettings>>;
    setSecurity: (input: AdminSettings['security']) => Promise<Result<AdminSettings>>;
    setResources: (input: AdminSettings['resources']) => Promise<Result<AdminSettings>>;
    setCacheCleanup: (input: AdminSettings['cacheCleanup']) => Promise<Result<AdminSettings>>;
    setDownload: (input: AdminSettings['download']) => Promise<Result<AdminSettings>>;
    getPeerBlocklist: () => Promise<Result<{ rules: number; bytes: number; imported: boolean }>>;
    getPeerBlocklistRules: () => Promise<Result<{ total: number; rules: string[] }>>;
    setPeerBlocklist: (text: string) => Promise<Result<{ rules: number; bytes: number; imported: boolean }>>;
    getPeerBans: () => Promise<Result<Array<{ ip: string; reason: string; client: string; taskId: string; at: number }>>>;
    setDefaultQuota: (input: { bytes: number }) => Promise<Result<AdminSettings>>;
    setAddressMode: (input: { target: 'guest' | 'share' | 'webdav'; mode: 'auto' | 'public'; baseUrl?: string }) => Promise<Result<AdminSettings>>;
    resetDefaults: () => Promise<Result<AdminSettings>>;
    clearResourceCache: () => Promise<Result<{ removedFiles: number; removedLogs: number; removedTrafficRows: number }>>;
    setPermissions: (input: FeaturePermissions) => Promise<Result<AdminSettings>>;
    setScan: (input: ScanConfig) => Promise<Result<AdminSettings>>;
    setAi: (input: {
      enabled: boolean;
      mode: 'admin' | 'user';
      baseUrl: string;
      apiKey?: string;
      model: string;
      dailyLimit: number;
    }) => Promise<Result<AdminSettings>>;
    setHosting: (input: {
      enabled: boolean;
      baseUrl: string;
      baseDomain: string;
      mode: 'auto' | 'public';
    }) => Promise<Result<AdminSettings>>;
    setMail: (input: {
      enabled: boolean;
      host: string;
      port: number;
      secure: boolean;
      user: string;
      pass?: string;
      from: string;
      to: string;
      eventUserRegistered: boolean;
      eventSecurityAlert: boolean;
      eventSecurityLimit: boolean;
      eventResourceAlert: boolean;
      eventSystemError: boolean;
    }) => Promise<Result<AdminSettings>>;
    testMail: () => Promise<Result<{ ok: boolean; message: string }>>;
    getPersonalization: () => Promise<Result<AdminPersonalization>>;
    getPublicAppearance: () => Promise<Result<AdminPersonalization | PublicPersonalization>>;
    setPersonalization: (input: AdminPersonalizationUpdate) => Promise<Result<AdminPersonalization>>;
    applyPersonalizationPreset: () => Promise<Result<AdminPersonalization>>;
    resetPersonalization: () => Promise<Result<AdminPersonalization>>;
    importPersonalizationAsset: (input: {
      kind: AdminPersonalizationKind;
      fileName?: string;
      contentBase64?: string;
    }) => Promise<Result<AdminPersonalization | null>>;
    removePersonalizationAsset: (input: { kind: AdminPersonalizationKind }) => Promise<Result<AdminPersonalization>>;
  };
  logs: {
    get: (input?: { limit?: number }) => Promise<Result<{ runtime: string[]; audit: unknown[] }>>;
    export: (input: { runtime: string[]; audit: unknown[] }) => Promise<Result<{ saved: boolean; fileName?: string }>>;
    clear: () => Promise<Result<null>>;
  };
  announcements: {
    list: () => Promise<Result<AnnouncementView[]>>;
    create: (input: AnnouncementInput) => Promise<Result<AnnouncementView>>;
    delete: (id: number) => Promise<Result<null>>;
  };
  system: {
    checkUpdate: () => Promise<Result<UpdateCheckResult>>;
    updateStatus?: () => Promise<Result<UpdateStatus>>;
    downloadUpdate?: () => Promise<Result<UpdateStatus>>;
    installUpdate?: () => Promise<Result<UpdateStatus>>;
    importUpdate?: (input: { name: string; data: ArrayBuffer }) => Promise<Result<UpdateStatus>>;
    openExternal: (input: { url: string }) => Promise<Result<null>>;
    rateLimits: () => Promise<Result<Array<{ ip: string; until: number; endpoint: string }>>>;
    clearRateLimit: (input: { ip: string }) => Promise<Result<null>>;
    securityBans: () => Promise<Result<SecurityBanEntry[]>>;
    clearSecurityBan: (input: { id: number }) => Promise<Result<null>>;
    clearAllSecurityBans: () => Promise<Result<{ removed: number }>>;
    taskUsage: () => Promise<Result<unknown>>;
    dailyTraffic: (input?: { date?: string }) => Promise<Result<DailyTraffic>>;
    securityCounts: () => Promise<Result<Array<{ scope: 'ip' | 'account' | 'global'; target: string; feature: string; count: number; updatedAt: number }>>>;
    clearSecurityCount: (input: { scope: 'ip' | 'account' | 'global'; target: string; feature: string }) => Promise<Result<null>>;
    clearAllSecurityCounts: () => Promise<Result<null>>;
  };
  frp: {
    status: () => Promise<Result<FrpStatus>>;
    saveConfig: (input: FrpConfig) => Promise<Result<FrpStatus>>;
    start: () => Promise<Result<FrpStatus>>;
    stop: () => Promise<Result<FrpStatus>>;
    restart: () => Promise<Result<FrpStatus>>;
    getSync: () => Promise<Result<{ enabled: boolean }>>;
    setSync: (input: { enabled: boolean }) => Promise<Result<{ enabled: boolean }>>;
  };
  ddns: {
    status: () => Promise<Result<DdnsStatus>>;
    saveConfig: (input: DdnsConfigInput) => Promise<Result<DdnsStatus>>;
    start: () => Promise<Result<DdnsStatus>>;
    stop: () => Promise<Result<DdnsStatus>>;
    restart: () => Promise<Result<DdnsStatus>>;
    getSync: () => Promise<Result<{ enabled: boolean }>>;
    setSync: (input: { enabled: boolean }) => Promise<Result<{ enabled: boolean }>>;
  };
  files: {
    list: (input: { userId: number; path: string }) => Promise<Result<FileListingDto>>;
    download: (input: {
      userId: number;
      path: string;
    }) => Promise<Result<{ saved: boolean; fileName?: string }>>;
  };
  app: {
    info: () => Promise<Result<{ version: string; dataDir: string; storageDir: string; pluginsDir: string; isPackaged: boolean; isPortable: boolean }>>;
    openDataDir: () => Promise<Result<null>>;
    openStorageDir: () => Promise<Result<null>>;
    openPluginsDir: () => Promise<Result<null>>;
    backupDatabase: () => Promise<Result<{ saved: boolean; fileName?: string }>>;
    chooseDirectory: (input: {
      kind: 'data' | 'storage' | 'plugins';
    }) => Promise<Result<{ selected: boolean; path?: string }>>;
    changeDirectory: (input: {
      kind: 'data' | 'storage' | 'plugins';
      targetPath: string;
      migrate: boolean;
      deleteOld: boolean;
    }) => Promise<Result<{ restarting: boolean }>>;
    getStartup: () => Promise<Result<{ autoStart: boolean; startInTray: boolean }>>;
    setStartup: (input: { autoStart: boolean; startInTray: boolean }) => Promise<Result<{ autoStart: boolean; startInTray: boolean }>>;
  };
  plugins: {
    list: () => Promise<Result<PluginInfo[]>>;
    import: (input?: { fileName?: string; content?: string }) => Promise<Result<PluginInfo[] | null>>;
    setEnabled: (input: { name: string; enabled: boolean }) => Promise<Result<PluginInfo[]>>;
    setAllowWebOverride: (input: {
      name: string;
      allowed: boolean;
    }) => Promise<Result<PluginInfo[]>>;
    remove: (input: { name: string }) => Promise<Result<PluginInfo[]>>;
    openAdmin: (input: { name: string }) => Promise<Result<null>>;
    getConfig: (input: { name: string }) => Promise<Result<Record<string, unknown>>>;
    setConfig: (input: { name: string; config: Record<string, unknown> }) => Promise<Result<Record<string, unknown>>>;
    setScopes: (input: { name: string; scopes: string[] }) => Promise<Result<PluginInfo[]>>;
    /** Admin-authenticated proxy to a plugin's own admin API (never an arbitrary URL). */
    adminRequest: (input: {
      name: string;
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      path: string;
      body?: unknown;
    }) => Promise<Result<{ status: number; body: unknown }>>;
  };
}

export const IPC = {
  authStatus: 'auth:status',
  authSetup: 'auth:setup',
  authLogin: 'auth:login',
  authLogout: 'auth:logout',
  authChangePassword: 'auth:change-password',

  usersList: 'users:list',
  usersCreate: 'users:create',
  usersSetQuota: 'users:set-quota',
  usersResetPassword: 'users:reset-password',
  usersUnlock: 'users:unlock',
  usersSetStatus: 'users:set-status',
  usersSetSecurityMode: 'users:set-security-mode',
  usersClearRenameLimit: 'users:clear-rename-limit',
  usersIpHistory: 'users:ip-history',
  usersOnlineSessions: 'users:online-sessions',
  usersRevokeSession: 'users:revoke-session',
  usersRemove: 'users:remove',
  adminRenameSelf: 'admin:rename-self',

  serverStatus: 'server:status',
  serverSetOnline: 'server:set-online',
  serverSetAutoStart: 'server:set-auto-start',
  serverGetSchedule: 'server:get-schedule',
  serverSetSchedule: 'server:set-schedule',
  serverSetPort: 'server:set-port',
  serverApplyNetwork: 'server:apply-network',
  serverCertificate: 'server:certificate',
  serverImportCertificate: 'server:import-certificate',

  caInfo: 'ca:info',
  caCreate: 'ca:create',
  caInstall: 'ca:install',
  caUninstall: 'ca:uninstall',
  caIssueServerCert: 'ca:issue-server-cert',
  caExportClientCert: 'ca:export-client-cert',

  settingsGet: 'settings:get',
  settingsSetPublicRegistration: 'settings:set-public-registration',
  settingsSetTrustProxy: 'settings:set-trust-proxy',
  settingsSetAdminWeb: 'settings:set-admin-web',
  settingsSetSecurity: 'settings:set-security',
  settingsSetResources: 'settings:set-resources',
  settingsSetCacheCleanup: 'settings:set-cache-cleanup',
  settingsSetDefaultQuota: 'settings:set-default-quota',
  settingsSetAddressMode: 'settings:set-address-mode',
  systemThemeGet: 'system:theme-get',
  systemThemeChanged: 'system:theme-changed',
  announcementsList: 'announcements:list',
  announcementsCreate: 'announcements:create',
  announcementsDelete: 'announcements:delete',
  settingsResetDefaults: 'settings:reset-defaults',
  settingsPersonalizationGet: 'settings:personalization-get',
  settingsPersonalizationSet: 'settings:personalization-set',
  settingsPersonalizationApplyPreset: 'settings:personalization-apply-preset',
  settingsPersonalizationReset: 'settings:personalization-reset',
  settingsPersonalizationImportAsset: 'settings:personalization-import-asset',
  settingsPersonalizationRemoveAsset: 'settings:personalization-remove-asset',
  resourcesClearCache: 'resources:clear-cache',
  settingsSetPermissions: 'settings:set-permissions',
  settingsSetDownload: 'settings:set-download',
  settingsGetPeerBlocklist: 'settings:get-peer-blocklist',
  settingsGetPeerBlocklistRules: 'settings:get-peer-blocklist-rules',
  settingsSetPeerBlocklist: 'settings:set-peer-blocklist',
  settingsGetPeerBans: 'settings:get-peer-bans',
  settingsSetScan: 'settings:set-scan',
  settingsSetAi: 'settings:set-ai',
  settingsSetHosting: 'settings:set-hosting',
  settingsSetMail: 'settings:set-mail',
  settingsTestMail: 'settings:test-mail',
  logsGet: 'logs:get',
  logsExport: 'logs:export',
  logsClear: 'logs:clear',
  systemCheckUpdate: 'system:check-update',
  systemUpdateStatus: 'system:update-status',
  systemDownloadUpdate: 'system:download-update',
  systemInstallUpdate: 'system:install-update',
  systemImportUpdate: 'system:import-update',
  systemOpenExternal: 'system:open-external',
  systemRateLimits: 'system:rate-limits',
  systemClearRateLimit: 'system:clear-rate-limit',
  systemSecurityBans: 'system:security-bans',
  systemClearSecurityBan: 'system:clear-security-ban',
  systemClearAllSecurityBans: 'system:clear-all-security-bans',
  systemTaskUsage: 'system:task-usage',
  systemDailyTraffic: 'system:daily-traffic',
  systemSecurityCounts: 'system:security-counts',
  systemClearSecurityCount: 'system:clear-security-count',
  systemClearAllSecurityCounts: 'system:clear-all-security-counts',

  frpStatus: 'frp:status',
  frpSaveConfig: 'frp:save-config',
  frpStart: 'frp:start',
  frpStop: 'frp:stop',
  frpRestart: 'frp:restart',
  frpGetSync: 'frp:get-sync',
  frpSetSync: 'frp:set-sync',
  ddnsStatus: 'ddns:status',
  ddnsSaveConfig: 'ddns:save-config',
  ddnsStart: 'ddns:start',
  ddnsStop: 'ddns:stop',
  ddnsRestart: 'ddns:restart',
  ddnsGetSync: 'ddns:get-sync',
  ddnsSetSync: 'ddns:set-sync',

  filesList: 'files:list',
  filesDownload: 'files:download',

  appInfo: 'app:info',
  appOpenDataDir: 'app:open-data-dir',
  appOpenStorageDir: 'app:open-storage-dir',
  appOpenPluginsDir: 'app:open-plugins-dir',
  appBackupDatabase: 'app:backup-database',
  appChooseDirectory: 'app:choose-directory',
  appChangeDirectory: 'app:change-directory',
  appGetStartup: 'app:get-startup',
  appSetStartup: 'app:set-startup',
  pluginsList: 'plugins:list',
  pluginsImport: 'plugins:import',
  pluginsSetEnabled: 'plugins:set-enabled',
  pluginsSetAllowWebOverride: 'plugins:set-allow-web-override',
  pluginsRemove: 'plugins:remove',
  pluginsOpenAdmin: 'plugins:open-admin',
  pluginsGetConfig: 'plugins:get-config',
  pluginsSetConfig: 'plugins:set-config',
  pluginsSetScopes: 'plugins:set-scopes',
  pluginsAdminRequest: 'plugins:admin-request',
} as const;
