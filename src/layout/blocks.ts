/**
 * The block types, except tables. Each is a generator that lays out one piece
 * of content and returns a stack item, leaving pagination to the boxes.
 */

import type { ImageSource } from "../images.ts";
import type { Work } from "../scheduler.ts";
import { nonNegative, positive, SaurioError } from "../errors.ts";
import type { Color } from "../theme/theme.ts";
import {
  Atom,
  type Box,
  Frame,
  Gap,
  type Insets,
  Row,
  type Slot,
  Stack,
  type StackItem,
} from "./box.ts";
import type { Block, Inline, LayoutEnv, TextStyle } from "./env.ts";
import { type Align, layoutText, naturalWidth, type TextSettings } from "./text.ts";

/** Style options shared by everything that sets text. */
export interface TextOptions<C extends string = never> {
  readonly color?: Color<C>;
  readonly font?: string;
  readonly size?: number;
  readonly bold?: boolean;
  readonly italic?: boolean;
  /** Line height as a multiple of the font size. */
  readonly lineHeight?: number;
  readonly align?: Align;
  /** Space below this block, instead of the theme's. */
  readonly after?: number;
}

/** Options that keep their exact shape in internal tokens. */
type Loose<T> = T & { readonly color?: Color<string> };

// ─── Flows ───────────────────────────────────────────────────────────────────

/** Lay out a list of blocks into one stack, giving way between blocks. */
export function* layoutBlocks(
  blocks: readonly Block[],
  env: LayoutEnv,
  width: number,
): Work<Stack> {
  const items: StackItem[] = [];
  for (const block of blocks) {
    items.push(checked(yield* block(env, width)));
    yield;
  }
  return new Stack(items);
}

/**
 * The last line of defense against a number that isn't one: a block whose
 * height or spacing isn't finite would never finish paginating.
 */
function checked(item: StackItem): StackItem {
  const sound = Number.isFinite(item.box.height) && Number.isFinite(item.after) &&
    Number.isFinite(item.before ?? 0);
  if (!sound) {
    throw new SaurioError(
      "layout",
      "A block's height or spacing isn't a finite number. Check the numbers in its options " +
        "(size, padding, height, after).",
    );
  }
  return item;
}

// ─── Text ────────────────────────────────────────────────────────────────────

function baseStyle(
  env: LayoutEnv,
  options: Loose<TextOptions<string>>,
  defaults: { font: string; size: number; color: Color<string>; bold?: boolean },
): TextStyle {
  return {
    font: options.font ?? defaults.font,
    size: options.size ?? defaults.size,
    color: env.color(options.color ?? defaults.color),
    bold: options.bold ?? defaults.bold ?? false,
    italic: options.italic ?? false,
  };
}

/** A paragraph. */
export function paragraph(content: Inline<string>, options: TextOptions<string>): Block {
  return function* (env, width) {
    const { type, fonts, metrics } = env.theme;
    const style = baseStyle(env, options, { font: fonts.body, size: type.size, color: "text" });
    const settings: TextSettings = {
      width,
      lineHeight: options.lineHeight ?? type.lineHeight,
      align: options.align ?? "left",
    };
    return { box: layoutText(env.runs(content, style), settings), after: options.after ?? metrics.gap };
  };
}

/** A heading, level 1 to 4. Never left alone at the bottom of a page. */
export function heading(
  level: 1 | 2 | 3 | 4,
  content: Inline<string>,
  options: TextOptions<string>,
): Block {
  return function* (env, width) {
    const { type, fonts, metrics } = env.theme;
    const style = baseStyle(env, options, {
      font: fonts.heading,
      size: type.headings[level - 1] ?? type.size,
      color: "heading",
      bold: true,
    });
    const box = layoutText(env.runs(content, style), {
      width,
      lineHeight: options.lineHeight ?? type.headingLineHeight,
      align: options.align ?? "left",
    });
    return {
      box,
      before: metrics.headingSpace,
      after: options.after ?? metrics.headingGap,
      keepWithNext: true,
    };
  };
}

// ─── Spacing ─────────────────────────────────────────────────────────────────

/** Blank vertical space. */
export function spacer(height: number): Block {
  nonNegative("spacer height", height);
  return function* () {
    return { box: new Gap(height), after: 0 };
  };
}

