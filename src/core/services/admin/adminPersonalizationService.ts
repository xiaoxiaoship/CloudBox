import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { CoreServices } from '../../container.ts';
import {
  DEFAULT_GRADIENT_SETTINGS,
  type AdminPersonalization,
  type AdminPersonalizationAsset,
  type AdminPersonalizationKind,
  type AdminPersonalizationUpdate,
  type GradientSettings,
  type PublicPersonalization,
  type PublicPersonalizationAsset,
} from '../../../shared/ipcTypes.ts';

const ACCENT_PATTERN = /^#[0-9a-fA-F]{6}$/;
const OPACITY_MIN = 0.4;
const OPACITY_MAX = 1;

type GradientColorField = 'colorDark' | 'colorLight';
type GradientSettingKey = `adminPersonalization.gradients.${GradientColorField}`;

const GRADIENT_FIELDS: ReadonlyArray<readonly [GradientColorField, GradientSettingKey, string]> = [
  ['colorDark', 'adminPersonalization.gradients.colorDark', '深色模式渐变对应色'],
  ['colorLight', 'adminPersonalization.gradients.colorLight', '浅色模式渐变对应色'],
];

const KIND_KEYS: Record<AdminPersonalizationKind, 'adminPersonalization.backgroundDark' | 'adminPersonalization.backgroundLight' | 'adminPersonalization.font'> = {
  'background-dark': 'adminPersonalization.backgroundDark',
  'background-light': 'adminPersonalization.backgroundLight',
  font: 'adminPersonalization.font',
};

function findPersonalizationPresetDirectory(): string | null {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    process.env.CLOUDBOX_PERSONALIZATION_PRESET_DIR,
    path.join(process.cwd(), 'resources', 'personalization-preset'),
    path.join(path.dirname(process.execPath), 'resources', 'personalization-preset'),
    ...(process.argv[1]
      ? [path.resolve(path.dirname(process.argv[1]), '..', '..', 'resources', 'personalization-preset')]
      : []),
    ...(resourcesPath
      ? [
          path.join(resourcesPath, 'app.asar', 'resources', 'personalization-preset'),
          path.join(resourcesPath, 'resources', 'personalization-preset'),
        ]
      : []),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(path.join(candidate, 'settings.json'))) return candidate;
  }
  return null;
}

/** Only these core services are needed; keeps the service cheap to create for plugin bridges. */
type AdminPersonalizationDeps = Pick<CoreServices, 'dataDir' | 'settings' | 'audit' | 'events'>;

