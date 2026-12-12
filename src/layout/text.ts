/**
 * Text layout: styled runs in, positioned lines out.
 *
 * A paragraph is a list of runs, so plain and rich text share one code path. A
 * word may span runs ("re" + bold "do"), and lines only break at whitespace
 * (never at a non-breaking space), unless a single word is wider than the line. Words with the same style are
 * merged back into one element, which keeps the PDF small and lets the shaper
 * see whole lines. Line breaking assumes left-to-right text.
 */

import { finite, positive } from "../errors.ts";
import type { Element, Rgba } from "../protocol.ts";
import type { Box, Split } from "./box.ts";
import {
  advanceWidth,
  type FontVariant,
  gapKey,
  measureAll,
  measureGapsOf,
  type Shaped,
  shapedOf,
  shapedWidth,
} from "./metrics.ts";

/** Below the baseline, in ems. */
const UNDERLINE_OFFSET = 0.12;
/** Above the baseline, in ems. */
const STRIKE_OFFSET = 0.3;
const DECORATION_WIDTH = 0.06;
/** A page break keeps at least this many lines of a paragraph on each side. */
const MIN_LINES_PER_SIDE = 2;

/** Horizontal alignment of lines. */
export type Align = "left" | "center" | "right" | "justify";

/** The fully resolved look of a run. */
export interface RunStyle {
  readonly variant: FontVariant;
  readonly size: number;
  readonly color: Rgba;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly link: string | null;
}

/** Text in one style. */
export interface Run {
  readonly text: string;
  readonly style: RunStyle;
}

/** How to set a paragraph. */
export interface TextSettings {
  /** Available width in points. */
  readonly width: number;
  /** Line height as a multiple of the font size. */
  readonly lineHeight: number;
  readonly align: Align;
  /** Keep spaces and line breaks exactly as written, as code needs. */
  readonly preformatted?: boolean;
}

/** Measured text. */
interface Piece extends Run {
  readonly width: number;
}

/** A word, or a word's pieces in different styles. */
interface Word {
  readonly pieces: readonly Piece[];
  readonly width: number;
  /** Width of the space in front of it. */
  readonly space: number;
}

/** Text at a position inside a line. */
interface Fragment extends Piece {
  readonly x: number;
}

/** One finished line. */
interface Line {
  readonly fragments: readonly Fragment[];
}

// ─── Words ───────────────────────────────────────────────────────────────────

type Token = Word | "break";

const NEWLINE = 0x0a;

/** The space on its own, as measured between words that aren't drawn together. */
const SPACE = " ";

/** Two of the spaces Unicode marks as non-breaking: they glue their neighbors. */
const NO_BREAK_SPACE = 0xa0;
const FIGURE_SPACE = 0x2007;

/**
 * The code units a line may break at: what `\s` matches, minus the
 * non-breaking spaces (the two above, the narrow one at U+202F and the
 * zero-width one at U+FEFF), which stay inside their word ("100 km", "20 %")
 * and are drawn as themselves. Checked by hand because a regex per piece, and
 * `matchAll`'s array per token, were most of tokenizing's cost.
 */
function isWhitespace(code: number): boolean {
  if (code > 0x20 && code <= NO_BREAK_SPACE) return false;
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a && code !== FIGURE_SPACE) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x205f ||
    code === 0x3000
  );
}

/** A word, or the part of one in a single style. */
interface Segment {
  readonly text: string;
  readonly style: RunStyle;
  /** Continues the previous segment's word instead of starting a new one. */
  readonly continues: boolean;
  /** The style of the space in front, or `null` when there's none. */
  readonly space: RunStyle | null;
  /**
   * The text of the segment before, when a space separates the two and both
   * are in `space`'s style: they're drawn as one string, so the space gets
   * kerning from the glyphs on either side. `null` measures a plain space.
   */
  readonly before: string | null;
}

/** Split runs into word segments and line breaks, noting what each gap joins. */
function segment(runs: readonly Run[]): (Segment | "break")[] {
  const segments: (Segment | "break")[] = [];
  let previous: Segment | null = null; // since the last line break
  let space: RunStyle | null = null; // whitespace since the last segment

  for (const run of runs) {
    const { text, style } = run;
    let index = 0;
    while (index < text.length) {
      const code = text.charCodeAt(index);
      if (code === NEWLINE) {
        segments.push("break");
        previous = null;
        space = null;
        index++;
        continue;
      }
      if (isWhitespace(code)) {
        space = style;
        index++;
        continue;
      }

      let end = index + 1;
      while (end < text.length && !isWhitespace(text.charCodeAt(end))) end++;
      const piece = text.slice(index, end);
      index = end;

      if (previous !== null && space === null && previous.style === style) {
        // One word split across runs of one style is drawn whole, so it's
        // measured whole.
        const merged: Segment = { ...(previous satisfies Segment), text: previous.text + piece };
        segments[segments.length - 1] = merged;
        previous = merged;
        continue;
      }

      // The previous word, when the space between them is drawn in one string.
      const joined = space !== null && previous?.style === style ? previous : null;
      const current: Segment = {
        text: piece,
        style,
        continues: previous !== null && space === null,
        space: joined === null ? space : style,
        before: joined === null ? null : joined.text,
      };
      segments.push(current);
      previous = current;
      space = null;
    }
  }
  return segments;
}

