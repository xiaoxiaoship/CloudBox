import type {
  AdminPersonalization,
  AdminPersonalizationAsset,
  PublicPersonalization,
  PublicPersonalizationAsset,
} from '../../../src/shared/ipcTypes.ts';
import {
  deriveAccentColor,
  deriveGradientColor,
  deriveSurfaceColor,
  extractVibrantColor,
} from '../../../src/shared/appearancePalette.ts';
import { installBackgroundLayerViewportSync } from './backgroundLayerViewport.ts';

const ACCENT_VARS = [
  '50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950',
] as const;
const FONT_FAMILY = 'CloudBox Admin Custom';
const DEFAULT_FONT = '"Inter", "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif';
const DEFAULT_ACCENT = '#4f46e5';
const ADMIN_GRADIENT_VAR = '--admin-gradient-color';

installBackgroundLayerViewportSync('admin-personalization-bg-layer');

type AdminAppearance = AdminPersonalization | PublicPersonalization;
type AppearanceAsset = AdminPersonalizationAsset | PublicPersonalizationAsset;

let generation = 0;
let activeFontFace: FontFace | null = null;
let latest: AdminAppearance | null = null;
let uiColorGeneration = 0;
let resolvedUiColor: string | null = null;
let accentGeneration = 0;
let accentAutoApplied = false;
let uiColorAutoApplied = false;
let backgroundToken = 0;

function assetSource(asset: AppearanceAsset | null | undefined): string | undefined {
  if (!asset) return undefined;
  if ('dataUrl' in asset && typeof asset.dataUrl === 'string' && asset.dataUrl !== '') return asset.dataUrl;
  if ('url' in asset && typeof asset.url === 'string' && asset.url !== '') return asset.url;
  return undefined;
}

interface AssetPaletteEntry {
  promise: Promise<string | null>;
  value?: string | null;
}

const assetPalettes = new Map<string, AssetPaletteEntry>();

function paletteKey(asset: AppearanceAsset): string {
  return `${asset.name}|${asset.size}|${asset.updatedAt}|${asset.mimeType}`;
}

/** Cache the vibrant swatch per background asset; theme switches reuse the resolved value. */
function paletteEntry(asset: AppearanceAsset | null | undefined): AssetPaletteEntry | null {
  if (!asset) return null;
  const source = assetSource(asset);
  if (!source) return null;
  const key = paletteKey(asset);
  let entry = assetPalettes.get(key);
  if (entry === undefined) {
    const created: AssetPaletteEntry = { promise: Promise.resolve(null) };
    created.promise = vibrantImageColor(source).then((value) => {
      created.value = value;
      return value;
    });
    assetPalettes.set(key, created);
    entry = created;
  }
  return entry;
}

function paletteState(asset: AppearanceAsset | null | undefined): { ready: boolean; value: string | null } {
  const entry = paletteEntry(asset);
  if (entry === null) return { ready: true, value: null };
  if (entry.value !== undefined) return { ready: true, value: entry.value };
  return { ready: false, value: null };
}

function preloadAutoPalettes(): void {
  if (!latest || latest.enabled === false) return;
  if (latest.accentColorAuto !== true && latest.uiColorAuto !== true) return;
  paletteEntry(latest.backgroundDark);
  paletteEntry(latest.backgroundLight);
}

function accentFromPalette(value: string | null): string | null {
  return value === null ? null : deriveAccentColor(value);
}

function resolveAccentFromAssets(
  primary: AppearanceAsset | null | undefined,
  fallback: AppearanceAsset | null | undefined,
): { ready: boolean; value: string | null } {
  const primaryState = paletteState(primary);
  if (!primaryState.ready) return { ready: false, value: null };
  const primaryAccent = accentFromPalette(primaryState.value);
  if (primaryAccent !== null) return { ready: true, value: primaryAccent };
  const fallbackState = paletteState(fallback);
  if (!fallbackState.ready) return { ready: false, value: null };
  return { ready: true, value: accentFromPalette(fallbackState.value) };
}

