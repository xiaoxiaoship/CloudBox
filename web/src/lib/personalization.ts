import type { PublicPersonalization } from '../api/client.ts';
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
const FONT_FAMILY = 'CloudBox User Custom';
const DEFAULT_FONT = '"Inter", "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif';
const DEFAULT_ACCENT = '#4f46e5';
const USER_GRADIENT_VAR = '--user-gradient-color';

installBackgroundLayerViewportSync('user-personalization-bg-layer');

type BackgroundAsset = NonNullable<PublicPersonalization['backgroundDark']>;

let generation = 0;
let activeFontFace: FontFace | null = null;
let latest: PublicPersonalization | null = null;
let currentPersonalization: PublicPersonalization | null = null;
let uiColorGeneration = 0;
let accentGeneration = 0;
let accentAutoApplied = false;
let uiColorAutoApplied = false;
let backgroundToken = 0;

export const USER_APPEARANCE_EVENT = 'cloudbox:appearance-changed';

export interface UserAppearanceSnapshot extends PublicPersonalization {
  theme: 'light' | 'dark';
  themePreference: 'light' | 'dark' | 'system';
}

const DEFAULT_APPEARANCE: PublicPersonalization = {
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
  gradients: {
    auto: false,
    colorDark: '',
    colorLight: '',
  },
  maskEnabled: false,
  maskOpacity: 0.35,
  maskBlur: 8,
  backgroundDark: null,
  backgroundLight: null,
  font: null,
};

export function getUserAppearanceSnapshot(): UserAppearanceSnapshot {
  let themePreference: UserAppearanceSnapshot['themePreference'] = 'system';
  try {
    const stored = window.localStorage.getItem('cloudbox-theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') themePreference = stored;
  } catch {
    // localStorage may be unavailable in private mode; fall back to system.
  }
  return {
    ...(currentPersonalization ?? DEFAULT_APPEARANCE),
    theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    themePreference,
  };
}

export function notifyUserAppearanceChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(USER_APPEARANCE_EVENT));
}

interface AssetPaletteEntry {
  promise: Promise<string | null>;
  value?: string | null;
}

const assetPalettes = new Map<string, AssetPaletteEntry>();

function paletteKey(asset: BackgroundAsset): string {
  return `${asset.name}|${asset.size}|${asset.updatedAt}|${asset.mimeType}`;
}