/** Measure every segment the cache doesn't hold yet, in one batch per font. */
function warm(segments: readonly (Segment | "break")[]): void {
  const missing = new Map<FontVariant, string[]>();
  for (const item of segments) {
    if (item === "break" || item.style.variant.shaped.has(item.text)) continue;
    const list = missing.get(item.style.variant);
    if (list === undefined) missing.set(item.style.variant, [item.text]);
    else list.push(item.text);
  }
  for (const [variant, texts] of missing) measureAll(variant, texts);
}

/** Gaps waiting to be measured in one font. */
interface PendingGaps {
  readonly pairs: string[];
  readonly keys: Set<number>;
  /** Every segment whose gap is one of `keys`, with that key and its size. */
  readonly wanted: { readonly index: number; readonly key: number; readonly size: number }[];
}

interface Measures {
  readonly widths: Float64Array;
  readonly gaps: Float64Array;
}

/**
 * One pass over the segments: each width from the cache, and each gap from
 * the glyphs its two words meet with. Gaps not cached yet are measured at the
 * end, in one batch per font. A word not cached yet ends the pass with `null`
 * unless `complete` is set, which measures it on the spot.
 */
function measurePass(
  segments: readonly (Segment | "break")[],
  complete: boolean,
): Measures | null {
  const widths = new Float64Array(segments.length);
  const gaps = new Float64Array(segments.length);
  let pending: Map<FontVariant, PendingGaps> | null = null;
  // The segment before on this line, which `before` names when it's set.
  let previous: Shaped | undefined;

  for (let index = 0; index < segments.length; index++) {
    const item = segments[index];
    if (item === undefined || item === "break") {
      previous = undefined;
      continue;
    }
    let shape = item.style.variant.shaped.get(item.text);
    if (shape === undefined) {
      if (!complete) return null;
      shape = shapedOf(item.style.variant, item.text);
    }
    widths[index] = shape.width * item.style.size;

    const { space } = item;
    if (space !== null) {
      const { variant, size } = space;
      if (item.before === null || previous === undefined) {
        gaps[index] = shapedWidth(variant, SPACE, size);
      } else {
        const key = gapKey(previous, shape);
        const gap = variant.gaps.get(key);
        if (gap !== undefined) {
          gaps[index] = gap * size;
        } else {
          pending ??= new Map();
          let waiting = pending.get(variant);
          if (waiting === undefined) {
            waiting = { pairs: [], keys: new Set(), wanted: [] };
            pending.set(variant, waiting);
          }
          if (!waiting.keys.has(key)) {
            waiting.keys.add(key);
            waiting.pairs.push(`${item.before} ${item.text}`);
          }
          waiting.wanted.push({ index, key, size });
        }
      }
    }
    previous = shape;
  }

  if (pending !== null) {
    for (const [variant, waiting] of pending) {
      measureGapsOf(variant, waiting.pairs, [...waiting.keys]);
      for (const { index, key, size } of waiting.wanted) {
        gaps[index] = (variant.gaps.get(key) ?? 0) * size;
      }
    }
  }
  return { widths, gaps };
}

/**
 * Widths of each segment and of the gap in front of it. Text seen before
 * takes one pass and one cache lookup per number. Otherwise the new words are
 * measured first, in one batch per font, since a gap is cached by the glyphs
 * its two words meet with.
 */
function measureSegments(segments: readonly (Segment | "break")[]): Measures {
  const cached = measurePass(segments, false);
  if (cached !== null) return cached;
  warm(segments);
  return measurePass(segments, true) ?? { widths: new Float64Array(0), gaps: new Float64Array(0) };
}