/** The marker for a forced page break. */
export function pageBreak(): Block {
  return function* () {
    return { box: new Atom(0), after: 0, pageBreak: true };
  };
}

/** Options for `hr()`. */
export interface RuleOptions<C extends string = never> {
  readonly color?: Color<C>;
  /** Line thickness in points. */
  readonly width?: number;
  readonly after?: number;
}

/** A horizontal rule. */
export function rule(options: RuleOptions<string>): Block {
  return function* (env, width) {
    const { metrics } = env.theme;
    const thickness = nonNegative("rule width", options.width ?? metrics.hairline);
    const stroke = { color: env.color(options.color ?? "border"), width: thickness };
    const box = new Atom(thickness, (out, x, y) => {
      const middle = y + thickness / 2;
      out.push({ line: { x1: x, y1: middle, x2: x + width, y2: middle, stroke } });
    });
    return { box, after: options.after ?? metrics.gap };
  };
}

// ─── Lists ───────────────────────────────────────────────────────────────────

/** Options for `list()`. */
export interface ListOptions<C extends string = never> extends TextOptions<C> {
  /** Markers: bullets, numbers, or your own character. */
  readonly marker?: "bullet" | "number" | (string & {});
  /** Distance from the marker to the text. */
  readonly indent?: number;
  /** First number when `marker` is `"number"`. */
  readonly start?: number;
}

const BULLET = "•";

/** A bullet or numbered list. Items split across pages. */
export function list(items: readonly Inline<string>[], options: ListOptions<string>): Block {
  return function* (env, width) {
    const { type, fonts, metrics } = env.theme;
    const style = baseStyle(env, options, { font: fonts.body, size: type.size, color: "text" });
    const lineHeight = options.lineHeight ?? type.lineHeight;
    const wanted = nonNegative("list indent", options.indent ?? metrics.listIndent);
    const marker = options.marker ?? "bullet";
    const first = options.start ?? 1;

    const labels = items.map((_, index) =>
      env.runs(marker === "bullet" ? BULLET : marker === "number" ? `${first + index}.` : marker, style)
    );
    // A marker wider than the indent ("100.", or a word) would wrap, so the
    // whole list moves right far enough for its widest one.
    const widest = Math.max(0, ...labels.map((label) => naturalWidth(label).max));
    const indent = Math.max(wanted, widest + metrics.smallGap);

    const stack: StackItem[] = [];
    for (const [index, item] of items.entries()) {
      const markerBox = layoutText(labels[index] ?? [], { width: indent, lineHeight, align: "left" });
      const body = layoutText(env.runs(item, style), {
        width: width - indent,
        lineHeight,
        align: options.align ?? "left",
      });
      stack.push({
        box: new Row([{ box: markerBox, x: 0 }, { box: body, x: indent }], { together: true }),
        after: metrics.smallGap,
      });
      yield;
    }
    return { box: new Stack(stack), after: options.after ?? metrics.gap };
  };
}

// ─── Boxes ───────────────────────────────────────────────────────────────────

function insets(padding: number | Insets): Insets {
  const { top, right, bottom, left } = typeof padding === "number"
    ? { top: padding, right: padding, bottom: padding, left: padding }
    : padding;
  return {
    top: nonNegative("padding", top),
    right: nonNegative("padding", right),
    bottom: nonNegative("padding", bottom),
    left: nonNegative("padding", left),
  };
}

function innerWidth(width: number, padding: Insets): number {
  return width - padding.left - padding.right;
}

/** Options for `code()`. */
export interface CodeOptions<C extends string = never> {
  readonly size?: number;
  readonly font?: string;
  readonly color?: Color<C>;
  readonly background?: Color<C>;
  readonly padding?: number;
  readonly after?: number;
}

/** A code block. Long lines wrap, and long blocks split across pages. */
export function codeBlock(content: string, options: CodeOptions<string>): Block {
  return function* (env, width) {
    const { type, fonts, metrics, colors } = env.theme;
    const padding = insets(options.padding ?? metrics.boxPadding);
    const style = baseStyle(env, options, {
      font: fonts.mono,
      size: type.small,
      color: "text",
    });
    const text = layoutText(env.runs(content, style), {
      width: innerWidth(width, padding),
      lineHeight: type.lineHeight,
      align: "left",
      preformatted: true,
    });
    const box = new Frame(text, {
      width,
      padding,
      fill: options.background === undefined ? colors["surface"] ?? null : env.color(options.background),
      stroke: null,
      radius: metrics.radius,
      bar: null,
    });
    return { box, after: options.after ?? metrics.gap };
  };
}