/** Cache the vibrant swatch per background asset; theme switches reuse the resolved value. */
function paletteEntry(asset: BackgroundAsset | null | undefined): AssetPaletteEntry | null {
  if (!asset) return null;
  const source = asset.url;
  if (typeof source !== 'string' || source === '') return null;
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

function paletteState(asset: BackgroundAsset | null | undefined): { ready: boolean; value: string | null } {
  const entry = paletteEntry(asset);
  if (entry === null) return { ready: true, value: null };
  if (entry.value !== undefined) return { ready: true, value: entry.value };
  return { ready: false, value: null };
}

function preloadAutoPalettes(): void {
  if (!latest) return;
  if (latest.accentColorAuto !== true && latest.uiColorAuto !== true) return;
  paletteEntry(latest.backgroundDark);
  paletteEntry(latest.backgroundLight);
}

function accentFromPalette(value: string | null): string | null {
  return value === null ? null : deriveAccentColor(value);
}

function resolveAccentFromAssets(
  primary: BackgroundAsset | null | undefined,
  fallback: BackgroundAsset | null | undefined,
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
  primary: BackgroundAsset | null | undefined,
  fallback: BackgroundAsset | null | undefined,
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
  asset: BackgroundAsset | null | undefined,
  isLight: boolean,
): { ready: boolean; value: string | null } {
  const state = paletteState(asset);
  if (!state.ready) return { ready: false, value: null };
  return { ready: true, value: state.value === null ? null : deriveSurfaceColor(state.value, isLight) };
}

async function resolveUiColorFromAssetAsync(
  asset: BackgroundAsset | null | undefined,
  isLight: boolean,
): Promise<string | null> {
  const entry = paletteEntry(asset);
  if (entry === null) return null;
  const value = await entry.promise;
  return value === null ? null : deriveSurfaceColor(value, isLight);
}

function setUserUiColor(color: string | null): void {
  const root = document.documentElement;
  if (color && /^#[0-9a-fA-F]{6}$/.test(color)) {
    root.style.setProperty('--user-base-950', color);
    root.style.setProperty('--user-base-900', `color-mix(in srgb, ${color} 92%, white)`);
    root.style.setProperty('--user-base-800', `color-mix(in srgb, ${color} 88%, white)`);
    root.style.setProperty('--user-base-100', `color-mix(in srgb, ${color} 96%, black)`);
    root.style.setProperty('--user-secondary-surface-color', `color-mix(in srgb, ${color} 92%, white)`);
    root.dataset.userUiColor = 'custom';
  } else {
    root.style.removeProperty('--user-base-950');
    root.style.removeProperty('--user-base-900');
    root.style.removeProperty('--user-base-800');
    root.style.removeProperty('--user-base-100');
    root.style.removeProperty('--user-secondary-surface-color');
    delete root.dataset.userUiColor;
  }
}

function setUserAccentColor(color: string | null): void {
  const root = document.documentElement;
  if (color && /^#[0-9a-fA-F]{6}$/.test(color)) {
    const scale = accentScale(color.toLowerCase());
    for (const key of ACCENT_VARS) root.style.setProperty(`--color-indigo-${key}`, scale[key]);
  } else {
    for (const key of ACCENT_VARS) root.style.removeProperty(`--color-indigo-${key}`);
  }
}

function validHexColor(color: string | null | undefined): string | null {
  return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : null;
}

function userGradientColor(isLight: boolean, accentColor: string | null): string | null {
  const gradients = latest?.gradients;
  const manual = validHexColor(isLight ? gradients?.colorLight : gradients?.colorDark);
  if (gradients?.auto !== true) return manual;
  return deriveGradientColor(accentColor ?? DEFAULT_ACCENT, isLight) ?? manual;
}

function setUserGradientColor(accentColor: string | null, isLight: boolean): void {
  const root = document.documentElement;
  const value = userGradientColor(isLight, accentColor);
  if (value) root.style.setProperty(USER_GRADIENT_VAR, value);
  else root.style.removeProperty(USER_GRADIENT_VAR);
}

function clearUserGradientColors(): void {
  document.documentElement.style.removeProperty(USER_GRADIENT_VAR);
}

function applyUserAccent(color: string | null, isLight: boolean): void {
  setUserAccentColor(color);
  setUserGradientColor(color, isLight);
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

/** Apply appearance saved by the administrator, using the same styles as the admin UI. */
export async function applyUserPersonalization(personalization: PublicPersonalization | null): Promise<void> {
  const current = ++generation;
  const enabled = personalization?.enabled !== false;
  const applied = enabled ? personalization : null;
  latest = applied;
  currentPersonalization = enabled ? personalization : { ...DEFAULT_APPEARANCE, enabled: false };
  preloadAutoPalettes();
  const root = document.documentElement;

  const opacity = applied?.opacity;
  if (typeof opacity === 'number' && Number.isFinite(opacity)) {
    root.style.setProperty('--user-ui-opacity', String(Math.min(1, Math.max(0.4, opacity))));
  } else {
    root.style.removeProperty('--user-ui-opacity');
  }
  const opacitySecondary = applied?.opacitySecondary;
  if (typeof opacitySecondary === 'number' && Number.isFinite(opacitySecondary)) {
    root.style.setProperty('--user-secondary-opacity', String(Math.min(1, Math.max(0.4, opacitySecondary))));
  } else {
    root.style.removeProperty('--user-secondary-opacity');
  }

  reapplyUserPersonalizationBackground();

  const fontUrl = applied?.font?.url;
  if (activeFontFace !== null) {
    document.fonts.delete(activeFontFace);
    activeFontFace = null;
  }
  if (fontUrl) {
    try {
      const face = new FontFace(FONT_FAMILY, `url("${fontUrl}")`);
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
  notifyUserAppearanceChanged();
}

/** Switch between the dark and light background when the user Web theme changes. */
export function reapplyUserPersonalizationBackground(): void {
  const root = document.documentElement;
  const images = [
    document.getElementById('user-personalization-bg'),
    document.getElementById('user-personalization-bg-next'),
  ].filter((image): image is HTMLImageElement => image !== null);
  const isDark = root.classList.contains('dark');
  const url = (isDark ? latest?.backgroundDark : latest?.backgroundLight)?.url;
  if (images.length > 0) {
    const visible = images.find((image) => !image.hidden && image.getAttribute('src') !== null) ?? null;
    const visibleSource = visible?.getAttribute('src') ?? null;
    if (url) {
      root.classList.add('user-has-background');
      const token = ++backgroundToken;
      if (visibleSource === url) {
        for (const image of images) {
          if (image === visible) continue;
          image.hidden = true;
          image.removeAttribute('src');
        }
      } else {
        const target = images.find((image) => image !== visible) ?? images[0]!;
        if (target !== visible) target.hidden = true;
        void preloadBackgroundImage(url).then((ready) => {
          if (token !== backgroundToken) return;
          if (!ready) return;
          if (target.getAttribute('src') !== url) target.setAttribute('src', url);
          const show = (): void => {
            if (token !== backgroundToken) return;
            if (target.getAttribute('src') !== url) return;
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
      root.classList.remove('user-has-background');
    }
  }

  const mask = document.getElementById('user-personalization-mask') as HTMLElement | null;
  if (mask !== null) {
    const maskOn = latest?.maskEnabled === true;
    mask.hidden = !maskOn;
    if (maskOn) {
      const opacity = Math.min(1, Math.max(0, latest?.maskOpacity ?? 0.35));
      const blur = Math.min(40, Math.max(0, latest?.maskBlur ?? 8));
      root.style.setProperty('--user-mask-opacity', String(opacity));
      root.style.setProperty('--user-mask-blur', `${blur}px`);
    } else {
      root.style.removeProperty('--user-mask-opacity');
      root.style.removeProperty('--user-mask-blur');
    }
  }
  const blurAmount = latest?.maskEnabled === true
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

  const manualAccent = isDark ? latest?.accentColorDark : latest?.accentColorLight;
  const accentCurrent = ++accentGeneration;
  if (latest === null) {
    setUserAccentColor(null);
    clearUserGradientColors();
    accentAutoApplied = false;
  } else if (latest.accentColorAuto === true) {
    const accentAsset = isDark ? latest.backgroundDark : latest.backgroundLight;
    const accentFallbackAsset = isDark ? latest.backgroundLight : latest.backgroundDark;
    if (paletteEntry(accentAsset) || paletteEntry(accentFallbackAsset)) {
      const resolved = resolveAccentFromAssets(accentAsset, accentFallbackAsset);
      if (resolved.ready) {
        applyUserAccent(resolved.value ?? (manualAccent || null), !isDark);
        accentAutoApplied = resolved.value !== null;
      } else {
        if (!accentAutoApplied) applyUserAccent(manualAccent || null, !isDark);
        void resolveAccentFromAssetsAsync(accentAsset, accentFallbackAsset).then((accent) => {
          if (accentCurrent !== accentGeneration) return;
          applyUserAccent(accent ?? (manualAccent || null), !isDark);
          accentAutoApplied = accent !== null;
        });
      }
    } else {
      applyUserAccent(manualAccent || null, !isDark);
      accentAutoApplied = false;
    }
  } else {
    applyUserAccent(manualAccent || null, !isDark);
    accentAutoApplied = false;
  }

  const manualUiColor = isDark ? latest?.uiColorDark : latest?.uiColorLight;
  const uiColorCurrent = ++uiColorGeneration;
  if (latest === null) {
    setUserUiColor(null);
    uiColorAutoApplied = false;
  } else if (latest.uiColorAuto === true) {
    const uiColorAsset = (isDark ? latest.backgroundDark : latest.backgroundLight)
      ?? (isDark ? latest.backgroundLight : latest.backgroundDark);
    if (paletteEntry(uiColorAsset)) {
      const resolved = resolveUiColorFromAsset(uiColorAsset, !isDark);
      if (resolved.ready) {
        setUserUiColor(resolved.value ?? (manualUiColor || null));
        uiColorAutoApplied = resolved.value !== null;
      } else {
        if (!uiColorAutoApplied) setUserUiColor(manualUiColor || null);
        void resolveUiColorFromAssetAsync(uiColorAsset, !isDark).then((surface) => {
          if (uiColorCurrent !== uiColorGeneration) return;
          setUserUiColor(surface ?? (manualUiColor || null));
          uiColorAutoApplied = surface !== null;
        });
      }
    } else {
      setUserUiColor(manualUiColor || null);
      uiColorAutoApplied = false;
    }
  } else {
    setUserUiColor(manualUiColor || null);
    uiColorAutoApplied = false;
  }

}

export function resetUserPersonalization(): void {
  generation += 1;
  latest = null;
  const root = document.documentElement;
  for (const key of ACCENT_VARS) root.style.removeProperty(`--color-indigo-${key}`);
  root.style.removeProperty('--user-ui-opacity');
  root.style.removeProperty('--user-secondary-opacity');
  root.style.removeProperty('--user-base-950');
  root.style.removeProperty('--user-base-900');
  root.style.removeProperty('--user-base-800');
  root.style.removeProperty('--user-base-100');
  root.style.removeProperty('--user-secondary-surface-color');
  clearUserGradientColors();
  root.style.removeProperty('--user-mask-opacity');
  root.style.removeProperty('--user-mask-blur');
  root.style.removeProperty('--font-sans');
  delete root.dataset.userUiColor;
  accentAutoApplied = false;
  uiColorAutoApplied = false;
  backgroundToken += 1;
  uiColorGeneration += 1;
  accentGeneration += 1;
  root.classList.remove('user-has-background');
  for (const id of ['user-personalization-bg', 'user-personalization-bg-next']) {
    const background = document.getElementById(id) as HTMLImageElement | null;
    if (background === null) continue;
    background.hidden = true;
    background.removeAttribute('src');
    background.style.removeProperty('filter');
    background.style.removeProperty('transform');
  }
  const mask = document.getElementById('user-personalization-mask') as HTMLElement | null;
  if (mask !== null) mask.hidden = true;
  if (activeFontFace !== null) {
    document.fonts.delete(activeFontFace);
    activeFontFace = null;
  }
  currentPersonalization = null;
  notifyUserAppearanceChanged();
}

export function finishUserAppearanceBoot(): void {
  const loader = document.getElementById('appearance-loader');
  if (loader) loader.hidden = true;
  document.documentElement.classList.remove('appearance-boot');
}
