import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { copyFile, cp, link, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { PluginRepository, PluginRecord } from '../db/repositories/pluginRepo.ts';
import type { EventBus } from './eventBus.ts';
import type { SettingsService } from './settingsService.ts';
import { DEFAULT_GRADIENT_SETTINGS, type PublicPersonalization } from '../../shared/ipcTypes.ts';

export interface PluginConfigField {
  type: 'string' | 'boolean' | 'number';
  default?: unknown;
  label?: string;
  description?: string;
  secret?: boolean;
}

export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  author?: string;
  /** File extensions supported by this plugin, e.g. [".json"]. */
  previews?: string[];
  /** Preview extensions whose bytes must not be pre-read as UTF-8 text. */
  binaryPreviews?: string[];
  /** Optional external settings page opened in the browser. */
  adminUrl?: string;
  /** Optional configuration schema rendered by plugin management. */
  config?: Record<string, PluginConfigField>;
  /** Optional capability scopes requested by the plugin. */
  scopes?: string[];
  /** Allow token-only external calls to this plugin's HTTP routes. */
  tokenAuth?: boolean;
  /** Refuse to serve web-ui assets while the plugin is disabled or stopped. */
  webUiRequiresEnabled?: boolean;
}

export interface PluginStatus extends PluginRecord {
  previews: string[];
  scopes: string[];
  grantedScopes: string[];
  running: boolean;
  hasAdminUi: boolean;
  hasTheme: boolean;
  hasWebOverride: boolean;
  adminUiUrl: string | null;
  directory: string;
  configSchema: Record<string, PluginConfigField>;
  config: Record<string, unknown>;
}

export interface PluginUiSlot {
  id: string;
  title: string;
  icon: string;
  position: 'bottom-right' | 'bottom-left' | 'sidebar';
  plugin: string;
}

export interface PluginAiTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  plugin: string;
}

/** Host capabilities exposed to trusted plugin children over a whitelist RPC. */
export interface PluginHost {
  getSystemStats(): unknown;
  getSystemOverview(date?: string): unknown;
  getAppearance(): unknown;
  updateAppearance(pluginName: string, input: unknown): unknown;
  applyAppearancePreset(pluginName: string): unknown;
  resetAppearance(pluginName: string): unknown;
  importAppearanceAsset(pluginName: string, kind: string, fileName: string, bytes: Uint8Array): unknown;
  removeAppearanceAsset(pluginName: string, kind: string): unknown;
  getBannedList(): unknown;
  getSetting(key: string): unknown;
  setSetting(key: string, value: unknown): unknown;
  getUser(userId: number): unknown;
  updateQuota(userId: number, quotaBytes: number | null): unknown;
  getMeta(userId: number, key: string): unknown;
  setMeta(userId: number, key: string, value: unknown): unknown;
  fileRead(userId: number, path: string): Promise<unknown>;
  fileWrite(userId: number, path: string, content: string): Promise<unknown>;
  fileList(userId: number, dir: string): Promise<unknown>;
  fileGetUrl(userId: number, path: string): Promise<unknown>;
  filePreparePreview(userId: number, path: string): Promise<unknown>;
  fileInspect(userId: number, path: string): Promise<unknown>;
  fileCopyShared(
    sourceUserId: number,
    sourcePath: string,
    targetUserId: number,
    targetDir: string,
    targetName: string,
    maxBytes: number,
  ): Promise<unknown>;
  downloadList(userId?: number): unknown;
  downloadPeers(taskId: string): Promise<unknown>;
  downloadCreate(userId: number, url: string, targetPath: string): Promise<unknown>;
  downloadPause(taskId: string): unknown;
  downloadCancel(taskId: string): unknown;
  trafficReport(
    uploadedBytes: number,
    downloadedBytes: number,
    internalUploadedBytes: number,
    internalDownloadedBytes: number,
  ): unknown;
  /** Encrypt with CloudBox's host SecretBox without exposing key material or paths. */
  encryptSecret(plaintext: string): string;
  /** Decrypt a value previously produced by encryptSecret; invalid input must fail closed. */
  decryptSecret(ciphertext: string): string;
  recordPluginAudit(pluginName: string, event: Record<string, unknown>): unknown;
  listPluginAudit(pluginName: string, options: { limit?: number; offset?: number }): unknown;
}

export interface PluginFrpController {
  status(): unknown;
  start(): Promise<unknown>;
  stop(): Promise<unknown>;
  restart(): Promise<unknown>;
}

export interface PluginRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  user: { id: number; username: string; role: string } | null;
  /** Request IP; used by plugins for their own per-IP rate limits. */
  ip?: string | null;
  /** Populated by the host after a safePath read for /preview routes. */
  fileContent?: string;
  /** Host-derived public origin (protocol + Host) for origin-bound browser flows. */
  publicOrigin?: string | null;
  /** Asserted only by an administrator-authenticated plugin proxy route. */
  admin?: boolean;
}

export interface PluginResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

interface ChildState {
  child: ChildProcess;
  ready: boolean;
  pending: Map<string, { resolve: (value: PluginResponse) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>;
  wsPending: Map<string, { resolve: (value: WebSocketAuthorization) => void; timer: NodeJS.Timeout }>;
  logs: string[];
}

export interface WebSocketAuthorization {
  ok: boolean;
  status: number;
  code: string;
  message: string;
}

export interface PluginWebSocketMeta {
  path: string;
  origin: string | null;
  ip: string | null;
  query: Record<string, string>;
  secure: boolean;
  host: string | null;
}

export interface PluginWebSocketTransport {
  closePlugin(name: string, code?: number, reason?: string): void;
  sendToClient(name: string, id: string, data: string, isBinary: boolean): void;
  closeClient(name: string, id: string, code: number, reason: string): void;
}

export const MAX_PLUGIN_PACKAGE_BYTES = 20 * 1024 * 1024;
export const MAX_PLUGIN_PACKAGE_ENTRIES = 2_000;
export const MAX_PLUGIN_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_PLUGIN_ENTRY_BYTES = 16 * 1024 * 1024;
export const MAX_PLUGIN_COMPRESSION_RATIO = 100;
export const MAX_PLUGIN_LOG_LINES = 1_000;
const MAX_PLUGIN_APPEARANCE_ASSET_BASE64 = 44 * 1024 * 1024;

const NAME_PATTERN = /^[a-z][a-z0-9-]{1,63}$/;

/**
 * Plugin write allowlist. Security settings, scan policy and network controls
 * are intentionally absent; a plugin can never change them through this RPC.
 */
const PLUGIN_SETTING_KEYS = new Set([
  'allow_public_registration',
  'user.defaultQuotaBytes',
  'allow_user_preview_image',
  'allow_user_preview_video',
  'allow_user_preview_pdf',
  'allow_user_preview_office',
  'allow_user_extract',
  'allow_user_scan',
  'allow_user_compress',
  'allow_user_download',
  'allow_user_bt',
  'allow_user_direct_share',
  'allow_user_archive_preview',
  'allow_guest_mode',
  'allow_user_webdav',
  'allow_user_certificate',
]);

function normalizePluginSettingKey(raw: unknown): string {
  const key = String(raw ?? '').trim();
  if (key === 'defaultQuotaBytes') return 'user.defaultQuotaBytes';
  if (key === 'allowPublicRegistration') return 'allow_public_registration';
  return key;
}

function assertPluginSetting(key: string, value?: unknown): void {
  if (!PLUGIN_SETTING_KEYS.has(key)) {
    throw new Error(`插件不允许修改该设置：${key}`);
  }
  if (value === undefined) return;
  if (key === 'user.defaultQuotaBytes') {
    if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 1024 ** 5) {
      throw new Error('defaultQuotaBytes 必须是 0 到 1PB 之间的整数');
    }
    return;
  }
  if (typeof value !== 'boolean') throw new Error(`${key} 必须是布尔值`);
}

