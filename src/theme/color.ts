/**
 * Color math for the theme. Palettes are derived in OKLCH, where a given
 * lightness looks equally light at every hue, so colors generated from one
 * seed stay balanced. The conversions are Björn Ottosson's published matrices.
 */

import type { Rgba } from "../protocol.ts";

/** A color in OKLCH: lightness 0–1, chroma ~0–0.4, hue in degrees. */
export interface Oklch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

/** Below this chroma a color reads as gray and its hue means nothing. */
const ACHROMATIC_CHROMA = 0.02;

/** How much chroma one step of the gamut search removes. */
const GAMUT_STEP = 0.005;

/** Rounding noise allowed at the edge of the gamut, so pure colors survive. */
const GAMUT_TOLERANCE = 1e-4;

// ─── Parsing ─────────────────────────────────────────────────────────────────

/** Parse `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`. Returns `null` otherwise. */
export function parseHex(value: string): Rgba | null {
  if (!/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return null;

  const digits = value.slice(1);
  const short = digits.length <= 4;
  const channel = (index: number): number =>
    short
      ? Number.parseInt(digits.charAt(index).repeat(2), 16)
      : Number.parseInt(digits.slice(index * 2, index * 2 + 2), 16);

  const hasAlpha = digits.length === 4 || digits.length === 8;
  return [channel(0), channel(1), channel(2), hasAlpha ? channel(3) / 255 : 1];
}

// ─── OKLCH conversion ────────────────────────────────────────────────────────

function toLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function fromLinear(value: number): number {
  return value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
}

/** Convert sRGB to OKLCH. Alpha is dropped. */
export function toOklch(color: Rgba): Oklch {
  const r = toLinear(color[0]);
  const g = toLinear(color[1]);
  const b = toLinear(color[2]);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bAxis = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const hue = (Math.atan2(bAxis, a) * 180) / Math.PI;
  return { l: lightness, c: Math.hypot(a, bAxis), h: hue < 0 ? hue + 360 : hue };
}

function oklchToLinear({ l, c, h }: Oklch): readonly [number, number, number] {
  const radians = (h * Math.PI) / 180;
  const a = c * Math.cos(radians);
  const b = c * Math.sin(radians);

  const lCone = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mCone = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const sCone = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;

  return [
    4.0767416621 * lCone - 3.3077115913 * mCone + 0.2309699292 * sCone,
    -1.2684380046 * lCone + 2.6097574011 * mCone - 0.3413193965 * sCone,
    -0.0041960863 * lCone - 0.7034186147 * mCone + 1.707614701 * sCone,
  ];
}

/**
 * Convert OKLCH to sRGB. A color outside the sRGB gamut loses chroma until it
 * fits, which keeps its hue and lightness instead of clipping a channel.
 */
export function fromOklch(color: Oklch, alpha = 1): Rgba {
  let chroma = color.c;
  let linear = oklchToLinear({ ...color, c: chroma });
  const outside = (value: number): boolean =>
    value < -GAMUT_TOLERANCE || value > 1 + GAMUT_TOLERANCE;
  while (chroma > 0 && linear.some(outside)) {
    chroma = Math.max(0, chroma - GAMUT_STEP);
    linear = oklchToLinear({ ...color, c: chroma });
  }

  const channel = (value: number): number =>
    Math.round(Math.min(1, Math.max(0, fromLinear(Math.max(0, value)))) * 255);
  return [channel(linear[0]), channel(linear[1]), channel(linear[2]), alpha];
}

// ─── Operations ──────────────────────────────────────────────────────────────

/** Blend two colors in OKLCH. `amount` 0 gives `from`, 1 gives `to`. */
export function mix(from: Rgba, to: Rgba, amount: number): Rgba {
  const a = toOklch(from);
  const b = toOklch(to);

  // A gray has no meaningful hue, so the blend takes the other color's.
  const hueFrom = a.c < ACHROMATIC_CHROMA ? b.h : a.h;
  const hueTo = b.c < ACHROMATIC_CHROMA ? a.h : b.h;
  const delta = ((hueTo - hueFrom + 540) % 360) - 180;

  return fromOklch({
    l: a.l + (b.l - a.l) * amount,
    c: a.c + (b.c - a.c) * amount,
    h: hueFrom + delta * amount,
  });
}

/** Set a color's alpha. */
export function withAlpha(color: Rgba, alpha: number): Rgba {
  return [color[0], color[1], color[2], alpha];
}

function relativeLuminance(color: Rgba): number {
  return 0.2126 * toLinear(color[0]) + 0.7152 * toLinear(color[1]) +
    0.0722 * toLinear(color[2]);
}

/** WCAG contrast ratio, from 1 (identical) to 21 (black on white). */
export function contrast(a: Rgba, b: Rgba): number {
  const light = relativeLuminance(a);
  const dark = relativeLuminance(b);
  return (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
}