/** The tones a callout can have. */
export type CalloutTone = "info" | "success" | "warning" | "danger";

/** Options for `callout()`. */
export interface CalloutOptions {
  readonly tone?: CalloutTone;
  readonly title?: string;
  readonly size?: number;
  readonly after?: number;
}

/** A highlighted note with a colored bar, in one of the theme's status tones. */
export function callout(content: Inline<string>, options: CalloutOptions): Block {
  return function* (env, width) {
    const { type, fonts, metrics } = env.theme;
    const tone = options.tone ?? "info";
    const pad = metrics.boxPadding;
    const padding = { top: pad, right: pad, bottom: pad, left: pad + metrics.barWidth };
    const inner = innerWidth(width, padding);
    const settings = { width: inner, lineHeight: type.lineHeight, align: "left" } as const;
    const style = baseStyle(env, options, { font: fonts.body, size: type.size, color: "text" });

    const items: StackItem[] = [];
    if (options.title !== undefined) {
      const title = env.runs(options.title, { ...style, bold: true });
      items.push({ box: layoutText(title, settings), after: metrics.smallGap });
    }
    items.push({ box: layoutText(env.runs(content, style), settings), after: 0 });

    const box = new Frame(new Stack(items), {
      width,
      padding,
      fill: env.color(`${tone}Surface`),
      stroke: null,
      radius: 0,
      bar: { width: metrics.barWidth, color: env.color(tone) },
    });
    return { box, after: options.after ?? metrics.gap };
  };
}

/** Options for `section()`. */
export interface SectionOptions<C extends string = never> {
  readonly fill?: Color<C>;
  /** Draw a border: `true` for the theme's, or a color. */
  readonly border?: boolean | Color<C>;
  readonly padding?: number | Insets;
  readonly radius?: number;
  readonly after?: number;
}

/** A box around other blocks. It splits across pages along with its content. */
export function section(blocks: readonly Block[], options: SectionOptions<string>): Block {
  return function* (env, width) {
    const { metrics } = env.theme;
    const padding = insets(options.padding ?? metrics.boxPadding);
    // Inside the box a page is shorter by the padding, which is what an
    // image shrinks to and what a table row must fit in to stay whole.
    const outer = env.contentHeight;
    env.contentHeight = outer - padding.top - padding.bottom;
    let content: Stack;
    try {
      content = yield* layoutBlocks(blocks, env, innerWidth(width, padding));
    } finally {
      env.contentHeight = outer;
    }
    const border = options.border ?? false;
    const box = new Frame(content, {
      width,
      padding,
      fill: options.fill === undefined ? null : env.color(options.fill),
      stroke: border === false
        ? null
        : { color: env.color(border === true ? "border" : border), width: metrics.hairline },
      radius: options.radius ?? metrics.radius,
      bar: null,
    });
    return { box, after: options.after ?? metrics.gap };
  };
}

// ─── Columns ─────────────────────────────────────────────────────────────────

/** A width: points, a percentage (`"30%"`), or a share of what's left (`"2fr"`). */
export type Track = number | `${number}%` | `${number}fr`;

const PERCENT = 100;

/**
 * A track as a number and its unit. JavaScript callers aren't held to the
 * `Track` type, and a width that doesn't parse would turn every position
 * after it into `NaN`, so it's rejected here by name.
 */
function trackSize(track: Track): { readonly unit: "pt" | "%" | "fr"; readonly amount: number } {
  const value: unknown = track;
  const unit = typeof value === "number"
    ? "pt"
    : typeof value !== "string"
    ? null
    : value.endsWith("%")
    ? "%"
    : value.endsWith("fr")
    ? "fr"
    : null;
  const digits = unit === null ? "" : String(value).slice(0, -unit.length).trim();
  // `Number("")` is 0, and a unit with no number in front isn't a width.
  const amount = typeof value === "number" ? value : digits === "" ? Number.NaN : Number(digits);
  if (unit === null || !Number.isFinite(amount) || amount < 0) {
    throw new SaurioError(
      "layout",
      `Invalid width ${JSON.stringify(value)}: expected points (120), a percentage ("30%") ` +
        'or a share of what is left ("2fr")',
    );
  }
  return { unit, amount };
}