function assertPluginSettingWrite(key: string, value: unknown): void {
  if (value === undefined) throw new Error(`设置 ${key} 缺少 value`);
  assertPluginSetting(key, value);
}

const PLUGIN_AUDIT_ACTOR_TYPES = new Set(['admin', 'user', 'system', 'anonymous']);
const PLUGIN_AUDIT_RESULTS = new Set(['success', 'denied', 'error']);
const SENSITIVE_AUDIT_KEY = /^(?:password|passphrase|privatekey|secret|authorization|token|ciphertext|credential)$/i;
const SENSITIVE_AUDIT_KEY_PART = /password|passphrase|private.?key|secret|authorization|credential/i;

/** Keep plugin-supplied audit details bounded and strip obvious credential fields. */
function sanitizePluginAuditDetail(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]';
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string' && value.length > 2_000) return `${value.slice(0, 2_000)}…`;
    return value;
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizePluginAuditDetail(item, depth + 1));
  const output: Record<string, unknown> = {};
  let index = 0;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (index >= 80) break;
    index += 1;
    output[key] = SENSITIVE_AUDIT_KEY.test(key) || SENSITIVE_AUDIT_KEY_PART.test(key)
      ? '[redacted]'
      : sanitizePluginAuditDetail(item, depth + 1);
  }
  return output;
}

function optionalString(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error('审计字段必须是字符串');
  return value.slice(0, max);
}

function safeRelativePath(value: string): string {
  if (/^[A-Za-z]:|^[/\\]/.test(value)) {
    throw new Error('插件包包含绝对路径');
  }
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) throw new Error('插件包包含非法路径');
  if (normalized.split('/').some((part) => part === '..' || part === '' || part === '.')) {
    throw new Error('插件包包含非法路径');
  }
  return normalized;
}

function normalizePreviews(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const extension = item.trim().toLowerCase().replace(/^\.?/, '.');
    if (!/^\.[a-z0-9]{1,16}$/.test(extension) || result.includes(extension)) continue;
    result.push(extension);
    if (result.length >= 20) break;
  }
  return result;
}

function normalizeConfigSchema(value: unknown): Record<string, PluginConfigField> {
  if (typeof value !== 'object' || value === null) return {};
  const result: Record<string, PluginConfigField> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(key)) continue;
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      result[key] = { type: typeof raw === 'number' ? 'number' : typeof raw === 'boolean' ? 'boolean' : 'string', default: raw };
      continue;
    }
    if (typeof raw !== 'object' || raw === null) continue;
    const field = raw as Record<string, unknown>;
    const type = field.type === 'boolean' || field.type === 'number' ? field.type : 'string';
    result[key] = {
      type,
      ...(field.default === undefined ? {} : { default: field.default }),
      ...(typeof field.label === 'string' ? { label: field.label } : {}),
      ...(typeof field.description === 'string' ? { description: field.description } : {}),
      ...(field.secret === true ? { secret: true } : {}),
    };
  }
  return result;
}

const KNOWN_SCOPES = new Set([
  'download.read',
  'download.write',
  'file.preview',
  'traffic.report',
  'appearance.write',
]);

function normalizeScopes(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((value): value is string => typeof value === 'string' && KNOWN_SCOPES.has(value)))];
}

function parseManifestText(text: string): PluginManifest {
  const manifest = JSON.parse(text) as PluginManifest;
  if (!NAME_PATTERN.test(manifest.name ?? '')) {
    throw new Error('manifest.name 必须为小写字母/数字/短横线，2-64 字符');
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error('manifest.version 不能为空');
  }
  return {
    name: manifest.name,
    version: manifest.version,
    description: typeof manifest.description === 'string' ? manifest.description : '',
    author: typeof manifest.author === 'string' ? manifest.author : '',
    previews: normalizePreviews(manifest.previews),
    binaryPreviews: normalizePreviews(manifest.binaryPreviews),
    ...(typeof manifest.adminUrl === 'string' ? { adminUrl: manifest.adminUrl } : {}),
    ...(manifest.tokenAuth === true ? { tokenAuth: true } : {}),
    ...(manifest.webUiRequiresEnabled === true ? { webUiRequiresEnabled: true } : {}),
    config: normalizeConfigSchema(manifest.config),
    scopes: normalizeScopes(manifest.scopes),
  };
}

function readManifest(directory: string): PluginManifest {
  const file = path.join(directory, 'manifest.json');
  if (!existsSync(file)) throw new Error('插件缺少 manifest.json');
  return parseManifestText(readFileSync(file, 'utf8'));
}

function findManifestEntry(zip: AdmZip): AdmZip.IZipEntry {
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = safeRelativePath(entry.entryName);
    if (name === 'manifest.json') return entry;
    const slash = name.indexOf('/');
    if (slash > 0 && name.indexOf('/', slash + 1) === -1 && name.slice(slash + 1) === 'manifest.json') {
      return entry;
    }
  }
  throw new Error('插件包根目录或一级子目录缺少 manifest.json');
}

async function findManifestRoot(root: string): Promise<string> {
  if (existsSync(path.join(root, 'manifest.json'))) return root;
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && existsSync(path.join(root, entry.name, 'manifest.json'))) {
      return path.join(root, entry.name);
    }
  }
  throw new Error('插件包根目录或一级子目录缺少 manifest.json');
}

export class PluginService {
  private readonly plugins: PluginRepository;
  private readonly events: EventBus;
  private readonly pluginRoot: string;
  private readonly childScript: string;
  private readonly execPath: string;
  private readonly startTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly settings: SettingsService | null;
  private readonly childEnv: NodeJS.ProcessEnv;
  private readonly children = new Map<string, ChildState>();
  private host: PluginHost | null = null;
  private frpController: PluginFrpController | null = null;
  private wsTransport: PluginWebSocketTransport | null = null;
  private readonly uiSlots = new Map<string, PluginUiSlot[]>();
  private readonly aiTools = new Map<string, PluginAiTool>();
  private readonly promptInjections = new Map<string, string>();
  private readonly uiTokens = new Map<string, { plugin: string; userId: number; expiresAt: number }>();
  private sequence = 0;