export class AdminPersonalizationError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(message: string, code = 'ADMIN_PERSONALIZATION_ERROR', httpStatus = 400) {
    super(message);
    this.name = 'AdminPersonalizationError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

interface StoredAsset {
  file: string;
  name: string;
  mimeType: string;
  size: number;
  updatedAt: number;
}

interface AssetType {
  ext: string;
  mimeType: string;
  label: string;
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}

function isBackgroundKind(kind: AdminPersonalizationKind): boolean {
  return kind === 'background-dark' || kind === 'background-light';
}

function assetType(kind: AdminPersonalizationKind, bytes: Uint8Array): AssetType | null {
  if (isBackgroundKind(kind)) {
    if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
      return { ext: 'png', mimeType: 'image/png', label: 'PNG' };
    }
    if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
      return { ext: 'jpg', mimeType: 'image/jpeg', label: 'JPEG' };
    }
    if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
      return { ext: 'gif', mimeType: 'image/gif', label: 'GIF' };
    }
    if (bytes.length >= 12 && startsWith(bytes, [0x52, 0x49, 0x46, 0x46])
      && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
      return { ext: 'webp', mimeType: 'image/webp', label: 'WebP' };
    }
    return null;
  }
  if (startsWith(bytes, [0x77, 0x4f, 0x46, 0x32])) return { ext: 'woff2', mimeType: 'font/woff2', label: 'WOFF2' };
  if (startsWith(bytes, [0x77, 0x4f, 0x46, 0x46])) return { ext: 'woff', mimeType: 'font/woff', label: 'WOFF' };
  if (startsWith(bytes, [0x4f, 0x54, 0x54, 0x4f])) return { ext: 'otf', mimeType: 'font/otf', label: 'OTF' };
  if (startsWith(bytes, [0x00, 0x01, 0x00, 0x00]) || startsWith(bytes, [0x74, 0x72, 0x75, 0x65])) {
    return { ext: 'ttf', mimeType: 'font/ttf', label: 'TTF' };
  }
  return null;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function parseStoredAsset(raw: string): StoredAsset | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAsset>;
    if (typeof parsed.file !== 'string' || path.basename(parsed.file) !== parsed.file) return null;
    if (typeof parsed.name !== 'string' || typeof parsed.mimeType !== 'string') return null;
    if (typeof parsed.size !== 'number' || !Number.isFinite(parsed.size) || parsed.size < 0) return null;
    if (typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) return null;
    return {
      file: parsed.file,
      name: parsed.name,
      mimeType: parsed.mimeType,
      size: parsed.size,
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

export class AdminPersonalizationService {
  private readonly services: AdminPersonalizationDeps;
  private readonly directory: string;

  constructor(services: AdminPersonalizationDeps) {
    this.services = services;
    this.directory = path.join(services.dataDir, 'admin-personalization');
  }

  /** Resolve split accent colours and migrate the legacy single accent on read. */
  private accentColors(): { dark: string; light: string } {
    const legacyRaw = this.services.settings.get('adminPersonalization.accentColor');
    const legacy = ACCENT_PATTERN.test(legacyRaw) ? legacyRaw : '';
    const darkRaw = this.services.settings.get('adminPersonalization.accentColorDark');
    const lightRaw = this.services.settings.get('adminPersonalization.accentColorLight');
    return {
      dark: ACCENT_PATTERN.test(darkRaw) ? darkRaw : legacy,
      light: ACCENT_PATTERN.test(lightRaw) ? lightRaw : legacy,
    };
  }

  private gradientSettings(): GradientSettings {
    const gradients: GradientSettings = {
      ...DEFAULT_GRADIENT_SETTINGS,
      auto: this.services.settings.get('adminPersonalization.gradients.auto'),
    };
    for (const [field, settingKey] of GRADIENT_FIELDS) {
      const value = this.services.settings.get(settingKey);
      gradients[field] = ACCENT_PATTERN.test(value) ? value : '';
    }
    return gradients;
  }

  private presetGradientSettings(value: unknown): GradientSettings {
    const gradients: GradientSettings = { ...DEFAULT_GRADIENT_SETTINGS };
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return gradients;
    const raw = value as Record<string, unknown>;
    gradients.auto = raw.auto === true;
    for (const [field] of GRADIENT_FIELDS) {
      const fieldValue = raw[field];
      if (typeof fieldValue === 'string') gradients[field] = fieldValue;
    }
    return gradients;
  }

  get(): AdminPersonalization {
    const enabled = this.services.settings.get('adminPersonalization.enabled');
    const accentColors = this.accentColors();
    const opacityValue = this.services.settings.get('adminPersonalization.opacity');
    const opacity = Number.isFinite(opacityValue)
      ? Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, opacityValue))
      : 1;
    const secondaryValue = this.services.settings.get('adminPersonalization.opacitySecondary');
    const opacitySecondary = Number.isFinite(secondaryValue)
      ? Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, secondaryValue))
      : 1;
    const uiColorDark = this.services.settings.get('adminPersonalization.uiColorDark');
    const uiColorLight = this.services.settings.get('adminPersonalization.uiColorLight');
    const maskOpacityValue = this.services.settings.get('adminPersonalization.maskOpacity');
    const maskBlurValue = this.services.settings.get('adminPersonalization.maskBlur');
    return {
      enabled,
      accentColor: accentColors.dark || accentColors.light || '',
      accentColorDark: accentColors.dark,
      accentColorLight: accentColors.light,
      accentColorAuto: this.services.settings.get('adminPersonalization.accentColorAuto'),
      opacity,
      opacitySecondary,
      uiColorDark: ACCENT_PATTERN.test(uiColorDark) ? uiColorDark : '',
      uiColorLight: ACCENT_PATTERN.test(uiColorLight) ? uiColorLight : '',
      uiColorAuto: this.services.settings.get('adminPersonalization.uiColorAuto'),
      gradients: this.gradientSettings(),
      maskEnabled: this.services.settings.get('adminPersonalization.maskEnabled'),
      maskOpacity: Number.isFinite(maskOpacityValue) ? Math.min(1, Math.max(0, maskOpacityValue)) : 0.35,
      maskBlur: Number.isFinite(maskBlurValue) ? Math.min(40, Math.max(0, maskBlurValue)) : 8,
      backgroundDark: this.readAsset('background-dark'),
      backgroundLight: this.readAsset('background-light'),
      font: this.readAsset('font'),
    };
  }

  /** Small, cache-friendly view for the public Web (no data URLs). */
  getPublic(assetBase = '/api/public/personalization/asset'): PublicPersonalization {
    const enabled = this.services.settings.get('adminPersonalization.enabled');
    if (!enabled) {
      return {
        enabled: false,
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
    }
    const accentColors = this.accentColors();
    const opacityValue = this.services.settings.get('adminPersonalization.opacity');
    const opacity = Number.isFinite(opacityValue)
      ? Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, opacityValue))
      : 1;
    const secondaryValue = this.services.settings.get('adminPersonalization.opacitySecondary');
    const opacitySecondary = Number.isFinite(secondaryValue)
      ? Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, secondaryValue))
      : 1;
    const uiColorDark = this.services.settings.get('adminPersonalization.uiColorDark');
    const uiColorLight = this.services.settings.get('adminPersonalization.uiColorLight');
    const maskOpacityValue = this.services.settings.get('adminPersonalization.maskOpacity');
    const maskBlurValue = this.services.settings.get('adminPersonalization.maskBlur');
    const base = assetBase.replace(/\/+$/, '');
    return {
      enabled,
      accentColor: accentColors.dark || accentColors.light || '',
      accentColorDark: accentColors.dark,
      accentColorLight: accentColors.light,
      accentColorAuto: this.services.settings.get('adminPersonalization.accentColorAuto'),
      opacity,
      opacitySecondary,
      uiColorDark: ACCENT_PATTERN.test(uiColorDark) ? uiColorDark : '',
      uiColorLight: ACCENT_PATTERN.test(uiColorLight) ? uiColorLight : '',
      uiColorAuto: this.services.settings.get('adminPersonalization.uiColorAuto'),
      gradients: this.gradientSettings(),
      maskEnabled: this.services.settings.get('adminPersonalization.maskEnabled'),
      maskOpacity: Number.isFinite(maskOpacityValue) ? Math.min(1, Math.max(0, maskOpacityValue)) : 0.35,
      maskBlur: Number.isFinite(maskBlurValue) ? Math.min(40, Math.max(0, maskBlurValue)) : 8,
      backgroundDark: this.publicAsset('background-dark', base),
      backgroundLight: this.publicAsset('background-light', base),
      font: this.publicAsset('font', base),
    };
  }

  private notifyChanged(): void {
    this.services.events.emit('appearance.changed', { ...this.getPublic() });
  }

  private recordWriteAudit(
    operation: 'update' | 'reset' | 'asset.import' | 'asset.remove',
    actorId: number | null,
    pluginName: string | undefined,
    detail: Record<string, unknown>,
  ): void {
    this.services.audit.record({
      actorType: pluginName ? 'system' : 'admin',
      actorId: pluginName ? null : actorId,
      action: `${pluginName ? 'plugin' : 'admin'}.personalization.${operation}`,
      result: 'success',
      targetType: 'settings',
      detail: pluginName ? { ...detail, source: 'plugin', plugin: pluginName } : detail,
    });
  }

  readAssetBinary(kind: AdminPersonalizationKind): { mimeType: string; updatedAt: number; bytes: Buffer } | null {
    const stored = this.readStored(kind);
    if (stored === null) return null;
    try {
      const target = path.join(this.directory, stored.file);
      if (!existsSync(target)) return null;
      return { mimeType: stored.mimeType, updatedAt: stored.updatedAt, bytes: readFileSync(target) };
    } catch {
      return null;
    }
  }

  update(input: AdminPersonalizationUpdate, actorId: number | null, pluginName?: string): AdminPersonalization {
    let enabled = this.services.settings.get('adminPersonalization.enabled');
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') {
        throw new AdminPersonalizationError('个性化总开关必须是布尔值');
      }
      enabled = input.enabled;
    }
    const currentAccents = this.accentColors();
    let accentColorDark = currentAccents.dark;
    let accentColorLight = currentAccents.light;
    const hasSplitAccent = input.accentColorDark !== undefined || input.accentColorLight !== undefined;
    if (input.accentColorDark !== undefined) {
      if (typeof input.accentColorDark !== 'string') throw new AdminPersonalizationError('深色模式主题色必须是字符串');
      accentColorDark = input.accentColorDark.trim();
      if (accentColorDark !== '' && !ACCENT_PATTERN.test(accentColorDark)) {
        throw new AdminPersonalizationError('深色模式主题色必须是 #RRGGBB 格式或留空使用默认色');
      }
    }
    if (input.accentColorLight !== undefined) {
      if (typeof input.accentColorLight !== 'string') throw new AdminPersonalizationError('浅色模式主题色必须是字符串');
      accentColorLight = input.accentColorLight.trim();
      if (accentColorLight !== '' && !ACCENT_PATTERN.test(accentColorLight)) {
        throw new AdminPersonalizationError('浅色模式主题色必须是 #RRGGBB 格式或留空使用默认色');
      }
    }
    if (!hasSplitAccent && input.accentColor !== undefined) {
      if (typeof input.accentColor !== 'string') throw new AdminPersonalizationError('主题色必须是字符串');
      const legacyAccent = input.accentColor.trim();
      if (legacyAccent !== '' && !ACCENT_PATTERN.test(legacyAccent)) {
        throw new AdminPersonalizationError('主题色必须是 #RRGGBB 格式或留空使用默认色');
      }
      accentColorDark = legacyAccent;
      accentColorLight = legacyAccent;
    }
    const accentColor = accentColorDark || accentColorLight || '';
    let accentColorAuto = this.services.settings.get('adminPersonalization.accentColorAuto');
    if (input.accentColorAuto !== undefined) {
      if (typeof input.accentColorAuto !== 'boolean') throw new AdminPersonalizationError('主题色自动取色开关必须是布尔值');
      accentColorAuto = input.accentColorAuto;
    }
    if (typeof input.opacity !== 'number' || !Number.isFinite(input.opacity)) {
      throw new AdminPersonalizationError('界面不透明度必须是数字');
    }
    const opacity = Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, Math.round(input.opacity * 100) / 100));
    let opacitySecondary = this.services.settings.get('adminPersonalization.opacitySecondary');
    if (input.opacitySecondary !== undefined) {
      if (typeof input.opacitySecondary !== 'number' || !Number.isFinite(input.opacitySecondary)) {
        throw new AdminPersonalizationError('二级窗口不透明度必须是数字');
      }
      opacitySecondary = Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, Math.round(input.opacitySecondary * 100) / 100));
    }
    let uiColorDark = this.services.settings.get('adminPersonalization.uiColorDark');
    if (input.uiColorDark !== undefined) {
      if (typeof input.uiColorDark !== 'string') throw new AdminPersonalizationError('深色模式 UI 底色必须是字符串');
      uiColorDark = input.uiColorDark.trim();
      if (uiColorDark !== '' && !ACCENT_PATTERN.test(uiColorDark)) {
        throw new AdminPersonalizationError('深色模式 UI 底色必须是 #RRGGBB 格式或留空使用默认色');
      }
    }
    let uiColorLight = this.services.settings.get('adminPersonalization.uiColorLight');
    if (input.uiColorLight !== undefined) {
      if (typeof input.uiColorLight !== 'string') throw new AdminPersonalizationError('浅色模式 UI 底色必须是字符串');
      uiColorLight = input.uiColorLight.trim();
      if (uiColorLight !== '' && !ACCENT_PATTERN.test(uiColorLight)) {
        throw new AdminPersonalizationError('浅色模式 UI 底色必须是 #RRGGBB 格式或留空使用默认色');
      }
    }
    let uiColorAuto = this.services.settings.get('adminPersonalization.uiColorAuto');
    if (input.uiColorAuto !== undefined) {
      if (typeof input.uiColorAuto !== 'boolean') throw new AdminPersonalizationError('自动 UI 底色开关必须是布尔值');
      uiColorAuto = input.uiColorAuto;
    }
    const currentGradients = this.gradientSettings();
    let gradients = currentGradients;
    if (input.gradients !== undefined) {
      if (input.gradients === null || typeof input.gradients !== 'object' || Array.isArray(input.gradients)) {
        throw new AdminPersonalizationError('渐变设置必须是对象');
      }
      gradients = { ...currentGradients };
      for (const [field, , label] of GRADIENT_FIELDS) {
        const value = input.gradients[field];
        if (value === undefined) continue;
        if (typeof value !== 'string') throw new AdminPersonalizationError(`${label}必须是字符串`);
        const normalized = value.trim();
        if (normalized !== '' && !ACCENT_PATTERN.test(normalized)) {
          throw new AdminPersonalizationError(`${label}必须是 #RRGGBB 格式或留空使用默认色`);
        }
        gradients[field] = normalized;
      }
      if (input.gradients.auto !== undefined) {
        if (typeof input.gradients.auto !== 'boolean') {
          throw new AdminPersonalizationError('渐变自动派生开关必须是布尔值');
        }
        gradients.auto = input.gradients.auto;
      }
    }
    let maskEnabled = this.services.settings.get('adminPersonalization.maskEnabled');
    if (input.maskEnabled !== undefined) {
      if (typeof input.maskEnabled !== 'boolean') throw new AdminPersonalizationError('背景蒙版开关必须是布尔值');
      maskEnabled = input.maskEnabled;
    }
    let maskOpacity = this.services.settings.get('adminPersonalization.maskOpacity');
    if (input.maskOpacity !== undefined) {
      if (typeof input.maskOpacity !== 'number' || !Number.isFinite(input.maskOpacity)) throw new AdminPersonalizationError('蒙版不透明度必须是数字');
      maskOpacity = Math.min(1, Math.max(0, Math.round(input.maskOpacity * 100) / 100));
    }
    let maskBlur = this.services.settings.get('adminPersonalization.maskBlur');
    if (input.maskBlur !== undefined) {
      if (typeof input.maskBlur !== 'number' || !Number.isFinite(input.maskBlur)) throw new AdminPersonalizationError('蒙版模糊度必须是数字');
      maskBlur = Math.min(40, Math.max(0, Math.round(input.maskBlur * 10) / 10));
    }
    this.services.settings.set('adminPersonalization.accentColor', '', actorId);
    this.services.settings.set('adminPersonalization.accentColorDark', accentColorDark, actorId);
    this.services.settings.set('adminPersonalization.accentColorLight', accentColorLight, actorId);
    this.services.settings.set('adminPersonalization.accentColorAuto', accentColorAuto, actorId);
    this.services.settings.set('adminPersonalization.enabled', enabled, actorId);
    this.services.settings.set('adminPersonalization.opacity', opacity, actorId);
    this.services.settings.set('adminPersonalization.opacitySecondary', opacitySecondary, actorId);
    this.services.settings.set('adminPersonalization.uiColorDark', uiColorDark, actorId);
    this.services.settings.set('adminPersonalization.uiColorLight', uiColorLight, actorId);
    this.services.settings.set('adminPersonalization.uiColorAuto', uiColorAuto, actorId);
    this.services.settings.set('adminPersonalization.gradients.auto', gradients.auto, actorId);
    for (const [field, settingKey] of GRADIENT_FIELDS) {
      this.services.settings.set(settingKey, gradients[field], actorId);
    }
    this.services.settings.set('adminPersonalization.maskEnabled', maskEnabled, actorId);
    this.services.settings.set('adminPersonalization.maskOpacity', maskOpacity, actorId);
    this.services.settings.set('adminPersonalization.maskBlur', maskBlur, actorId);
    this.recordWriteAudit('update', actorId, pluginName, {
      enabled,
      accentColor: accentColor || 'default',
      accentColorDark,
      accentColorLight,
      accentColorAuto,
      opacity,
      opacitySecondary,
      uiColorAuto,
      gradientAuto: gradients.auto,
      maskEnabled,
      maskOpacity,
      maskBlur,
    });
    const result = this.get();
    this.notifyChanged();
    return result;
  }

  /** Restore the pre-personalization appearance and remove custom assets. */
  reset(actorId: number | null, pluginName?: string): AdminPersonalization {
    const removedAssets: AdminPersonalizationKind[] = [];
    for (const kind of ['background-dark', 'background-light', 'font'] as const) {
      const previous = this.readStored(kind);
      this.services.settings.set(KIND_KEYS[kind], '', actorId);
      if (previous !== null) {
        try {
          rmSync(path.join(this.directory, previous.file), { force: true });
          removedAssets.push(kind);
        } catch { /* metadata is cleared; orphan cleanup retries later */ }
      }
    }
    this.services.settings.set('adminPersonalization.accentColor', '', actorId);
    this.services.settings.set('adminPersonalization.accentColorDark', '', actorId);
    this.services.settings.set('adminPersonalization.accentColorLight', '', actorId);
    this.services.settings.set('adminPersonalization.accentColorAuto', false, actorId);
    this.services.settings.set('adminPersonalization.enabled', true, actorId);
    this.services.settings.set('adminPersonalization.opacity', 1, actorId);
    this.services.settings.set('adminPersonalization.opacitySecondary', 1, actorId);
    this.services.settings.set('adminPersonalization.uiColorDark', '', actorId);
    this.services.settings.set('adminPersonalization.uiColorLight', '', actorId);
    this.services.settings.set('adminPersonalization.uiColorAuto', false, actorId);
    this.services.settings.set('adminPersonalization.gradients.auto', false, actorId);
    for (const [, settingKey] of GRADIENT_FIELDS) {
      this.services.settings.set(settingKey, '', actorId);
    }
    this.services.settings.set('adminPersonalization.maskEnabled', false, actorId);
    this.services.settings.set('adminPersonalization.maskOpacity', 0.35, actorId);
    this.services.settings.set('adminPersonalization.maskBlur', 8, actorId);
    this.recordWriteAudit('reset', actorId, pluginName, { removedAssets });
    const result = this.get();
    this.notifyChanged();
    return result;
  }

  importAsset(
    kind: AdminPersonalizationKind,
    originalFileName: string,
    bytes: Uint8Array,
    actorId: number | null,
    pluginName?: string,
  ): AdminPersonalization {
    if (kind !== 'background-dark' && kind !== 'background-light' && kind !== 'font') {
      throw new AdminPersonalizationError('不支持的个性化素材类型');
    }
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      throw new AdminPersonalizationError('素材文件为空');
    }
    const lowLevel = this.services.settings.getLowLevel();
    const limit = isBackgroundKind(kind) ? lowLevel.maxAdminBackgroundBytes : lowLevel.maxAdminFontBytes;
    if (bytes.length > limit) {
      throw new AdminPersonalizationError(
        `${isBackgroundKind(kind) ? '背景图片' : '字体文件'}不能超过 ${formatBytes(limit)}（可在底层安全控制中调整）`,
        'ADMIN_PERSONALIZATION_ASSET_TOO_LARGE',
        413,
      );
    }
    const type = assetType(kind, bytes);
    if (type === null) {
      throw new AdminPersonalizationError(
        isBackgroundKind(kind)
          ? '背景图片仅支持 PNG / JPEG / WebP / GIF'
          : '字体仅支持 WOFF2 / WOFF / TTF / OTF',
      );
    }
    const safeName = path.basename(originalFileName || `${kind}.${type.ext}`)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 180) || `${kind}.${type.ext}`;
    const now = Date.now();
    const storedName = `${kind}-${now}-${randomUUID().slice(0, 8)}.${type.ext}`;
    const key = KIND_KEYS[kind];
    const previous = this.readStored(kind);
    mkdirSync(this.directory, { recursive: true });
    const target = path.join(this.directory, storedName);
    const temporary = path.join(this.directory, `.${storedName}.${randomUUID().slice(0, 6)}.tmp`);
    try {
      writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 });
      renameSync(temporary, target);
      this.services.settings.set(key, JSON.stringify({
        file: storedName,
        name: safeName,
        mimeType: type.mimeType,
        size: bytes.length,
        updatedAt: now,
      } satisfies StoredAsset), actorId);
    } catch (error) {
      try { rmSync(temporary, { force: true }); } catch { /* ignore cleanup failure */ }
      try { rmSync(target, { force: true }); } catch { /* ignore cleanup failure */ }
      throw error;
    }
    if (previous !== null && previous.file !== storedName) {
      try { rmSync(path.join(this.directory, previous.file), { force: true }); } catch { /* ignore cleanup failure */ }
    }
    this.recordWriteAudit('asset.import', actorId, pluginName, {
      kind,
      name: safeName,
      size: bytes.length,
      mimeType: type.mimeType,
    });
    const result = this.get();
    this.notifyChanged();
    return result;
  }

  removeAsset(kind: AdminPersonalizationKind, actorId: number | null, pluginName?: string): AdminPersonalization {
    if (kind !== 'background-dark' && kind !== 'background-light' && kind !== 'font') {
      throw new AdminPersonalizationError('不支持的个性化素材类型');
    }
    const key = KIND_KEYS[kind];
    const previous = this.readStored(kind);
    this.services.settings.set(key, '', actorId);
    let removed = false;
    if (previous !== null) {
      try {
        const target = path.join(this.directory, previous.file);
        if (existsSync(target)) rmSync(target, { force: true });
        removed = true;
      } catch { /* metadata is already cleared; leave an orphan asset if deletion failed */ }
    }
    this.recordWriteAudit('asset.remove', actorId, pluginName, { kind, removed });
    const result = this.get();
    this.notifyChanged();
    return result;
  }

  /** Import the bundled example appearance and turn the master switch on. */
  applyPreset(actorId: number | null, pluginName?: string): AdminPersonalization {
    const directory = findPersonalizationPresetDirectory();
    if (directory === null) {
      throw new AdminPersonalizationError('未找到内置的示例个性化资源', 'ADMIN_PERSONALIZATION_PRESET_MISSING', 404);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path.join(directory, 'settings.json'), 'utf8').replace(/^\uFEFF/, '')) as unknown;
    } catch {
      throw new AdminPersonalizationError('示例个性化配置损坏', 'ADMIN_PERSONALIZATION_PRESET_INVALID', 500);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AdminPersonalizationError('示例个性化配置损坏', 'ADMIN_PERSONALIZATION_PRESET_INVALID', 500);
    }
    const settings = parsed as Record<string, unknown>;
    const accentColor = typeof settings.accentColor === 'string' ? settings.accentColor : '';
    const accentColorDark = typeof settings.accentColorDark === 'string' ? settings.accentColorDark : accentColor;
    const accentColorLight = typeof settings.accentColorLight === 'string' ? settings.accentColorLight : accentColor;
    const accentColorAuto = settings.accentColorAuto === true;
    const opacity = typeof settings.opacity === 'number' ? settings.opacity : 1;
    const opacitySecondary = typeof settings.opacitySecondary === 'number' ? settings.opacitySecondary : 1;
    const uiColorDark = typeof settings.uiColorDark === 'string' ? settings.uiColorDark : '';
    const uiColorLight = typeof settings.uiColorLight === 'string' ? settings.uiColorLight : '';
    const uiColorAuto = settings.uiColorAuto === true;
    const maskEnabled = settings.maskEnabled === true;
    const maskOpacity = typeof settings.maskOpacity === 'number' ? settings.maskOpacity : 0.35;
    const maskBlur = typeof settings.maskBlur === 'number' ? settings.maskBlur : 8;
    const gradients = this.presetGradientSettings(settings.gradients);
    this.update({
      accentColorDark,
      accentColorLight,
      accentColorAuto,
      opacity,
      opacitySecondary,
      enabled: true,
      uiColorDark,
      uiColorLight,
      uiColorAuto,
      gradients,
      maskEnabled,
      maskOpacity,
      maskBlur,
    }, actorId, pluginName);
    const assets = settings.assets;
    if (assets !== null && typeof assets === 'object' && !Array.isArray(assets)) {
      for (const kind of ['background-dark', 'background-light', 'font'] as const) {
        const entry = (assets as Record<string, unknown>)[kind];
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const reference = entry as { file?: unknown; name?: unknown };
        if (typeof reference.file !== 'string' || path.basename(reference.file) !== reference.file) {
          throw new AdminPersonalizationError(`示例个性化缺少素材：${kind}`, 'ADMIN_PERSONALIZATION_PRESET_ASSET_MISSING', 404);
        }
        const assetPath = path.join(directory, reference.file);
        if (!existsSync(assetPath)) {
          throw new AdminPersonalizationError(`示例个性化缺少素材：${kind}`, 'ADMIN_PERSONALIZATION_PRESET_ASSET_MISSING', 404);
        }
        const displayName = typeof reference.name === 'string' && reference.name.trim() !== ''
          ? reference.name
          : reference.file;
        this.importAsset(kind, displayName, readFileSync(assetPath), actorId, pluginName);
      }
    }
    return this.get();
  }

  /**
   * Remove files left behind by failed deletes, crashes, or older single-background
   * versions. Active assets and files newer than the cutoff are always preserved,
   * so a concurrent import cannot be swept mid-flight.
   */
  async cleanupOrphanAssets(maxAgeMs = 60 * 60_000): Promise<number> {
    const cutoff = Date.now() - Math.max(0, maxAgeMs);
    const active = new Set<string>();
    for (const kind of ['background-dark', 'background-light', 'font'] as const) {
      const stored = this.readStored(kind);
      if (stored !== null) active.add(stored.file);
    }
    let removed = 0;
    const entries = await readdir(this.directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || active.has(entry.name)) continue;
      const target = path.join(this.directory, entry.name);
      try {
        if ((await stat(target)).mtimeMs > cutoff) continue;
        await rm(target, { force: true });
        removed += 1;
      } catch {
        // The file may be locked or removed by a concurrent operation; try again next cleanup.
      }
    }
    return removed;
  }

  private readStored(kind: AdminPersonalizationKind): StoredAsset | null {
    return parseStoredAsset(this.services.settings.get(KIND_KEYS[kind]));
  }

  private readAsset(kind: AdminPersonalizationKind): AdminPersonalizationAsset | null {
    const stored = this.readStored(kind);
    if (stored === null) return null;
    const binary = this.readAssetBinary(kind);
    if (binary === null) return null;
    return {
      name: stored.name,
      mimeType: stored.mimeType,
      size: stored.size,
      updatedAt: stored.updatedAt,
      dataUrl: `data:${stored.mimeType};base64,${binary.bytes.toString('base64')}`,
    };
  }

  private publicAsset(kind: AdminPersonalizationKind, assetBase: string): PublicPersonalizationAsset | null {
    const stored = this.readStored(kind);
    if (stored === null) return null;
    try {
      if (!existsSync(path.join(this.directory, stored.file))) return null;
    } catch {
      return null;
    }
    return {
      name: stored.name,
      mimeType: stored.mimeType,
      size: stored.size,
      updatedAt: stored.updatedAt,
      url: `${assetBase}/${kind}?v=${stored.updatedAt}`,
    };
  }
}