function tokenize(runs: readonly Run[]): Token[] {
  const segments = segment(runs);
  const { widths, gaps } = measureSegments(segments);

  const tokens: Token[] = [];
  for (let index = 0; index < segments.length; index++) {
    const item = segments[index];
    if (item === undefined) continue;
    if (item === "break") {
      tokens.push("break");
      continue;
    }
    const width = widths[index] ?? 0;
    const piece = { text: item.text, style: item.style, width };
    const last = tokens.at(-1);
    if (item.continues && last !== undefined && last !== "break") {
      tokens[tokens.length - 1] = {
        pieces: [...last.pieces, piece],
        width: last.width + width,
        space: last.space,
      };
    } else {
      tokens.push({ pieces: [piece], width, space: gaps[index] ?? 0 });
    }
  }
  return tokens;
}

/**
 * Cut a word wider than a line into line-sized chunks, between code points.
 * Where to cut is decided per character; each chunk is then measured whole.
 */
function chop(word: Word, width: number): Word[] {
  const chunks: Word[] = [];
  let pieces: Piece[] = [];
  let used = 0;

  const keep = (text: string, style: RunStyle): void => {
    if (text === "") return;
    pieces.push({ text, style, width: shapedWidth(style.variant, text, style.size) });
  };
  const close = (): void => {
    const total = pieces.reduce((sum, piece) => sum + piece.width, 0);
    chunks.push({ pieces, width: total, space: 0 });
    pieces = [];
    used = 0;
  };

  for (const piece of word.pieces) {
    const { variant, size } = piece.style;
    let text = "";
    for (const character of piece.text) {
      const advance = advanceWidth(variant, character, size);
      if (used + advance > width && used > 0) {
        keep(text, piece.style);
        close();
        text = "";
      }
      text += character;
      used += advance;
    }
    keep(text, piece.style);
  }
  close();
  return chunks;
}

// ─── Lines ───────────────────────────────────────────────────────────────────

interface RawLine {
  readonly words: readonly Word[];
  /** Last line of a paragraph: never stretched by `justify`. */
  readonly ends: boolean;
}

function breakLines(tokens: readonly Token[], width: number): RawLine[] {
  const lines: RawLine[] = [];
  let words: Word[] = [];
  let used = 0;

  const flush = (ends: boolean): void => {
    lines.push({ words, ends });
    words = [];
    used = 0;
  };

  for (const token of tokens) {
    if (token === "break") {
      flush(true);
      continue;
    }

    const space = words.length > 0 ? token.space : 0;
    if (used + space + token.width <= width) {
      words.push(token);
      used += space + token.width;
      continue;
    }

    if (words.length > 0) flush(false);

    if (token.width > width) {
      const chunks = chop(token, width);
      const last = chunks.pop();
      for (const chunk of chunks) {
        words = [chunk];
        flush(false);
      }
      if (last !== undefined) {
        words = [last];
        used = last.width;
      }
    } else {
      words = [{ ...token, space: 0 }];
      used = token.width;
    }
  }

  flush(true);
  return lines;
}

function sameLook(a: Run, b: Run): boolean {
  return a.style === b.style;
}

function placeWords(line: RawLine, width: number, align: Align): Line {
  const { words } = line;
  const natural = words.reduce(
    (total, word, index) => total + word.width + (index > 0 ? word.space : 0),
    0,
  );

  const stretch = align === "justify" && !line.ends && words.length > 1;
  const extra = stretch ? (width - natural) / (words.length - 1) : 0;
  const offset = align === "center"
    ? (width - natural) / 2
    : align === "right"
    ? width - natural
    : 0;

  const fragments: Fragment[] = [];
  let x = Math.max(0, offset);

  for (const [index, word] of words.entries()) {
    const gap = index > 0 ? word.space + extra : 0;
    x += gap;

    for (const [pieceIndex, piece] of word.pieces.entries()) {
      const previous = fragments.at(-1);
      const continues = !stretch && previous !== undefined && sameLook(previous, piece);

      if (continues) {
        const joiner = pieceIndex === 0 && gap > 0 ? " " : "";
        fragments[fragments.length - 1] = {
          ...previous,
          text: previous.text + joiner + piece.text,
          width: x + piece.width - previous.x,
        };
      } else {
        fragments.push({ ...piece, x });
      }
      x += piece.width;
    }
  }
  return { fragments };
}

// ─── Preformatted text ───────────────────────────────────────────────────────

function preformattedLines(runs: readonly Run[], width: number): Line[] {
  const lines: Line[] = [];
  for (const run of runs) {
    const { variant, size } = run.style;
    for (const row of run.text.split("\n")) {
      let text = "";
      let used = 0;
      // Wrap per character, then measure each line as it will be drawn.
      const line = (text: string): Line => ({
        fragments: text === ""
          ? []
          : [{ ...run, text, x: 0, width: shapedWidth(variant, text, size) }],
      });
      for (const character of row) {
        const advance = advanceWidth(variant, character, size);
        if (used + advance > width && text !== "") {
          lines.push(line(text));
          text = "";
          used = 0;
        }
        text += character;
        used += advance;
      }
      lines.push(line(text));
    }
  }
  return lines;
}

