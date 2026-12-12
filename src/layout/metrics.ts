/**
 * Font metrics for layout, cached per font variant.
 *
 * Words are measured by the core's shaper, the same one that draws them, so
 * kerning and ligatures are counted and a line ends exactly where layout put
 * its end. The space between two words in one style is measured with its
 * neighbors too: many fonts kern "A" or "Y" against a space. What decides
 * that kerning is the glyphs on either side, which aren't always the letters
 * (a word starting with "fi" begins with a ligature), so each measured string
 * comes back with the glyphs at its ends, and gaps are cached by those.
 *
 * Widths are stored in ems, so one cache serves every size. Shaped strings are
 * kept per string, bounded the way the core bounds its word cache, and new
 * strings cross into WASM in one batch per font and paragraph. Single
 * characters, needed only to break inside a word, have a cache of their own
 * that can't outgrow the fonts in use.
 */

import { SaurioError, messageOf } from "../errors.ts";
import { measureGaps, measureShaped, measureText, verticalMetrics } from "../runtime/wasm.ts";

/** Lead surrogates sit in this range of UTF-16 code units. */
const LEAD_SURROGATE_MIN = 0xd800;
const LEAD_SURROGATE_MAX = 0xdbff;

/** Shaped strings kept per variant. Past this the cache starts over. */
const MAX_SHAPED = 32_768;

/** Separates strings in one batch for the core; layout never measures one. */
const BATCH_SEPARATOR = "\n";

/** How many numbers the core returns for each measured string. */
const NUMBERS_PER_STRING = 3;

/**
 * Glyph ids fit in 16 bits and -1 stands for "no glyph", so an edge plus one
 * is below this, and two of them pack into one number.
 */
const EDGE_RADIX = 0x10001;

/** A string as the shaper measured it. */
export interface Shaped {
  /** Its width in ems. */
  readonly width: number;
  /** The ids of the glyphs it begins and ends with, or -1 without glyphs. */
  readonly first: number;
  readonly last: number;
}

/** One font in one style. */
export interface FontVariant {
  readonly family: string;
  readonly bold: boolean;
  readonly italic: boolean;
  /** Top of the tallest glyphs above the baseline, in ems. */
  readonly ascender: number;
  /** Bottom of the lowest glyphs below the baseline, in ems. Positive. */
  readonly descender: number;
  /** Advance of each code point on its own, in ems. */
  readonly widths: Map<number, number>;
  /** Each measured string. */
  readonly shaped: Map<string, Shaped>;
  /** Width in ems of the space between two glyphs, kerning included, by `gapKey`. */
  readonly gaps: Map<number, number>;
}

const variants = new Map<string, FontVariant>();

/** The cached variant for a font and style. Throws on an unknown font. */
export function fontVariant(family: string, bold: boolean, italic: boolean): FontVariant {
  const key = `${family}|${bold}|${italic}`;
  let variant = variants.get(key);
  if (variant === undefined) {
    try {
      const [ascender = 1, descender = 0] = verticalMetrics(family, bold, italic);
      variant = {
        family,
        bold,
        italic,
        ascender,
        descender,
        widths: new Map(),
        shaped: new Map(),
        gaps: new Map(),
      };
    } catch (cause) {
      throw new SaurioError("font", messageOf(cause), { cause });
    }
    variants.set(key, variant);
  }
  return variant;
}

/** Drop a family's cached metrics, after its files changed. */
export function forgetFontMetrics(family: string): void {
  for (const [key, variant] of variants) {
    if (variant.family === family) variants.delete(key);
  }
}

// ─── Shaped widths ───────────────────────────────────────────────────────────

/** Measure every string in `texts` not cached yet, in one call to the core. */
export function measureAll(variant: FontVariant, texts: Iterable<string>): void {
  const missing = new Set<string>();
  for (const text of texts) {
    if (!variant.shaped.has(text)) missing.add(text);
  }
  if (missing.size === 0) return;

  const list = [...missing];
  const numbers = measureShaped(
    variant.family,
    variant.bold,
    variant.italic,
    list.join(BATCH_SEPARATOR),
  );
  if (variant.shaped.size + list.length > MAX_SHAPED) variant.shaped.clear();
  for (const [index, text] of list.entries()) {
    const at = index * NUMBERS_PER_STRING;
    variant.shaped.set(text, {
      width: numbers[at] ?? 0,
      first: numbers[at + 1] ?? -1,
      last: numbers[at + 2] ?? -1,
    });
  }
}

const NOTHING: Shaped = { width: 0, first: -1, last: -1 };

/** `text` as the shaper measures it, from the cache or the core. */
export function shapedOf(variant: FontVariant, text: string): Shaped {
  let shaped = variant.shaped.get(text);
  if (shaped === undefined) {
    measureAll(variant, [text]);
    shaped = variant.shaped.get(text) ?? NOTHING;
  }
  return shaped;
}

/** The width of `text` in points, as it will be drawn. */
export function shapedWidth(variant: FontVariant, text: string, size: number): number {
  return shapedOf(variant, text).width * size;
}

/**
 * What a gap is cached by: the glyph the word before it ends with and the
 * glyph the word after it begins with. One number, so the hot path builds no
 * strings.
 */
export function gapKey(before: Shaped, after: Shaped): number {
  return (before.last + 1) * EDGE_RADIX + after.first + 1;
}

/**
 * Measure gaps not cached yet, in one call to the core. Each entry of `pairs`
 * is two words with a space between them, drawn in one string in this
 * variant, and `keys` holds each pair's `gapKey`. A gap is the space itself
 * plus whatever kerning it gets from the glyphs on either side.
 */
export function measureGapsOf(
  variant: FontVariant,
  pairs: readonly string[],
  keys: readonly number[],
): void {
  if (pairs.length === 0) return;
  const widths = measureGaps(
    variant.family,
    variant.bold,
    variant.italic,
    pairs.join(BATCH_SEPARATOR),
  );
  if (variant.gaps.size + pairs.length > MAX_SHAPED) variant.gaps.clear();
  for (const [index, key] of keys.entries()) variant.gaps.set(key, widths[index] ?? 0);
}

// ─── Single characters ───────────────────────────────────────────────────────

function learn(variant: FontVariant, codePoints: ReadonlySet<number>): void {
  const list = [...codePoints];
  const widths = measureText(
    variant.family,
    variant.bold,
    variant.italic,
    String.fromCodePoint(...list),
  );

  let at = 0;
  for (const codePoint of list) {
    variant.widths.set(codePoint, widths[at] ?? 0);
    at += codePoint > 0xffff ? 2 : 1;
  }
}

function sum(variant: FontVariant, text: string, unknown: Set<number> | null): number {
  let total = 0;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    let codePoint = unit;
    if (unit >= LEAD_SURROGATE_MIN && unit <= LEAD_SURROGATE_MAX) {
      codePoint = text.codePointAt(index) ?? unit;
      if (codePoint > 0xffff) index++;
    }
    const width = variant.widths.get(codePoint);
    if (width !== undefined) total += width;
    else unknown?.add(codePoint);
  }
  return total;
}

/**
 * The advance of `character` in points, on its own: no kerning, no
 * ligatures. Only for deciding where to break inside a word or a code line;
 * the pieces that come out are measured with `shapedWidth`.
 */
export function advanceWidth(variant: FontVariant, character: string, size: number): number {
  const unknown = new Set<number>();
  const total = sum(variant, character, unknown);
  if (unknown.size === 0) return total * size;

  learn(variant, unknown);
  return sum(variant, character, null) * size;
}