async function resolveAccentFromAssetsAsync(
  primary: AppearanceAsset | null | undefined,
  fallback: AppearanceAsset | null | undefined,
): Promise<string | null> {
  for (const asset of [primary, fallback]) {
    const entry = paletteEntry(asset);
    if (entry === null) continue;
    const accent = accentFromPalette(await entry.promise);
    if (accent !== null) return accent;
  }
  return null;
}

function resolveUiColorFromAsset(
  asset: AppearanceAsset | null | undefined,
  isLight: boolean,
): { ready: boolean; value: string | null } {
  const state = paletteState(asset);
  if (!state.ready) return { ready: false, value: null };
  return { ready: true, value: state.value === null ? null : deriveSurfaceColor(state.value, isLight) };
}

async function resolveUiColorFromAssetAsync(
  asset: AppearanceAsset | null | undefined,
  isLight: boolean,
): Promise<string | null> {
  const entry = paletteEntry(asset);
  if (entry === null) return null;
  const value = await entry.promise;
  return value === null ? null : deriveSurfaceColor(value, isLight);
}

function syncAdminSurfaceClass(): void {
  const root = document.documentElement;
  const hasBackground = root.classList.contains('admin-has-background');
  const enabled = latest?.enabled !== false;
  const customOpacity = enabled && ((latest?.opacity ?? 1) < 0.999 || (latest?.opacitySecondary ?? 1) < 0.999);
  root.classList.toggle('admin-surface-opacity', hasBackground || customOpacity || resolvedUiColor !== null);
}

function setAdminUiColor(color: string | null): void {
  const root = document.documentElement;
  if (color && /^#[0-9a-fA-F]{6}$/.test(color)) {
    root.style.setProperty('--admin-surface-950', color);
    root.style.setProperty('--admin-surface-900', `color-mix(in srgb, ${color} 92%, white)`);
    root.dataset.adminUiColor = 'custom';
    resolvedUiColor = color;
  } else {
    root.style.removeProperty('--admin-surface-950');
    root.style.removeProperty('--admin-surface-900');
    delete root.dataset.adminUiColor;
    resolvedUiColor = null;
  }
  syncAdminSurfaceClass();
}

function setAdminAccentColor(color: string | null): void {
  const root = document.documentElement;
  if (color && /^#[0-9a-fA-F]{6}$/.test(color)) {
    const scale = accentScale(color.toLowerCase());
    for (const key of ACCENT_VARS) root.style.setProperty(`--color-indigo-${key}`, scale[key]);
    root.dataset.adminAccent = 'custom';
  } else {
    for (const key of ACCENT_VARS) root.style.removeProperty(`--color-indigo-${key}`);
    delete root.dataset.adminAccent;
  }
}

function validHexColor(color: string | null | undefined): string | null {
  return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : null;
}

function adminGradientColor(isLight: boolean, accentColor: string | null): string | null {
  const gradients = latest?.gradients;
  const manual = validHexColor(isLight ? gradients?.colorLight : gradients?.colorDark);
  if (gradients?.auto !== true) return manual;
  return deriveGradientColor(accentColor ?? DEFAULT_ACCENT, isLight) ?? manual;
}

function setAdminGradientColor(accentColor: string | null, isLight: boolean): void {
  const root = document.documentElement;
  const value = adminGradientColor(isLight, accentColor);
  if (value) root.style.setProperty(ADMIN_GRADIENT_VAR, value);
  else root.style.removeProperty(ADMIN_GRADIENT_VAR);
}

function clearAdminGradientColors(): void {
  document.documentElement.style.removeProperty(ADMIN_GRADIENT_VAR);
}

function applyAdminAccent(color: string | null, isLight: boolean): void {
  setAdminAccentColor(color);
  setAdminGradientColor(color, isLight);
}