// ─── Text box ────────────────────────────────────────────────────────────────

function drawFragment(out: Element[], fragment: Fragment, x: number, baseline: number): void {
  const { variant, size, color, underline, strike, link } = fragment.style;
  const left = x + fragment.x;

  out.push({
    text: {
      text: fragment.text,
      x: left,
      y: baseline,
      font: variant.family,
      size,
      bold: variant.bold,
      italic: variant.italic,
      color,
    },
  });

  const rule = (y: number): void => {
    out.push({
      line: {
        x1: left,
        y1: y,
        x2: left + fragment.width,
        y2: y,
        stroke: { color, width: size * DECORATION_WIDTH },
      },
    });
  };
  if (underline) rule(baseline + size * UNDERLINE_OFFSET);
  if (strike) rule(baseline - size * STRIKE_OFFSET);

  if (link !== null) {
    const ascent = variant.ascender * size;
    out.push({
      link: {
        url: link,
        x: left,
        y: baseline - ascent,
        width: fragment.width,
        height: ascent + variant.descender * size,
      },
    });
  }
}

/** Set text. Implements `Box`, so it paginates like everything else. */
export class TextBox implements Box {
  private readonly lines: readonly Line[];
  readonly lineBox: number;
  /** From the top of a line down to its baseline. */
  private readonly baseline: number;

  constructor(lines: readonly Line[], lineBox: number, baseline: number) {
    this.lines = lines;
    this.lineBox = lineBox;
    this.baseline = baseline;
  }

  get height(): number {
    return this.lines.length * this.lineBox;
  }

  get minHead(): number {
    return Math.min(this.lines.length, MIN_LINES_PER_SIDE) * this.lineBox;
  }

  draw(out: Element[], x: number, y: number): void {
    for (const [index, line] of this.lines.entries()) {
      const baseline = y + index * this.lineBox + this.baseline;
      for (const fragment of line.fragments) drawFragment(out, fragment, x, baseline);
    }
  }

  /** Divide after `count` lines. Either side may come out empty. */
  take(count: number): readonly [TextBox, TextBox] {
    const box = (lines: readonly Line[]): TextBox => new TextBox(lines, this.lineBox, this.baseline);
    return [box(this.lines.slice(0, count)), box(this.lines.slice(count))];
  }

  split(height: number): Split | null {
    const total = this.lines.length;
    if (total * this.lineBox <= height) return [this, null];

    let count = Math.floor(height / this.lineBox);
    if (total >= MIN_LINES_PER_SIDE * 2) {
      count = Math.min(count, total - MIN_LINES_PER_SIDE);
      if (count < MIN_LINES_PER_SIDE) return null;
    }
    if (count < 1) return null;
    return this.take(count);
  }
}

/** Set runs into lines. */
export function layoutText(runs: readonly Run[], settings: TextSettings): TextBox {
  const { align } = settings;
  const width = finite("text width", settings.width);
  const lineHeight = positive("line height", settings.lineHeight);

  const lines = settings.preformatted === true
    ? preformattedLines(runs, width)
    : breakLines(tokenize(runs), width).map((line) => placeWords(line, width, align));

  // The tallest run sets the line, and half-leading centers the glyphs in it,
  // the way CSS does: the first line sits inside its box, not above the cursor.
  let size = 0;
  let ascender = 0;
  let descender = 0;
  for (const { style } of runs) {
    size = Math.max(size, style.size);
    ascender = Math.max(ascender, style.variant.ascender * style.size);
    descender = Math.max(descender, style.variant.descender * style.size);
  }
  const lineBox = size * lineHeight;
  const baseline = (lineBox - ascender - descender) / 2 + ascender;

  return new TextBox(lines, lineBox, baseline);
}

/** The narrowest and widest width `runs` can usefully take, ignoring breaks. */
export function naturalWidth(runs: readonly Run[]): { readonly min: number; readonly max: number } {
  let min = 0;
  let max = 0;
  let line = 0;
  for (const token of tokenize(runs)) {
    if (token === "break") {
      max = Math.max(max, line);
      line = 0;
      continue;
    }
    min = Math.max(min, token.width);
    line += (line > 0 ? token.space : 0) + token.width;
  }
  return { min, max: Math.max(max, line) };
}
