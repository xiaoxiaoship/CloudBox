/**
 * Vibrant-style palette extraction shared by the admin UI and the user Web.
 *
 * The algorithm is inspired by Android's Palette / node-vibrant: opaque pixels
 * are quantized into color buckets, then scored by population, saturation and
 * closeness to a target lightness. The most representative vivid swatch is
 * used as the theme accent, and tonal variants of that hue are derived for
 * dark/light UI surfaces.
 */

export interface PaletteRgb {
  r: number;
  g: number;
  b: number;
}

export interface PaletteHsl {
  /** Hue in degrees, 0–360. */
  h: number;
  /** Saturation, 0–1. */
  s: number;
  /** Lightness, 0–1. */
  l: number;
}

export interface PaletteOklch {
  /** Perceptual lightness, 0–1. */
  l: number;
  /** Chroma, 0–~0.4 for sRGB content. */
  c: number;
  /** Hue in degrees, 0–360. */
  h: number;
}

interface ColorBucket {
  count: number;
  r: number;
  g: number;
  b: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function hexToRgb(hex: string): PaletteRgb | null {
  const match = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex.trim());
  if (match === null) return null;
  return {
    r: Number.parseInt(match[1]!, 16),
    g: Number.parseInt(match[2]!, 16),
    b: Number.parseInt(match[3]!, 16),
  };
}

export function rgbToHex(rgb: PaletteRgb): string {
  const channel = (value: number): string =>
    clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
  return `#${channel(rgb.r)}${channel(rgb.g)}${channel(rgb.b)}`;
}

export function rgbToHsl(rgb: PaletteRgb): PaletteHsl {
  const red = clamp(rgb.r, 0, 255) / 255;
  const green = clamp(rgb.g, 0, 255) / 255;
  const blue = clamp(rgb.b, 0, 255) / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const delta = max - min;
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h: number;
  if (max === red) {
    h = (green - blue) / delta + (green < blue ? 6 : 0);
  } else if (max === green) {
    h = (blue - red) / delta + 2;
  } else {
    h = (red - green) / delta + 4;
  }
  return { h: h * 60, s, l };
}

export function hslToRgb(hsl: PaletteHsl): PaletteRgb {
  const h = ((hsl.h % 360) + 360) % 360;
  const s = clamp(hsl.s, 0, 1);
  const l = clamp(hsl.l, 0, 1);
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const x = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - chroma / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) {
    r = chroma;
    g = x;
  } else if (h < 120) {
    r = x;
    g = chroma;
  } else if (h < 180) {
    g = chroma;
    b = x;
  } else if (h < 240) {
    g = x;
    b = chroma;
  } else if (h < 300) {
    r = x;
    b = chroma;
  } else {
    r = chroma;
    b = x;
  }
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

function linearToSrgb(value: number): number {
  const channel = clamp(value, 0, 1);
  return channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
}

