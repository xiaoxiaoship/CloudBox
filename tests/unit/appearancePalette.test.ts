import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deriveAccentColor,
  deriveGradientColor,
  deriveSurfaceColor,
  extractVibrantColor,
  hexToRgb,
  hslToRgb,
  oklchToRgb,
  relativeLuminance,
  rgbToHex,
  rgbToHsl,
  rgbToOklch,
} from '../../src/shared/appearancePalette.ts';

function pixels(colors: Array<[number, number, number, number?]>): Uint8ClampedArray {
  const data = new Uint8ClampedArray(colors.length * 4);
  colors.forEach(([r, g, b, a], index) => {
    data[index * 4] = r;
    data[index * 4 + 1] = g;
    data[index * 4 + 2] = b;
    data[index * 4 + 3] = a ?? 255;
  });
  return data;
}

describe('vibrant appearance palette', () => {
  it('round-trips RGB through HSL without meaningful drift', () => {
    for (const hex of ['#16a394', '#3366cc', '#ff8800', '#ffffff', '#000000', '#808080']) {
      const rgb = hexToRgb(hex);
      assert.notEqual(rgb, null);
      const roundTripped = rgbToHex(hslToRgb(rgbToHsl(rgb!)));
      assert.equal(roundTripped, hex);
    }
  });

  it('round-trips RGB through OKLCH without meaningful drift', () => {
    for (const hex of ['#16a394', '#3366cc', '#ff8800', '#ffffff', '#000000', '#808080']) {
      const rgb = hexToRgb(hex);
      assert.notEqual(rgb, null);
      assert.equal(rgbToHex(oklchToRgb(rgbToOklch(rgb!))), hex);
    }
  });

  it('prefers a saturated color over a larger neutral area', () => {
    const data = pixels([
      ...Array.from({ length: 60 }, (): [number, number, number] => [128, 128, 128]),
      ...Array.from({ length: 30 }, (): [number, number, number] => [51, 102, 204]),
      ...Array.from({ length: 10 }, (): [number, number, number] => [255, 136, 0]),
    ]);
    assert.equal(extractVibrantColor(data), '#3366cc');
  });

  it('ignores transparent pixels and falls back to the dominant color for grayscale images', () => {
    const data = pixels([
      [255, 0, 0, 0],
      [255, 0, 0, 0],
      [128, 128, 128],
      [128, 128, 128],
      [64, 64, 64],
    ]);
    assert.equal(extractVibrantColor(data), '#808080');
  });

  it('derives a readable accent from a vivid swatch and rejects near-monochrome', () => {
    const accent = deriveAccentColor('#16a394');
    assert.notEqual(accent, null);
    const rgb = hexToRgb(accent!);
    assert.ok(rgb !== null);
    assert.ok(relativeLuminance(rgb!) <= 0.2701);
    const hsl = rgbToHsl(rgb!);
    assert.ok(hsl.s >= 0.5 && hsl.s <= 0.86);
    assert.ok(Math.abs(hsl.h - rgbToHsl(hexToRgb('#16a394')!).h) < 1);
    assert.equal(deriveAccentColor('#808080'), null);
  });

  it('derives clean restrained OKLCH surfaces from the accent hue', () => {
    const dark = deriveSurfaceColor('#3366cc', false);
    const light = deriveSurfaceColor('#3366cc', true);
    assert.notEqual(dark, null);
    assert.notEqual(light, null);
    const source = rgbToOklch(hexToRgb('#3366cc')!);
    const accent = deriveAccentColor('#3366cc');
    assert.notEqual(accent, null);
    const accentOklch = rgbToOklch(hexToRgb(accent!)!);
    const darkOklch = rgbToOklch(hexToRgb(dark!)!);
    const lightOklch = rgbToOklch(hexToRgb(light!)!);
    assert.ok(Math.abs(darkOklch.l - 0.245) < 0.005);
    assert.ok(Math.abs(lightOklch.l - 0.972) < 0.005);
    assert.ok(darkOklch.c >= 0.008 && darkOklch.c <= 0.020);
    assert.ok(lightOklch.c >= 0.002 && lightOklch.c <= 0.006);
    assert.ok(darkOklch.c < source.c * 0.2);
    assert.ok(lightOklch.c < source.c * 0.1);
    const darkHueDelta = ((darkOklch.h - accentOklch.h + 540) % 360) - 180;
    const lightHueDelta = ((lightOklch.h - accentOklch.h + 540) % 360) - 180;
    // The target hue is the accent hue; 8-bit sRGB quantization at very low
    // chroma can move the measured OKLCH hue by a few degrees.
    assert.ok(Math.abs(darkHueDelta) < 8);
    assert.ok(Math.abs(lightHueDelta) < 8);
    const neutral = deriveSurfaceColor('#808080', false);
    assert.notEqual(neutral, null);
    const neutralOklch = rgbToOklch(hexToRgb(neutral!)!);
    assert.ok(neutralOklch.c < 0.0001);
    assert.ok(Math.abs(neutralOklch.l - 0.245) < 0.005);
  });

  it('keeps low-chroma purple and green backgrounds from drifting into muddy brown or olive bases', () => {
    for (const [swatch, oldDark, oldLight] of [
      ['#3b1e43', '#251e22', '#f3f3f7'],
      ['#294a15', '#1c221e', '#f3f4ef'],
    ] as const) {
      const accent = deriveAccentColor(swatch);
      assert.notEqual(accent, null);
      const accentOklch = rgbToOklch(hexToRgb(accent!)!);
      const dark = deriveSurfaceColor(swatch, false)!;
      const light = deriveSurfaceColor(swatch, true)!;
      const darkOklch = rgbToOklch(hexToRgb(dark)!);
      const lightOklch = rgbToOklch(hexToRgb(light)!);
      // Old ±24° shift outputs; the no-shift derivation must not reproduce them.
      assert.notEqual(dark, oldDark);
      assert.notEqual(light, oldLight);
      assert.ok(Math.abs(((darkOklch.h - accentOklch.h + 540) % 360) - 180) < 12);
      assert.ok(Math.abs(((lightOklch.h - accentOklch.h + 540) % 360) - 180) < 12);
      assert.ok(darkOklch.c <= 0.02);
      assert.ok(lightOklch.c <= 0.006);
    }
  });

  it('derives one shared partner colour per mode with a hue shift and rejects neutral accents', () => {
    const accent = '#2563eb';
    const accentOklch = rgbToOklch(hexToRgb(accent)!);
    const dark = deriveGradientColor(accent, false);
    const light = deriveGradientColor(accent, true);
    assert.notEqual(dark, null);
    assert.notEqual(light, null);
    assert.notEqual(dark, accent);
    assert.notEqual(light, accent);
    assert.notEqual(dark, light);
    const darkOklch = rgbToOklch(hexToRgb(dark!)!);
    const lightOklch = rgbToOklch(hexToRgb(light!)!);
    assert.ok(Math.abs(darkOklch.l - 0.3) < 0.005);
    assert.ok(Math.abs(lightOklch.l - 0.9) < 0.005);
    assert.ok(darkOklch.c < accentOklch.c);
    assert.ok(lightOklch.c < accentOklch.c);
    const hueDelta = ((darkOklch.h - accentOklch.h + 540) % 360) - 180;
    assert.ok(Math.abs(hueDelta + 40) < 2);
    assert.equal(deriveGradientColor('#808080', false), null);
  });
});