async function vibrantImageColor(source: string): Promise<string | null> {
  return new Promise((resolve) => {
    const image = new Image();
    if (!source.startsWith('data:') && !source.startsWith('blob:')) image.crossOrigin = 'anonymous';
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 48;
        canvas.height = 48;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (context === null) {
          resolve(null);
          return;
        }
        context.drawImage(image, 0, 0, 48, 48);
        resolve(extractVibrantColor(context.getImageData(0, 0, 48, 48).data));
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = source;
  });
}

/** Wait for the complete image download and decode before swapping the visible layer. */
function preloadBackgroundImage(source: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    if (!source.startsWith('data:') && !source.startsWith('blob:')) image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    image.onload = () => {
      if (typeof image.decode === 'function') {
        image.decode().then(() => resolve(true), () => resolve(false));
      } else {
        resolve(true);
      }
    };
    image.onerror = () => resolve(false);
    image.src = source;
  });
}

function accentScale(color: string): Record<(typeof ACCENT_VARS)[number], string> {
  const mix = (percent: number, target: 'white' | 'black'): string =>
    `color-mix(in oklab, ${color} ${percent}%, ${target})`;
  return {
    50: mix(8, 'white'),
    100: mix(14, 'white'),
    200: mix(26, 'white'),
    300: mix(40, 'white'),
    400: mix(58, 'white'),
    500: mix(78, 'white'),
    600: color,
    700: mix(82, 'black'),
    800: mix(67, 'black'),
    900: mix(54, 'black'),
    950: mix(34, 'black'),
  };
}

/**
 * Apply the administrator's saved appearance. Only the admin UI is affected;
 * the background image layer lives behind #root, while accent/opacity/font are
 * applied as live CSS variables so both themes stay in sync.
 */
export async function applyAdminPersonalization(personalization: AdminAppearance | null): Promise<void> {
  const current = ++generation;
  latest = personalization;
  preloadAutoPalettes();
  const root = document.documentElement;
  if (personalization !== null && personalization.enabled === false) {
    for (const key of ACCENT_VARS) root.style.removeProperty(`--color-indigo-${key}`);
    delete root.dataset.adminAccent;
    root.style.removeProperty('--admin-ui-opacity');
    root.style.removeProperty('--admin-secondary-opacity');
    root.style.removeProperty('--font-sans');
    if (activeFontFace !== null) {
      document.fonts.delete(activeFontFace);
      activeFontFace = null;
    }
    reapplyAdminPersonalizationBackground();
    return;
  }

  const opacity = personalization?.opacity;
  if (typeof opacity === 'number' && Number.isFinite(opacity)) {
    root.style.setProperty('--admin-ui-opacity', String(Math.min(1, Math.max(0.4, opacity))));
  } else {
    root.style.removeProperty('--admin-ui-opacity');
  }
  const opacitySecondary = personalization?.opacitySecondary;
  if (typeof opacitySecondary === 'number' && Number.isFinite(opacitySecondary)) {
    root.style.setProperty('--admin-secondary-opacity', String(Math.min(1, Math.max(0.4, opacitySecondary))));
  } else {
    root.style.removeProperty('--admin-secondary-opacity');
  }

  reapplyAdminPersonalizationBackground();

  const fontSource = assetSource(personalization?.font);
  if (activeFontFace !== null) {
    document.fonts.delete(activeFontFace);
    activeFontFace = null;
  }
  if (fontSource) {
    try {
      const face = new FontFace(FONT_FAMILY, `url("${fontSource}")`);
      await face.load();
      if (current !== generation) return;
      document.fonts.add(face);
      activeFontFace = face;
      root.style.setProperty('--font-sans', `"${FONT_FAMILY}", ${DEFAULT_FONT}`);
    } catch {
      if (current === generation) root.style.removeProperty('--font-sans');
    }
  } else {
    root.style.removeProperty('--font-sans');
  }
}