  constructor(options: {
    plugins: PluginRepository;
    events: EventBus;
    pluginRoot: string;
    childScript?: string;
    execPath?: string;
    startTimeoutMs?: number;
    requestTimeoutMs?: number;
    settings?: SettingsService;
    /** Extra environment only passed to plugin children (used by tests/deployments). */
    childEnv?: NodeJS.ProcessEnv;
  }) {
    this.plugins = options.plugins;
    this.events = options.events;
    this.pluginRoot = options.pluginRoot;
    this.childScript =
      options.childScript ??
      path.join(process.cwd(), 'dist', 'main', 'plugin-child.cjs');
    this.execPath = options.execPath ?? process.execPath;
    this.startTimeoutMs = options.startTimeoutMs ?? 10_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.settings = options.settings ?? null;
    this.childEnv = options.childEnv ?? {};
    mkdirSync(this.pluginRoot, { recursive: true });
    this.events.on('file.uploaded', (payload) => this.broadcast('file.uploaded', payload));
    this.events.on('file.deleted', (payload) => this.broadcast('file.deleted', payload));
    this.events.on('user.registered', (payload) => this.broadcast('user.registered', payload));
    this.events.on('user.created', (payload) => this.broadcast('user.created', payload));
    this.events.on('security.alert', (payload) => this.broadcast('security.alert', payload));
    this.events.on('security.banned', (payload) => this.broadcast('security.banned', payload));
    this.events.on('security.limit', (payload) => this.broadcast('security.limit', payload));
    this.events.on('security.global.limit', (payload) => this.broadcast('security.global.limit', payload));
    this.events.on('download.started', (payload) => this.broadcast('download.started', payload));
    this.events.on('download.completed', (payload) => this.broadcast('download.completed', payload));
    this.events.on('appearance.changed', (payload) => this.broadcast('appearance.changed', payload));
  }

  setHost(host: PluginHost): void {
    this.host = host;
  }

  setFrpController(controller: PluginFrpController): void {
    this.frpController = controller;
  }

  setWebSocketTransport(transport: PluginWebSocketTransport | null): void {
    this.wsTransport = transport;
  }

  getWebSocketTransport(): PluginWebSocketTransport | null {
    return this.wsTransport;
  }