/** Turn track sizes into points. Shares (`fr`) divide what the others leave. */
export function resolveTracks(tracks: readonly Track[], total: number): number[] {
  const sizes = tracks.map(trackSize);
  const fixed = sizes.map(({ unit, amount }) =>
    unit === "pt" ? amount : unit === "%" ? (amount / PERCENT) * total : 0
  );
  const shares = sizes.map(({ unit, amount }) => (unit === "fr" ? amount : 0));

  const left = total - fixed.reduce((sum, width) => sum + width, 0);
  if (left < -0.5) {
    throw new SaurioError(
      "layout",
      `Column widths add up to ${Math.ceil(total - left)}pt, but only ${Math.floor(total)}pt are available`,
    );
  }
  const shareTotal = shares.reduce((sum, share) => sum + share, 0);
  return fixed.map((width, index) =>
    shareTotal > 0 ? width + (Math.max(0, left) * (shares[index] ?? 0)) / shareTotal : width
  );
}

/** Options for `columns()`. */
export interface ColumnOptions<C extends string = never> {
  /** Space between columns. */
  readonly gap?: number;
  /** Draw a line between columns: `true` for the theme's, or a color. */
  readonly divider?: boolean | Color<C>;
  readonly after?: number;
}

/** Blocks side by side. Columns continue together on the next page. */
export function columns(
  tracks: readonly Track[],
  content: readonly (readonly Block[])[],
  options: ColumnOptions<string>,
): Block {
  return function* (env, width) {
    const { metrics } = env.theme;
    const gap = nonNegative("column gap", options.gap ?? metrics.columnGap);
    const widths = resolveTracks(tracks, width - gap * (tracks.length - 1));

    const slots: Slot[] = [];
    const positions: number[] = [];
    let x = 0;
    for (const [index, blocks] of content.entries()) {
      const columnWidth = widths[index] ?? 0;
      slots.push({ box: yield* layoutBlocks(blocks, env, columnWidth), x });
      x += columnWidth + gap;
      if (index < content.length - 1) positions.push(x - gap / 2);
    }

    const divider = options.divider ?? false;
    const dividers = divider === false ? null : {
      positions,
      stroke: {
        color: env.color(divider === true ? "border" : divider),
        width: metrics.hairline,
      },
    };
    return { box: new Row(slots, { dividers }), after: options.after ?? metrics.gap };
  };
}

// ─── Images ──────────────────────────────────────────────────────────────────

/** Options for `image()` and canvas images. */
export interface ImageOptions {
  /** Width in points. Without one, the image keeps its size if it fits. */
  readonly width?: number;
  /** Height in points. With only one of the two, the aspect ratio is kept. */
  readonly height?: number;
  readonly align?: Exclude<Align, "justify">;
  readonly after?: number;
}

/** The drawn size: what was asked for, scaled down to fit the available box. */
export function fitImage(
  natural: { readonly width: number; readonly height: number },
  options: ImageOptions,
  maxWidth: number,
  maxHeight: number,
): { readonly width: number; readonly height: number } {
  if (options.width !== undefined) positive("image width", options.width);
  if (options.height !== undefined) positive("image height", options.height);
  const ratio = natural.height / natural.width;
  let width = options.width ?? (options.height === undefined ? natural.width : options.height / ratio);
  let height = options.height ?? width * ratio;

  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  width *= scale;
  height *= scale;
  return { width, height };
}

/** An image. */
export function imageBlock(source: ImageSource, options: ImageOptions): Block {
  return function* (env, width) {
    const stored = yield* env.images.load(source);
    const size = fitImage(stored, options, width, env.contentHeight);
    const align = options.align ?? "left";
    const shift = align === "center"
      ? (width - size.width) / 2
      : align === "right"
      ? width - size.width
      : 0;

    const box = new Atom(size.height, (out, x, y) => {
      out.push({ image: { image: stored.index, x: x + shift, y, ...size } });
    });
    return { box, after: options.after ?? env.theme.metrics.gap };
  };
}

/** The stack item for a drawing of a fixed height. */
export function fixedBox(height: number, after: number, draw: Box["draw"]): StackItem {
  return { box: new Atom(nonNegative("canvas height", height), draw), after };
}