/** Pick the dark or light admin background for the currently applied theme. */
export function reapplyAdminPersonalizationBackground(): void {
  const root = document.documentElement;
  const images = [
    document.getElementById('admin-personalization-bg'),
    document.getElementById('admin-personalization-bg-next'),
  ].filter((image): image is HTMLImageElement => image !== null);
  const enabled = latest?.enabled !== false;
  const isLight = root.classList.contains('theme-light');
  const backgroundSource = enabled
    ? assetSource(isLight ? latest?.backgroundLight : latest?.backgroundDark)
    : undefined;
  if (images.length > 0) {
    const visible = images.find((image) => !image.hidden && image.getAttribute('src') !== null) ?? null;
    const visibleSource = visible?.getAttribute('src') ?? null;
    if (backgroundSource) {
      root.classList.add('admin-has-background');
      const token = ++backgroundToken;
      if (visibleSource === backgroundSource) {
        for (const image of images) {
          if (image === visible) continue;
          image.hidden = true;
          image.removeAttribute('src');
        }
      } else {
        const target = images.find((image) => image !== visible) ?? images[0]!;
        if (target !== visible) target.hidden = true;
        void preloadBackgroundImage(backgroundSource).then((ready) => {
          if (token !== backgroundToken) return;
          if (!ready) return;
          if (target.getAttribute('src') !== backgroundSource) target.setAttribute('src', backgroundSource);
          const show = (): void => {
            if (token !== backgroundToken) return;
            if (target.getAttribute('src') !== backgroundSource) return;
            target.hidden = false;
            if (visible !== null && visible !== target) visible.hidden = true;
          };
          if (typeof target.decode === 'function') {
            target.decode().then(show, show);
          } else {
            show();
          }
        });
      }
    } else {
      backgroundToken += 1;
      for (const image of images) {
        image.hidden = true;
        image.removeAttribute('src');
      }
      root.classList.remove('admin-has-background');
    }
  }
  syncAdminSurfaceClass();

  const mask = document.getElementById('admin-personalization-mask') as HTMLElement | null;
  if (mask !== null) {
    const maskOn = enabled && latest?.maskEnabled === true;
    mask.hidden = !maskOn;
    if (maskOn) {
      const opacity = Math.min(1, Math.max(0, latest?.maskOpacity ?? 0.35));
      const blur = Math.min(40, Math.max(0, latest?.maskBlur ?? 8));
      root.style.setProperty('--admin-mask-opacity', String(opacity));
      root.style.setProperty('--admin-mask-blur', `${blur}px`);
    } else {
      root.style.removeProperty('--admin-mask-opacity');
      root.style.removeProperty('--admin-mask-blur');
    }
  }
  const blurAmount = enabled && latest?.maskEnabled === true
    ? Math.min(40, Math.max(0, latest?.maskBlur ?? 8))
    : 0;
  for (const image of images) {
    if (blurAmount > 0) {
      image.style.filter = `blur(${blurAmount}px)`;
      image.style.transform = `scale(${1 + blurAmount / 100})`;
    } else {
      image.style.removeProperty('filter');
      image.style.removeProperty('transform');
    }
  }

  const manualAccent = isLight ? (latest?.accentColorLight ?? '') : (latest?.accentColorDark ?? '');
  const accentCurrent = ++accentGeneration;
  if (!enabled) {
    setAdminAccentColor(null);
    clearAdminGradientColors();
    accentAutoApplied = false;
  } else if (latest?.accentColorAuto === true) {
    const accentAsset = isLight ? latest?.backgroundLight : latest?.backgroundDark;
    const accentFallbackAsset = isLight ? latest?.backgroundDark : latest?.backgroundLight;
    if (paletteEntry(accentAsset) || paletteEntry(accentFallbackAsset)) {
      const resolved = resolveAccentFromAssets(accentAsset, accentFallbackAsset);
      if (resolved.ready) {
        applyAdminAccent(resolved.value ?? (manualAccent || null), isLight);
        accentAutoApplied = resolved.value !== null;
      } else {
        if (!accentAutoApplied) applyAdminAccent(manualAccent || null, isLight);
        void resolveAccentFromAssetsAsync(accentAsset, accentFallbackAsset).then((accent) => {
          if (accentCurrent !== accentGeneration) return;
          applyAdminAccent(accent ?? (manualAccent || null), isLight);
          accentAutoApplied = accent !== null;
        });
      }
    } else {
      applyAdminAccent(manualAccent || null, isLight);
      accentAutoApplied = false;
    }
  } else {
    applyAdminAccent(manualAccent || null, isLight);
    accentAutoApplied = false;
  }

  const manualUiColor = isLight ? latest?.uiColorLight : latest?.uiColorDark;
  const uiColorCurrent = ++uiColorGeneration;
  if (!enabled) {
    setAdminUiColor(null);
    uiColorAutoApplied = false;
  } else if (latest?.uiColorAuto === true) {
    const uiColorAsset = (isLight ? latest?.backgroundLight : latest?.backgroundDark)
      ?? (isLight ? latest?.backgroundDark : latest?.backgroundLight);
    if (paletteEntry(uiColorAsset)) {
      const resolved = resolveUiColorFromAsset(uiColorAsset, isLight);
      if (resolved.ready) {
        setAdminUiColor(resolved.value ?? (manualUiColor || null));
        uiColorAutoApplied = resolved.value !== null;
      } else {
        if (!uiColorAutoApplied) setAdminUiColor(manualUiColor || null);
        void resolveUiColorFromAssetAsync(uiColorAsset, isLight).then((surface) => {
          if (uiColorCurrent !== uiColorGeneration) return;
          setAdminUiColor(surface ?? (manualUiColor || null));
          uiColorAutoApplied = surface !== null;
        });
      }
    } else {
      setAdminUiColor(manualUiColor || null);
      uiColorAutoApplied = false;
    }
  } else {
    setAdminUiColor(manualUiColor || null);
    uiColorAutoApplied = false;
  }
}