function srgbToLinear(value: number): number {
  const channel = clamp(value, 0, 1);
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function normalizeHue(hue: number): number {
  return ((hue % 360) + 360) % 360;
}

/** Convert sRGB (0–255) to OKLCH using the reference Björn Ottosson matrices. */
export function rgbToOklch(rgb: PaletteRgb): PaletteOklch {
  const red = srgbToLinear(rgb.r / 255);
  const green = srgbToLinear(rgb.g / 255);
  const blue = srgbToLinear(rgb.b / 255);
  const lmsL = 0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue;
  const lmsM = 0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue;
  const lmsS = 0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue;
  const lRoot = Math.cbrt(lmsL);
  const mRoot = Math.cbrt(lmsM);
  const sRoot = Math.cbrt(lmsS);
  const l = 0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot;
  const a = 1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot;
  const b = 0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot;
  return {
    l,
    c: Math.hypot(a, b),
    h: normalizeHue((Math.atan2(b, a) * 180) / Math.PI),
  };
}

function oklchToLinearRgb(l: number, c: number, h: number): [number, number, number] {
  const radians = (normalizeHue(h) * Math.PI) / 180;
  const a = c * Math.cos(radians);
  const b = c * Math.sin(radians);
  const lRoot = l + 0.3963377774 * a + 0.2158037573 * b;
  const mRoot = l - 0.1055613458 * a - 0.0638541728 * b;
  const sRoot = l - 0.0894841775 * a - 1.291485548 * b;
  const lmsL = lRoot ** 3;
  const lmsM = mRoot ** 3;
  const lmsS = sRoot ** 3;
  return [
    4.0767416621 * lmsL - 3.3077115913 * lmsM + 0.2309699292 * lmsS,
    -1.2684380046 * lmsL + 2.6097574011 * lmsM - 0.3413193965 * lmsS,
    -0.0041960863 * lmsL - 0.7034186147 * lmsM + 1.707614701 * lmsS,
  ];
}

/**
 * Convert OKLCH to sRGB. If the requested chroma is outside the sRGB gamut,
 * keep OKLCH lightness and hue constant and reduce chroma until it fits.
 */
export function oklchToRgb(color: PaletteOklch): PaletteRgb {
  const l = clamp(color.l, 0, 1);
  const h = normalizeHue(color.h);
  let c = Math.max(0, color.c);
  const inGamut = (chroma: number): boolean =>
    oklchToLinearRgb(l, chroma, h).every((value) => value >= -0.0001 && value <= 1.0001);
  if (!inGamut(c)) {
    let low = 0;
    let high = c;
    for (let index = 0; index < 18; index += 1) {
      const middle = (low + high) / 2;
      if (inGamut(middle)) low = middle;
      else high = middle;
    }
    c = low;
  }
  const [red, green, blue] = oklchToLinearRgb(l, c, h);
  return {
    r: linearToSrgb(red) * 255,
    g: linearToSrgb(green) * 255,
    b: linearToSrgb(blue) * 255,
  };
}

/** WCAG relative luminance, used to keep accents readable under white text. */
export function relativeLuminance(rgb: PaletteRgb): number {
  const linear = (value: number): number => {
    const channel = clamp(value, 0, 255) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgb.r) + 0.7152 * linear(rgb.g) + 0.0722 * linear(rgb.b);
}

/**
 * Pick the most vibrant swatch from RGBA pixels.
 *
 * Tiers keep the result vivid when the image has colorful areas, while still
 * producing a representative swatch for near-monochrome images.
 */
export function extractVibrantColor(pixels: ArrayLike<number>, targetLightness = 0.5): string | null {
  const buckets = new Map<number, ColorBucket>();
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    if ((pixels[index + 3] ?? 0) < 128) continue;
    const r = pixels[index] ?? 0;
    const g = pixels[index + 1] ?? 0;
    const b = pixels[index + 2] ?? 0;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = { count: 0, r: 0, g: 0, b: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
  }
  if (buckets.size === 0) return null;

  let maxCount = 0;
  for (const bucket of buckets.values()) {
    if (bucket.count > maxCount) maxCount = bucket.count;
  }
  const target = clamp(targetLightness, 0, 1);
  const tiers: ReadonlyArray<readonly [number, number, number]> = [
    [0.38, 0.18, 0.86],
    [0.18, 0.12, 0.9],
    [0, 0, 1],
  ];
  for (const [minSaturation, minLightness, maxLightness] of tiers) {
    let bestColor: PaletteRgb | null = null;
    let bestScore = -1;
    for (const bucket of buckets.values()) {
      const color: PaletteRgb = {
        r: bucket.r / bucket.count,
        g: bucket.g / bucket.count,
        b: bucket.b / bucket.count,
      };
      const hsl = rgbToHsl(color);
      if (hsl.s < minSaturation || hsl.l < minLightness || hsl.l > maxLightness) continue;
      const lightnessFit = Math.max(0, 1 - Math.abs(hsl.l - target) / 0.52);
      const saturationFit = Math.min(1, hsl.s / 0.85);
      const populationFit = bucket.count / maxCount;
      const score = bucket.count * (0.24 * lightnessFit + 0.52 * saturationFit + 0.24 * populationFit);
      if (score > bestScore) {
        bestScore = score;
        bestColor = color;
      }
    }
    if (bestColor !== null) return rgbToHex(bestColor);
  }
  return null;
}

/**
 * Turn the vibrant swatch into an accent that stays vivid enough for buttons
 * while keeping white text readable. Returns null for near-monochrome input.
 */
export function deriveAccentColor(vibrantHex: string): string | null {
  const rgb = hexToRgb(vibrantHex);
  if (rgb === null) return null;
  const hsl = rgbToHsl(rgb);
  if (hsl.s < 0.16) return null;
  const saturation = clamp(hsl.s, 0.5, 0.86);
  let lightness = clamp(hsl.l, 0.34, 0.5);
  let color = hslToRgb({ h: hsl.h, s: saturation, l: lightness });
  while (relativeLuminance(color) > 0.27 && lightness > 0.2) {
    lightness = Math.max(0.2, lightness - 0.01);
    color = hslToRgb({ h: hsl.h, s: saturation, l: lightness });
  }
  return rgbToHex(color);
}

/**
 * Derive a tonal surface color for the current theme from the vibrant swatch.
 *
 * UI surfaces are generated in OKLCH, where equal steps of L and C better match
 * human perception than HSL. Use the cleaned accent hue as the source instead of
 * shifting the raw swatch hue: at the low chroma used for large surfaces, a hue
 * shift easily turns purple into muddy brown or green into olive. Keeping the
 * cleaned hue, lowering chroma strongly and separating lightness keeps the
 * surface clean and distinct from the vivid accent. Near-monochrome input still
 * produces a neutral surface so automatic mode remains active.
 */
export function deriveSurfaceColor(vibrantHex: string, isLight: boolean): string | null {
  const rgb = hexToRgb(vibrantHex);
  if (rgb === null) return null;
  const accentHex = deriveAccentColor(vibrantHex);
  const accentRgb = accentHex === null ? null : hexToRgb(accentHex);
  const accent = accentRgb === null ? null : rgbToOklch(accentRgb);
  const lightness = isLight ? 0.972 : 0.245;
  if (accent === null) {
    return rgbToHex(oklchToRgb({ l: lightness, c: 0, h: 0 }));
  }
  const chroma = isLight
    ? clamp(accent.c * 0.03, 0.002, 0.006)
    : clamp(accent.c * 0.1, 0.008, 0.02);
  return rgbToHex(oklchToRgb({
    l: lightness,
    c: chroma,
    h: accent.h,
  }));
}

/**
 * Derive the single shared counterpart colour used by all built-in gradients.
 * Dark mode lands on a deep, safe page base; light mode lands on a soft pastel.
 * A hue shift and lower chroma keep it distinct from the accent. Returns null
 * for near-monochrome accents so callers can keep their manual/default fallback.
 */
export function deriveGradientColor(accentHex: string, isLight: boolean): string | null {
  const rgb = hexToRgb(accentHex);
  if (rgb === null) return null;
  const accent = rgbToOklch(rgb);
  if (accent.c < 0.018) return null;
  return rgbToHex(oklchToRgb({
    l: isLight ? 0.9 : 0.3,
    c: clamp(accent.c * (isLight ? 0.3 : 0.28), isLight ? 0.02 : 0.025, isLight ? 0.065 : 0.08),
    h: accent.h - 40,
  }));
}