  private appendPluginLog(state: ChildState, name: string, data: unknown, isError: boolean): void {
    for (const line of String(data).replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/)) {
      const text = line.trimEnd();
      if (!text) continue;
      state.logs.push(text);
      if (state.logs.length > MAX_PLUGIN_LOG_LINES) state.logs.splice(0, state.logs.length - MAX_PLUGIN_LOG_LINES);
      if (isError) console.error(`[plugin:${name}] ${text}`);
      else console.log(`[plugin:${name}] ${text}`);
    }
  }

  private broadcast(event: string, payload: Record<string, unknown>): void {
    for (const state of this.children.values()) {
      if (state.ready && state.child.connected) {
        state.child.send({ type: 'event', event, payload });
      }
    }
  }

  private scanInstalled(): void {
    if (!existsSync(this.pluginRoot)) return;
    for (const entry of readdirSync(this.pluginRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const directory = path.join(this.pluginRoot, entry.name);
      if (!existsSync(path.join(directory, 'manifest.json'))) continue;
      try {
        const manifest = readManifest(directory);
        const existing = this.plugins.get(manifest.name);
        this.plugins.upsert({
          name: manifest.name,
          version: manifest.version,
          description: manifest.description ?? '',
          enabled: existing?.enabled ?? false,
          allowWebOverride: existing?.allowWebOverride ?? false,
          installedAt: existing?.installedAt ?? Date.now(),
          manifestJson: JSON.stringify(manifest),
        });
      } catch {
        // 损坏插件不进入列表
      }
    }
  }

  list(): PluginStatus[] {
    this.scanInstalled();
    return this.plugins.list().map((record) => this.status(record));
  }

  private status(record: PluginRecord): PluginStatus {
    const directory = path.join(this.pluginRoot, record.name);
    let previews: string[] = [];
    try {
      previews = normalizePreviews((JSON.parse(record.manifestJson) as PluginManifest).previews);
    } catch {
      previews = [];
    }
    const manifest = JSON.parse(record.manifestJson) as PluginManifest;
    const configuredAdminUrl = typeof manifest.adminUrl === 'string' && /^https?:\/\//i.test(manifest.adminUrl) ? manifest.adminUrl : null;
    const hasAdminUi = configuredAdminUrl !== null || existsSync(path.join(directory, 'admin-ui', 'index.html'));
    const configSchema = normalizeConfigSchema(manifest.config);
    const manifestScopes = normalizeScopes((JSON.parse(record.manifestJson) as PluginManifest).scopes);
    return {
      ...record,
      previews,
      scopes: manifestScopes,
      grantedScopes: this.readGrantedScopes(record.name, manifestScopes),
      running: this.children.has(record.name) && this.children.get(record.name)!.ready,
      hasAdminUi,
      hasTheme: existsSync(path.join(directory, 'web-theme.css')),
      hasWebOverride: existsSync(path.join(directory, 'web-override', 'index.html')),
      adminUiUrl: configuredAdminUrl ?? (hasAdminUi ? `plugin-admin://${record.name}/index.html` : null),
      directory,
      configSchema,
      config: this.readPluginConfig(record.name, configSchema),
    };
  }

  private readPluginConfig(name: string, schema: Record<string, PluginConfigField>): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(schema)) {
      if (field.default !== undefined) values[key] = field.default;
    }
    const file = path.join(this.pluginRoot, '.storage', name, 'config.json');
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      for (const key of Object.keys(schema)) {
        if (Object.prototype.hasOwnProperty.call(parsed, key)) values[key] = parsed[key];
      }
    } catch {
      // Missing or invalid config uses schema defaults.
    }
    return values;
  }

  getConfig(name: string): Record<string, unknown> {
    this.scanInstalled();
    const record = this.plugins.get(name);
    if (record === null) throw new Error('插件不存在');
    const manifest = JSON.parse(record.manifestJson) as PluginManifest;
    return this.readPluginConfig(name, normalizeConfigSchema(manifest.config));
  }

  async setConfig(name: string, values: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.scanInstalled();
    const record = this.plugins.get(name);
    if (record === null) throw new Error('插件不存在');
    const manifest = JSON.parse(record.manifestJson) as PluginManifest;
    const schema = normalizeConfigSchema(manifest.config);
    const next = this.readPluginConfig(name, schema);
    for (const [key, value] of Object.entries(values)) {
      const field = schema[key];
      if (field === undefined) throw new Error(`未知插件配置项：${key}`);
      if (field.type === 'boolean') {
        if (typeof value !== 'boolean') throw new Error(`${key} 必须是布尔值`);
      } else if (field.type === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${key} 必须是数字`);
      } else if (typeof value !== 'string' || value.length > 8_000) {
        throw new Error(`${key} 必须是不超过 8000 字符的字符串`);
      }
      next[key] = value;
    }
    const file = path.join(this.pluginRoot, '.storage', name, 'config.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    if (this.children.has(name)) {
      await this.stop(name);
      await this.start(name);
    }
    return next;
  }

  async importFolder(source: string): Promise<PluginStatus[]> {
    const temp = path.join(this.pluginRoot, `.import-${Date.now()}-${this.sequence++}`);
    try {
      await cp(source, temp, { recursive: true, force: false, errorOnExist: false });
      const root = await findManifestRoot(temp);
      const manifest = readManifest(root);
      const target = path.join(this.pluginRoot, manifest.name);
      if (existsSync(target)) throw new Error(`插件 ${manifest.name} 已存在`);
      await rename(root, target);
      this.plugins.upsert({
        name: manifest.name,
        version: manifest.version,
        description: manifest.description ?? '',
        enabled: false,
        allowWebOverride: false,
        installedAt: Date.now(),
        manifestJson: JSON.stringify(manifest),
      });
      return this.list();
    } finally {
      await rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  }

  async importZip(source: string): Promise<PluginStatus[]> {
    const temp = path.join(this.pluginRoot, `.import-${Date.now()}-${this.sequence++}`);
    try {
      await mkdir(temp, { recursive: true });
      const limits = this.settings?.getLowLevel();
      const maxPackageBytes = limits?.pluginPackageBytes ?? MAX_PLUGIN_PACKAGE_BYTES;
      const maxEntries = limits?.pluginPackageEntries ?? MAX_PLUGIN_PACKAGE_ENTRIES;
      const maxUncompressedBytes = limits?.pluginUncompressedBytes ?? MAX_PLUGIN_UNCOMPRESSED_BYTES;
      const maxEntryBytes = limits?.pluginEntryBytes ?? MAX_PLUGIN_ENTRY_BYTES;
      const maxCompressionRatio = limits?.pluginCompressionRatio ?? MAX_PLUGIN_COMPRESSION_RATIO;
      const sourceSize = statSync(source).size;
      if (sourceSize > maxPackageBytes) {
        throw new Error(`插件 ZIP 超过 ${maxPackageBytes / 1024 / 1024}MB 上限`);
      }
      const zip = new AdmZip(source);
      const entries = zip.getEntries();
      if (entries.length > maxEntries) {
        throw new Error(`插件 ZIP 条目数超过 ${maxEntries} 上限`);
      }
      let totalBytes = 0;
      for (const entry of entries) {
        safeRelativePath(entry.entryName);
        if (entry.header.encrypted) {
          throw new Error('插件 ZIP 不能包含加密条目');
        }
        if (entry.isDirectory) continue;
        const size = entry.header.size;
        const compressed = entry.header.compressedSize;
        if (size > maxEntryBytes) {
          throw new Error(`插件 ZIP 单文件解压后超过 ${maxEntryBytes / 1024 / 1024}MB 上限`);
        }
        totalBytes += size;
        if (totalBytes > maxUncompressedBytes) {
          throw new Error(`插件 ZIP 解压后总大小超过 ${maxUncompressedBytes / 1024 / 1024}MB 上限`);
        }
        if (size > 1024 * 1024 && compressed > 0 && size / compressed > maxCompressionRatio) {
          throw new Error('插件 ZIP 压缩比异常，已拒绝解压');
        }
      }
      // Validate the manifest before extracting anything. A non-plugin ZIP must
      // never reach extractAllTo(), even if it is small and has few entries.
      const manifest = parseManifestText(zip.readAsText(findManifestEntry(zip)));
      const target = path.join(this.pluginRoot, manifest.name);
      if (existsSync(target)) throw new Error(`插件 ${manifest.name} 已存在`);
      zip.extractAllTo(temp, true);
      const root = await findManifestRoot(temp);
      await rename(root, target);
      this.plugins.upsert({
        name: manifest.name,
        version: manifest.version,
        description: manifest.description ?? '',
        enabled: false,
        allowWebOverride: false,
        installedAt: Date.now(),
        manifestJson: JSON.stringify(manifest),
      });
      return this.list();
    } finally {
      await rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  }

  private grantedScopesPath(name: string): string {
    return path.join(this.pluginRoot, '.storage', name, 'scopes.json');
  }

  private readGrantedScopes(name: string, declared: string[]): string[] {
    try {
      const parsed = JSON.parse(readFileSync(this.grantedScopesPath(name), 'utf8')) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((value): value is string => typeof value === 'string' && declared.includes(value));
    } catch {
      return [];
    }
  }

  setGrantedScopes(name: string, scopes: string[]): PluginStatus[] {
    this.scanInstalled();
    const record = this.plugins.get(name);
    if (record === null) throw new Error('插件不存在');
    const declared = normalizeScopes((JSON.parse(record.manifestJson) as PluginManifest).scopes);
    const granted = normalizeScopes(scopes).filter((scope) => declared.includes(scope));
    const file = this.grantedScopesPath(name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(granted, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    return this.list();
  }

  private hasScope(name: string, scope: string): boolean {
    const record = this.plugins.get(name);
    if (record === null) return false;
    const declared = normalizeScopes((JSON.parse(record.manifestJson) as PluginManifest).scopes);
    return this.readGrantedScopes(name, declared).includes(scope);
  }

  async setEnabled(name: string, enabled: boolean): Promise<void> {
    const record = this.plugins.get(name);
    if (record === null) throw new Error('插件不存在');
    if (enabled) {
      await this.start(name);
      this.plugins.setEnabled(name, true);
    } else {
      await this.stop(name);
      this.plugins.setEnabled(name, false);
    }
  }

  setAllowWebOverride(name: string, allowed: boolean): void {
    if (this.plugins.get(name) === null) throw new Error('插件不存在');
    this.plugins.setAllowWebOverride(name, allowed);
  }

  async start(name: string): Promise<void> {
    const record = this.plugins.get(name);
    if (record === null) throw new Error('插件不存在');
    const existing = this.children.get(name);
    if (existing?.ready) return;

    const directory = path.join(this.pluginRoot, name);
    const storage = path.join(this.pluginRoot, '.storage', name);
    mkdirSync(storage, { recursive: true });

    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      CLOUDBOX_PLUGIN_NAME: name,
      ...this.childEnv,
    };
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';

    if (!existsSync(directory)) throw new Error(`插件目录不存在：${directory}`);
    const child = fork(this.childScript, [directory, storage], {
      cwd: directory,
      env,
      execPath: this.execPath,
      serialization: 'advanced',
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });

    const state: ChildState = { child, ready: false, pending: new Map(), wsPending: new Map(), logs: [] };
    this.children.set(name, state);

    child.stdout?.on('data', (data) => this.appendPluginLog(state, name, data, false));
    child.stderr?.on('data', (data) => this.appendPluginLog(state, name, data, true));

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('插件启动超时')), this.startTimeoutMs);
      const cleanup = () => {
        clearTimeout(timeout);
        child.off('message', onMessage);
        child.off('exit', onExit);
        child.off('error', onError);
      };
      const onMessage = (message: any) => {
        if (message?.type === 'ready') {
          state.ready = true;
          cleanup();
          resolve();
        } else if (message?.type === 'fatal') {
          cleanup();
          reject(new Error(message.message ?? '插件启动失败'));
        } else if (message?.type === 'context-request') {
          void this.handleContext(name, state, message);
        } else if (message?.type === 'log') {
          const line = `[plugin:${name}:${message.level}] ${(message.args ?? []).join(' ')}`;
          if (message.level === 'error') console.error(line);
          else console.log(line);
        }
      };
      const onError = (error: Error) => {
        cleanup();
        this.children.delete(name);
        reject(error);
      };
      const onExit = (code: number | null) => {
        cleanup();
        this.children.delete(name);
        reject(new Error(`插件进程退出（${code ?? 'unknown'}）`));
      };
      child.on('error', onError);
      child.on('message', onMessage);
      child.once('exit', onExit);
    }).catch(async (error: Error) => {
      await this.stop(name).catch(() => {});
      throw error;
    });

    child.on('message', (message: any) => {
      if (message?.type === 'context-request') {
        void this.handleContext(name, state, message);
        return;
      }
      if (message?.type === 'ai-tool-result') {
        const pending = state.pending.get(message.id);
        if (pending) {
          state.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.ok) pending.resolve({ status: 200, headers: {}, body: message.result ?? null });
          else pending.reject(new Error(message.error ?? '插件 AI 工具执行失败'));
        }
        return;
      }
      if (message?.type === 'ws-authorize-result') {
        const pending = state.wsPending.get(message.id);
        if (pending) {
          state.wsPending.delete(message.id);
          clearTimeout(pending.timer);
          pending.resolve({
            ok: message.ok === true,
            status: Number.isInteger(message.status) ? message.status : (message.ok === true ? 101 : 403),
            code: typeof message.code === 'string' ? message.code : (message.ok === true ? '' : 'PLUGIN_WEBSOCKET_DENIED'),
            message: typeof message.message === 'string' ? message.message : (message.ok === true ? '' : '插件拒绝 WebSocket 连接'),
          });
        }
        return;
      }
      if (message?.type === 'ws-send') {
        this.wsTransport?.sendToClient(
          name,
          String(message.id ?? ''),
          typeof message.data === 'string' ? message.data : '',
          message.isBinary === true,
        );
        return;
      }
      if (message?.type === 'ws-close') {
        this.wsTransport?.closeClient(
          name,
          String(message.id ?? ''),
          Number.isInteger(message.code) ? message.code : 1000,
          typeof message.reason === 'string' ? message.reason : '',
        );
        return;
      }
      if (message?.type !== 'http-response') return;
      const pending = state.pending.get(message.id);
      if (!pending) return;
      state.pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve({
        status: Number(message.status) || 500,
        headers: message.headers ?? {},
        body: message.body ?? null,
      });
    });
    child.once('exit', () => {
      for (const pending of state.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('插件进程已退出'));
      }
      state.pending.clear();
      for (const pending of state.wsPending.values()) {
        clearTimeout(pending.timer);
        pending.resolve({ ok: false, status: 503, code: 'PLUGIN_NOT_RUNNING', message: '插件进程已退出' });
      }
      state.wsPending.clear();
      this.wsTransport?.closePlugin(name, 1011, 'PLUGIN_EXITED');
      this.children.delete(name);
    });
  }

  async stop(name: string): Promise<void> {
    this.uiSlots.delete(name);
    this.promptInjections.delete(name);
    for (const [toolName, tool] of this.aiTools) if (tool.plugin === name) this.aiTools.delete(toolName);
    const state = this.children.get(name);
    if (!state) return;
    this.children.delete(name);
    this.wsTransport?.closePlugin(name, 1001, 'PLUGIN_STOPPED');
    for (const pending of state.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('插件已停止'));
    }
    state.pending.clear();
    for (const pending of state.wsPending.values()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, status: 503, code: 'PLUGIN_NOT_RUNNING', message: '插件已停止' });
    }
    state.wsPending.clear();
    state.child.send({ type: 'shutdown' });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        state.child.kill();
        resolve();
      }, 1_000);
      state.child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.children.keys()].map((name) => this.stop(name)));
  }

  async startAll(): Promise<void> {
    this.scanInstalled();
    for (const record of this.plugins.list()) {
      if (!record.enabled) continue;
      await this.start(record.name).catch((error: unknown) => {
        console.error(`[plugin:${record.name}] 自动启动失败`, error);
      });
    }
  }

  async uninstall(name: string): Promise<PluginStatus[]> {
    const record = this.plugins.get(name);
    if (record === null) throw new Error('插件不存在');
    await this.stop(name);
    const target = path.join(this.pluginRoot, name);
    if (existsSync(target)) await rm(target, { recursive: true, force: true });
    this.plugins.remove(name);
    return this.list();
  }

  private async handleContext(name: string, state: ChildState, message: any): Promise<void> {
    const id = String(message.id ?? '');
    try {
      const method = String(message.method ?? '');
      const args = Array.isArray(message.args) ? message.args : [];
      const requireScope = (scope: string): void => {
        if (!this.hasScope(name, scope)) throw new Error(`插件缺少权限：${scope}`);
      };
      let result: unknown;
      switch (method) {
        case 'system.getStats': result = this.requireHost().getSystemStats(); break;
        case 'appearance.get': result = this.requireHost().getAppearance(); break;
        case 'appearance.update': {
          requireScope('appearance.write');
          const input = args[0];
          if (input === null || typeof input !== 'object' || Array.isArray(input)) {
            throw new Error('appearance.update 参数必须是对象');
          }
          result = await this.requireHost().updateAppearance(name, input);
          break;
        }
        case 'appearance.applyPreset': {
          requireScope('appearance.write');
          result = await this.requireHost().applyAppearancePreset(name);
          break;
        }
        case 'appearance.reset': {
          requireScope('appearance.write');
          result = await this.requireHost().resetAppearance(name);
          break;
        }
        case 'appearance.importAsset': {
          requireScope('appearance.write');
          const kind = args[0];
          const fileName = args[1];
          const encoded = args[2];
          if (typeof kind !== 'string' || typeof fileName !== 'string' || typeof encoded !== 'string') {
            throw new Error('appearance.importAsset 参数不合法');
          }
          if (encoded.length === 0) throw new Error('素材内容不能为空');
          if (encoded.length > MAX_PLUGIN_APPEARANCE_ASSET_BASE64) throw new Error('素材内容过大');
          const bytes = Buffer.from(encoded, 'base64');
          if (bytes.length === 0) throw new Error('素材内容不能为空');
          result = await this.requireHost().importAppearanceAsset(name, kind, fileName, bytes);
          break;
        }
        case 'appearance.removeAsset': {
          requireScope('appearance.write');
          const kind = args[0];
          if (typeof kind !== 'string') throw new Error('appearance.removeAsset 参数不合法');
          result = await this.requireHost().removeAppearanceAsset(name, kind);
          break;
        }
        case 'system.getOverview': {
          const input = args[0] as { date?: unknown } | undefined;
          if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input))) {
            throw new Error('system.getOverview 参数不合法');
          }
          let date: string | undefined;
          if (input?.date !== undefined) {
            if (typeof input.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
              throw new Error('date 格式应为 YYYY-MM-DD');
            }
            date = input.date;
          }
          result = this.requireHost().getSystemOverview(date);
          break;
        }
        case 'security.getBannedList': result = this.requireHost().getBannedList(); break;
        case 'secrets.encrypt': {
          const plaintext = args[0];
          if (typeof plaintext !== 'string' || plaintext.length === 0) throw new Error('secrets.encrypt 需要非空字符串');
          if (Buffer.byteLength(plaintext, 'utf8') > 64 * 1024) throw new Error('secrets.encrypt 内容过大');
          result = this.requireHost().encryptSecret(plaintext);
          break;
        }
        case 'secrets.decrypt': {
          const ciphertext = args[0];
          if (typeof ciphertext !== 'string' || ciphertext.length === 0) throw new Error('secrets.decrypt 需要非空字符串');
          if (ciphertext.length > 128 * 1024) throw new Error('secrets.decrypt 内容过大');
          result = this.requireHost().decryptSecret(ciphertext);
          break;
        }
        case 'audit.record': {
          const input = args[0];
          if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('audit.record 需要事件对象');
          const raw = input as Record<string, unknown>;
          const action = typeof raw.action === 'string' ? raw.action.trim() : '';
          if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(action)) throw new Error('audit.record 的 action 不合法');
          const actorType = typeof raw.actorType === 'string' && PLUGIN_AUDIT_ACTOR_TYPES.has(raw.actorType)
            ? raw.actorType
            : 'system';
          const resultName = typeof raw.result === 'string' && PLUGIN_AUDIT_RESULTS.has(raw.result)
            ? raw.result
            : 'success';
          result = this.requireHost().recordPluginAudit(name, {
            actorType,
            actorId: Number.isSafeInteger(raw.actorId) && (raw.actorId as number) > 0 ? raw.actorId : null,
            action,
            result: resultName,
            targetType: optionalString(raw.targetType, 80),
            targetId: optionalString(raw.targetId, 200),
            targetPath: optionalString(raw.targetPath, 500),
            ip: optionalString(raw.ip, 128),
            userAgent: optionalString(raw.userAgent, 500),
            requestId: optionalString(raw.requestId, 120),
            detail: sanitizePluginAuditDetail(raw.detail),
          });
          break;
        }
        case 'audit.list': {
          const input = args[0] as { limit?: unknown; offset?: unknown } | undefined;
          if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input))) {
            throw new Error('audit.list 参数不合法');
          }
          const limit = input?.limit === undefined ? 100 : Number(input.limit);
          const offset = input?.offset === undefined ? 0 : Number(input.offset);
          if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error('audit.list limit 必须是 1 到 500');
          if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('audit.list offset 不合法');
          result = this.requireHost().listPluginAudit(name, { limit, offset });
          break;
        }
        case 'ui.resolveToken': {
          const token = String(args[0] ?? '');
          const entry = this.uiTokens.get(token);
          if (!entry || entry.expiresAt <= Date.now() || entry.plugin !== name) {
            result = null;
          } else {
            result = this.requireHost().getUser(entry.userId);
          }
          break;
        }
        case 'settings.get': {
          const key = normalizePluginSettingKey(args[0]);
          assertPluginSetting(key);
          result = this.requireHost().getSetting(key);
          break;
        }
        case 'settings.set': {
          const key = normalizePluginSettingKey(args[0]);
          assertPluginSettingWrite(key, args[1]);
          result = this.requireHost().setSetting(key, args[1]);
          break;
        }
        case 'user.getInfo': result = this.requireHost().getUser(Number(args[0])); break;
        case 'user.updateQuota': result = this.requireHost().updateQuota(Number(args[0]), args[1] === null ? null : Number(args[1])); break;
        case 'user.getMeta': result = this.requireHost().getMeta(Number(args[0]), String(args[1] ?? '')); break;
        case 'user.setMeta': result = this.requireHost().setMeta(Number(args[0]), String(args[1] ?? ''), args[2]); break;
        case 'file.read': result = await this.requireHost().fileRead(Number(args[0]), String(args[1] ?? '')); break;
        case 'file.write': result = await this.requireHost().fileWrite(Number(args[0]), String(args[1] ?? ''), String(args[2] ?? '')); break;
        case 'file.list': result = await this.requireHost().fileList(Number(args[0]), String(args[1] ?? '')); break;
        case 'file.getUrl': result = await this.requireHost().fileGetUrl(Number(args[0]), String(args[1] ?? '')); break;
        case 'file.inspect': {
          result = await this.requireHost().fileInspect(Number(args[0]), String(args[1] ?? ''));
          break;
        }
        case 'file.copyShared': {
          const sourceUserId = Number(args[0]);
          const sourcePath = args[1];
          const targetUserId = Number(args[2]);
          const targetDir = args[3];
          const targetName = args[4];
          const maxBytes = Number(args[5]);
          if (!Number.isSafeInteger(sourceUserId) || sourceUserId <= 0
            || !Number.isSafeInteger(targetUserId) || targetUserId <= 0
            || typeof sourcePath !== 'string' || typeof targetDir !== 'string'
            || typeof targetName !== 'string' || targetName === ''
            || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
            throw new Error('file.copyShared 参数不合法');
          }
          result = await this.requireHost().fileCopyShared(
            sourceUserId, sourcePath, targetUserId, targetDir, targetName, maxBytes,
          );
          break;
        }
        case 'traffic.report': {
          requireScope('traffic.report');
          const input = args[0] as {
            uploadedBytes?: unknown;
            downloadedBytes?: unknown;
            internalUploadedBytes?: unknown;
            internalDownloadedBytes?: unknown;
          } | undefined;
          const uploaded = input?.uploadedBytes === undefined ? 0 : Number(input.uploadedBytes);
          const downloaded = input?.downloadedBytes === undefined ? 0 : Number(input.downloadedBytes);
          const internalUploaded = input?.internalUploadedBytes === undefined ? 0 : Number(input.internalUploadedBytes);
          const internalDownloaded = input?.internalDownloadedBytes === undefined ? 0 : Number(input.internalDownloadedBytes);
          if (!Number.isFinite(uploaded) || !Number.isFinite(downloaded) || uploaded < 0 || downloaded < 0
            || uploaded > Number.MAX_SAFE_INTEGER || downloaded > Number.MAX_SAFE_INTEGER) {
            throw new Error('traffic.report 字节数不合法');
          }
          if (!Number.isFinite(internalUploaded) || !Number.isFinite(internalDownloaded)
            || internalUploaded < 0 || internalDownloaded < 0
            || internalUploaded > Number.MAX_SAFE_INTEGER || internalDownloaded > Number.MAX_SAFE_INTEGER) {
            throw new Error('traffic.report 内网字节数不合法');
          }
          if (internalUploaded > uploaded || internalDownloaded > downloaded) {
            throw new Error('traffic.report 内网字节数不能超过总字节数');
          }
          result = this.requireHost().trafficReport(uploaded, downloaded, internalUploaded, internalDownloaded);
          break;
        }
        case 'file.preparePreview': {
          requireScope('file.preview');
          const userId = Number(args[0]);
          const filePath = String(args[1] ?? '');
          const prepared = await this.requireHost().filePreparePreview(userId, filePath) as {
            absolutePath: string; name: string; size: number;
          };
          if (prepared.size > 16 * 1024 ** 3) throw new Error('文件过大，无法预览（上限 16 GB）');
          const storage = path.join(this.pluginRoot, '.storage', name);
          const directory = path.join(storage, 'preview-materials');
          await mkdir(directory, { recursive: true });
          const extension = path.extname(prepared.name).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 16);
          const relative = `preview-materials/${randomBytes(16).toString('hex')}${extension || '.bin'}`;
          const destination = path.join(storage, ...relative.split('/'));
          try {
            await link(prepared.absolutePath, destination);
          } catch {
            await copyFile(prepared.absolutePath, destination);
          }
          result = { path: relative, size: prepared.size, name: prepared.name };
          break;
        }
        case 'download.list':
          requireScope('download.read');
          result = this.requireHost().downloadList(args[0] === undefined ? undefined : Number(args[0]));
          break;
        case 'download.getPeers':
          requireScope('download.read');
          result = await this.requireHost().downloadPeers(String(args[0] ?? ''));
          break;
        case 'download.create':
          requireScope('download.write');
          result = await this.requireHost().downloadCreate(Number(args[0]), String(args[1] ?? ''), String(args[2] ?? ''));
          break;
        case 'download.pause':
          requireScope('download.write');
          result = this.requireHost().downloadPause(String(args[0] ?? ''));
          break;
        case 'download.cancel':
          requireScope('download.write');
          result = this.requireHost().downloadCancel(String(args[0] ?? ''));
          break;
        case 'frp.status': result = this.requireFrp().status(); break;
        case 'frp.start': result = await this.requireFrp().start(); break;
        case 'frp.stop': result = await this.requireFrp().stop(); break;
        case 'frp.restart': result = await this.requireFrp().restart(); break;
        case 'ui.register': {
          const slot = args[0] as Partial<PluginUiSlot> | undefined;
          if (!slot || typeof slot.id !== 'string' || slot.id.length > 64 || typeof slot.title !== 'string' || !slot.title.trim()) throw new Error('invalid ui slot');
          const position = slot.position === 'bottom-left' || slot.position === 'sidebar' ? slot.position : 'bottom-right';
          const list = this.uiSlots.get(name) ?? [];
          if (!list.some((entry) => entry.id === slot.id)) list.push({ id: slot.id, title: slot.title.slice(0, 80), icon: String(slot.icon ?? 'sparkles').slice(0, 40), position, plugin: name });
          this.uiSlots.set(name, list);
          result = true;
          break;
        }
        case 'ai.registerTool': {
          const tool = args[0] as Partial<PluginAiTool> | undefined;
          if (!tool || typeof tool.name !== 'string' || !/^[a-zA-Z0-9_-]{2,64}$/.test(tool.name) || typeof tool.description !== 'string' || typeof tool.parameters !== 'object' || tool.parameters === null) throw new Error('invalid AI tool');
          this.aiTools.set(tool.name, { name: tool.name, description: tool.description.slice(0, 500), parameters: tool.parameters as Record<string, unknown>, plugin: name });
          result = true;
          break;
        }
        case 'ai.injectPrompt': {
          const text = String(args[0] ?? '').slice(0, 8_000);
          if (text.trim() !== '') this.promptInjections.set(name, text);
          result = true;
          break;
        }
        default: throw new Error(`不允许的插件能力：${method}`);
      }
      state.child.send({ type: 'context-response', id, ok: true, result });
    } catch (error) {
      state.child.send({ type: 'context-response', id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private requireHost(): PluginHost {
    if (this.host === null) throw new Error('插件宿主未初始化');
    return this.host;
  }

  private requireFrp(): PluginFrpController {
    if (this.frpController === null) throw new Error('FRP 控制能力未初始化');
    return this.frpController;
  }

  getUiSlots(userId: number): Array<PluginUiSlot & { iframeUrl: string; token: string }> {
    this.scanInstalled();
    const now = Date.now();
    for (const [token, entry] of this.uiTokens) if (entry.expiresAt <= now) this.uiTokens.delete(token);
    const result: Array<PluginUiSlot & { iframeUrl: string; token: string }> = [];
    for (const record of this.plugins.list()) {
      if (!record.enabled) continue;
      for (const slot of this.uiSlots.get(record.name) ?? []) {
        const token = randomBytes(24).toString('hex');
        this.uiTokens.set(token, { plugin: record.name, userId, expiresAt: now + 24 * 60 * 60_000 });
        result.push({ ...slot, iframeUrl: `/plugin-web/${record.name}/ui/index.html`, token });
      }
    }
    return result;
  }

  getUiAsset(name: string, relative: string): string | null {
    if (!NAME_PATTERN.test(name)) return null;
    this.scanInstalled();
    const record = this.plugins.get(name);
    if (record === null) return null;
    // Plugins that expose a live Web entry can opt into refusing all UI assets
    // while disabled. Legacy static helper UIs keep their previous behavior.
    if (record.enabled !== true) {
      let requiresEnabled = false;
      try {
        requiresEnabled = (JSON.parse(record.manifestJson) as PluginManifest).webUiRequiresEnabled === true;
      } catch {
        requiresEnabled = true;
      }
      if (requiresEnabled) return null;
    }
    const base = path.join(this.pluginRoot, name, 'web-ui');
    const target = path.resolve(base, safeRelativePath(relative));
    if (path.relative(base, target).startsWith('..') || !existsSync(target)) return null;
    return target;
  }

  getAiTools(): PluginAiTool[] { return [...this.aiTools.values()]; }
  getPromptInjections(): string[] { return [...this.promptInjections.values()]; }

  async proxy(name: string, request: PluginRequest): Promise<PluginResponse | null> {
    const state = this.children.get(name);
    if (!state?.ready || !state.child.connected) return null;
    const id = `${Date.now()}-${this.sequence++}`;
    return new Promise<PluginResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pending.delete(id);
        reject(new Error('插件请求超时'));
      }, this.requestTimeoutMs);
      state.pending.set(id, { resolve, reject, timer });
      state.child.send({ type: 'http', id, request });
    });
  }

  /** Route an administrator-authenticated request to the plugin's admin API. */
  async proxyAdmin(
    name: string,
    request: {
      method: string;
      path: string;
      body: unknown;
      admin: { id: number; username: string };
      ip?: string | null;
    },
  ): Promise<PluginResponse | null> {
    const queryIndex = request.path.indexOf('?');
    const pathOnly = queryIndex >= 0 ? request.path.slice(0, queryIndex) : request.path;
    if (!pathOnly.startsWith('/') || pathOnly.length > 2_000 || /[\r\n]/.test(pathOnly)) {
      throw new Error('插件管理接口路径不合法');
    }
    const query: Record<string, string> = {};
    if (queryIndex >= 0) {
      for (const [key, value] of new URLSearchParams(request.path.slice(queryIndex + 1))) {
        if (key.length <= 100 && value.length <= 2_000) query[key] = value;
      }
    }
    return this.proxy(name, {
      method: request.method.toUpperCase(),
      path: pathOnly,
      query,
      headers: { 'content-type': 'application/json' },
      body: request.body ?? null,
      user: { id: request.admin.id, username: request.admin.username, role: 'admin' },
      ip: request.ip ?? null,
      admin: true,
    });
  }

  /** A plugin can accept WebSocket upgrades only while enabled and running. */
  isRunning(name: string): boolean {
    const record = this.plugins.get(name);
    const state = this.children.get(name);
    return record?.enabled === true && state?.ready === true && state.child.connected;
  }

  async authorizeWebSocket(name: string, path: string, meta: PluginWebSocketMeta, timeoutMs = 5_000): Promise<WebSocketAuthorization> {
    const state = this.children.get(name);
    if (!this.isRunning(name) || !state) {
      return { ok: false, status: 503, code: 'PLUGIN_NOT_RUNNING', message: '插件未启用或未运行' };
    }
    const id = `ws-${Date.now()}-${this.sequence++}`;
    return new Promise<WebSocketAuthorization>((resolve) => {
      const timer = setTimeout(() => {
        state.wsPending.delete(id);
        resolve({ ok: false, status: 504, code: 'PLUGIN_WEBSOCKET_AUTH_TIMEOUT', message: '插件 WebSocket 授权超时' });
      }, timeoutMs);
      state.wsPending.set(id, { resolve, timer });
      try {
        state.child.send({ type: 'ws-authorize', id, path, meta });
      } catch {
        clearTimeout(timer);
        state.wsPending.delete(id);
        resolve({ ok: false, status: 503, code: 'PLUGIN_NOT_RUNNING', message: '插件未运行' });
      }
    });
  }

  openWebSocket(name: string, id: string, path: string, meta: PluginWebSocketMeta): boolean {
    const state = this.children.get(name);
    if (!this.isRunning(name) || !state) return false;
    try {
      state.child.send({ type: 'ws-open', id, path, meta });
      return true;
    } catch {
      return false;
    }
  }

  sendWebSocketMessage(name: string, id: string, data: string, isBinary: boolean): void {
    const state = this.children.get(name);
    if (!this.isRunning(name) || !state) return;
    try {
      state.child.send({ type: 'ws-message', id, data, isBinary });
    } catch {
      // The bridge closes the socket when the child exits.
    }
  }

  closeWebSocket(name: string, id: string, code: number, reason: string): void {
    const state = this.children.get(name);
    if (!state?.child.connected) return;
    try {
      state.child.send({ type: 'ws-close', id, code, reason });
    } catch {
      // The child may already be shutting down.
    }
  }

  async callAiTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const tool = this.aiTools.get(name);
    if (!tool) throw new Error('插件 AI 工具不存在');
    const state = this.children.get(tool.plugin);
    if (!state?.ready || !state.child.connected) throw new Error('插件未运行');
    const id = `${Date.now()}-${this.sequence++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { state.pending.delete(id); reject(new Error('插件 AI 工具超时')); }, this.requestTimeoutMs);
      state.pending.set(id, { resolve: (response) => resolve(response.body), reject, timer });
      state.child.send({ type: 'ai-tool-call', id, name, args });
    });
  }

  /** Enabled plugin extension -> plugin name map, first enabled plugin wins. */
  previewers(): Record<string, string> {
    this.scanInstalled();
    const result: Record<string, string> = {};
    for (const record of this.plugins.list()) {
      if (!record.enabled) continue;
      for (const extension of this.status(record).previews) {
        if (!(extension in result)) result[extension] = record.name;
      }
    }
    return result;
  }

  /** Whether a preview extension is binary for the selected plugin. */
  isBinaryPreview(name: string, extension: string): boolean {
    this.scanInstalled();
    const record = this.plugins.get(name);
    if (!record || !record.enabled) return false;
    try {
      const manifest = JSON.parse(record.manifestJson) as PluginManifest;
      return normalizePreviews(manifest.binaryPreviews).includes(extension.toLowerCase());
    } catch {
      return false;
    }
  }

  /** Resolve a relative file inside a plugin's private storage only. */
  resolveStoragePath(name: string, relative: string): string | null {
    if (!NAME_PATTERN.test(name)) return null;
    let rel: string;
    try {
      rel = safeRelativePath(relative);
    } catch {
      return null;
    }
    if (rel === '') return null;
    const base = path.join(this.pluginRoot, '.storage', name);
    const target = path.resolve(base, rel);
    const check = path.relative(base, target);
    if (check.startsWith('..') || path.isAbsolute(check)) return null;
    return target;
  }

  /** Clean short-lived preview materials and rendered files during cache clears. */
  async cleanupPreviewCache(maxAgeMs = 60 * 60_000): Promise<number> {
    const cutoff = Date.now() - Math.max(0, maxAgeMs);
    const storageRoot = path.join(this.pluginRoot, '.storage');
    let removed = 0;
    for (const plugin of await readdir(storageRoot, { withFileTypes: true }).catch(() => [])) {
      if (!plugin.isDirectory()) continue;
      for (const folder of ['preview-materials', 'previews']) {
        const directory = path.join(storageRoot, plugin.name, folder);
        for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
          if (!entry.isFile()) continue;
          const target = path.join(directory, entry.name);
          try {
            const info = await stat(target);
            if (info.mtimeMs < cutoff) {
              await rm(target, { force: true });
              removed += 1;
            }
          } catch {
            // A cache entry can disappear between readdir and stat.
          }
        }
      }
    }
    return removed;
  }

  getThemeCss(): string {
    this.scanInstalled();
    return this.plugins
      .list()
      .filter((record) => record.enabled)
      .map((record) => path.join(this.pluginRoot, record.name, 'web-theme.css'))
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
  }

  getWebOverride(user: { id: number; username: string; role: string } | null = null): { name: string; html: string } | null {
    this.scanInstalled();
    for (const record of this.plugins.list()) {
      if (!record.enabled || !record.allowWebOverride) continue;
      const file = path.join(this.pluginRoot, record.name, 'web-override', 'index.html');
      if (!existsSync(file)) continue;
      const token = randomBytes(24).toString('hex');
      if (user !== null) this.uiTokens.set(token, { plugin: record.name, userId: user.id, expiresAt: Date.now() + 10 * 60_000 });
      const source = `/plugin-web/${record.name}/web-override/index.html`;
      const appearance = (this.host?.getAppearance() as PublicPersonalization | undefined) ?? {
        enabled: true,
        accentColor: '',
        accentColorDark: '',
        accentColorLight: '',
        accentColorAuto: false,
        opacity: 1,
        opacitySecondary: 1,
        uiColorDark: '',
        uiColorLight: '',
        uiColorAuto: false,
        gradients: { ...DEFAULT_GRADIENT_SETTINGS },
        maskEnabled: false,
        maskOpacity: 0.35,
        maskBlur: 8,
        backgroundDark: null,
        backgroundLight: null,
        font: null,
      };
      const scriptValue = (value: unknown): string =>
        JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
      const init = scriptValue({ token, user });
      const appearanceJson = scriptValue(appearance);
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0f172a}iframe{display:block;width:100%;height:100%;border:0}</style></head><body><iframe id="plugin-override" sandbox="allow-scripts allow-forms" src="${source}" title="${record.name}"></iframe><script>
(function () {
  var frame = document.getElementById('plugin-override');
  var init = ${init};
  var current = ${appearanceJson};
  var last = '';
  function preference() {
    try {
      var value = localStorage.getItem('cloudbox-theme');
      if (value === 'light' || value === 'dark' || value === 'system') return value;
    } catch (error) {}
    return 'system';
  }
  function theme() {
    var value = preference();
    if (value === 'dark' || value === 'light') return value;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function snapshot() {
    return Object.assign({}, current, { theme: theme(), themePreference: preference() });
  }
  function post(type, force) {
    if (!frame || !frame.contentWindow) return;
    var serialized = JSON.stringify(snapshot());
    if (!force && serialized === last) return;
    last = serialized;
    var message = { type: type, appearance: JSON.parse(serialized) };
    if (type === 'cloudbox:init') {
      message.token = init.token;
      message.user = init.user;
    }
    frame.contentWindow.postMessage(message, '*');
  }
  frame.addEventListener('load', function () { last = ''; post('cloudbox:init', true); });
  window.addEventListener('storage', function (event) {
    if (event.key === 'cloudbox-theme') post('cloudbox:appearance', false);
  });
  if (window.matchMedia) {
    var media = window.matchMedia('(prefers-color-scheme: dark)');
    if (media.addEventListener) media.addEventListener('change', function () { post('cloudbox:appearance', false); });
  }
  window.setInterval(function () {
    fetch('/api/public/personalization', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (response) { return response.ok ? response.json() : Promise.reject(new Error('load failed')); })
      .then(function (next) { current = next; post('cloudbox:appearance', false); })
      .catch(function () {});
  }, 10000);
})();
</script></body></html>`;
      return { name: record.name, html };
    }
    return null;
  }

  getWebOverrideAsset(name: string, relative: string): string | null {
    if (!NAME_PATTERN.test(name)) return null;
    const base = path.join(this.pluginRoot, name, 'web-override');
    let rel = safeRelativePath(relative);
    if (rel.startsWith('web-override/')) rel = rel.slice('web-override/'.length);
    const target = path.resolve(base, rel);
    if (path.relative(base, target).startsWith('..')) return null;
    return existsSync(target) ? target : null;
  }

  getAdminUiPath(name: string, relative = 'index.html'): string | null {
    if (!NAME_PATTERN.test(name)) return null;
    const base = path.join(this.pluginRoot, name, 'admin-ui');
    const target = path.resolve(base, safeRelativePath(relative));
    if (path.relative(base, target).startsWith('..') || !existsSync(target)) return null;
    return target;
  }

  async disableWebOverrideForUninstalled(): Promise<void> {
    // 预留：插件被外部删除时清理状态
  }
}