export function resetAdminPersonalization(): void {
  generation += 1;
  latest = null;
  const root = document.documentElement;
  for (const key of ACCENT_VARS) root.style.removeProperty(`--color-indigo-${key}`);
  delete root.dataset.adminAccent;
  root.style.removeProperty('--admin-ui-opacity');
  root.style.removeProperty('--admin-secondary-opacity');
  root.style.removeProperty('--admin-surface-950');
  root.style.removeProperty('--admin-surface-900');
  root.style.removeProperty('--admin-mask-opacity');
  root.style.removeProperty('--admin-mask-blur');
  root.style.removeProperty('--font-sans');
  clearAdminGradientColors();
  delete root.dataset.adminUiColor;
  resolvedUiColor = null;
  accentAutoApplied = false;
  uiColorAutoApplied = false;
  backgroundToken += 1;
  uiColorGeneration += 1;
  accentGeneration += 1;
  root.classList.remove('admin-has-background');
  root.classList.remove('admin-surface-opacity');
  for (const id of ['admin-personalization-bg', 'admin-personalization-bg-next']) {
    const background = document.getElementById(id) as HTMLImageElement | null;
    if (background === null) continue;
    background.hidden = true;
    background.removeAttribute('src');
    background.style.removeProperty('filter');
    background.style.removeProperty('transform');
  }
  const mask = document.getElementById('admin-personalization-mask') as HTMLElement | null;
  if (mask !== null) mask.hidden = true;
  if (activeFontFace !== null) {
    document.fonts.delete(activeFontFace);
    activeFontFace = null;
  }
}

export function finishAdminAppearanceBoot(): void {
  const loader = document.getElementById('appearance-loader');
  if (loader) loader.hidden = true;
  document.documentElement.classList.remove('appearance-boot');
}
