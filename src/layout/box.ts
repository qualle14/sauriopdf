/**
 * Boxes: laid-out content that knows its height, can draw itself anywhere, and
 * can split to continue on the next page.
 *
 * This is the idea the engine rests on. Measuring and drawing are one object,
 * so nothing can disagree about how tall something is. Pagination isn't a
 * feature of each block: a page is a `Stack` split at the page height, and
 * sections, columns, lists and tables split the same way, however they nest.
 */

import { SaurioError } from "../errors.ts";
import type { Element, Rgba, StrokeMessage } from "../protocol.ts";
import type { Work } from "../scheduler.ts";

/** A split: what fits, and what continues. A null tail means all of it fit. */
export type Split = readonly [head: Box, tail: Box | null];

/** Laid-out content. */
export interface Box {
  readonly height: number;
  /** The smallest part worth leaving at the bottom of a page. */
  readonly minHead: number;
  /** Append this box's elements, with its top-left corner at (x, y). */
  draw(out: Element[], x: number, y: number): void;
  /**
   * Fit into `height`. Returns null when not even `minHead` fits, or when the
   * box would rather wait for more room than it was offered (a table keeping
   * a row whole). `final` says there is none to wait for: the box starts a
   * page, so it must take what there is.
   */
  split(height: number, final: boolean): Split | null;
}

/** Paints a box's content, given its top-left corner. */
export type Paint = (out: Element[], x: number, y: number) => void;

const paintNothing: Paint = () => {};

// ─── Atom ────────────────────────────────────────────────────────────────────

/** A box that can't be divided: an image, a rule, a drawing. */
export class Atom implements Box {
  readonly height: number;
  readonly paint: Paint;

  constructor(height: number, paint: Paint = paintNothing) {
    this.height = height;
    this.paint = paint;
  }

  get minHead(): number {
    return this.height;
  }

  draw(out: Element[], x: number, y: number): void {
    this.paint(out, x, y);
  }

  split(height: number): Split | null {
    return this.height <= height ? [this, null] : null;
  }
}

/** Empty space, which may end at a page break instead of moving to the next. */
export class Gap extends Atom {
  override split(height: number): Split {
    return this.height <= height ? [this, null] : [new Gap(Math.max(0, height)), null];
  }
}

// ─── Stack ───────────────────────────────────────────────────────────────────

/** One entry of a `Stack`. */
export interface StackItem {
  readonly box: Box;
  /** Space below this item, when something follows it. */
  readonly after: number;
  /** Space above this item, except at the top of a page. Overlaps `after`. */
  readonly before?: number;
  /** Never end a page right after this item (headings). */
  readonly keepWithNext?: boolean;
  /** End the page here. */
  readonly pageBreak?: boolean;
}

/** The space between two items; the larger of their margins wins, as in CSS. */
function spaceBetween(previous: StackItem | undefined, item: StackItem): number {
  return previous === undefined ? 0 : Math.max(previous.after, item.before ?? 0);
}

/** Boxes on top of each other. Tails share `items`, so splitting stays cheap. */
export class Stack implements Box {
  private readonly items: readonly StackItem[];
  private readonly start: number;
  /** What's left of the item at `start`, after a split through it. */
  private readonly remainder: Box | null;
  private cachedHeight: number | null = null;

  constructor(items: readonly StackItem[], start = 0, remainder: Box | null = null) {
    this.items = items;
    this.start = start;
    this.remainder = remainder;
  }

  private itemAt(index: number): StackItem | undefined {
    const item = this.items[index];
    if (item === undefined) return undefined;
    return index === this.start && this.remainder !== null
      ? { ...item, box: this.remainder }
      : item;
  }

  private rest(index: number, remainder: Box | null = null): Stack | null {
    return index >= this.items.length ? null : new Stack(this.items, index, remainder);
  }

  get height(): number {
    if (this.cachedHeight === null) {
      let total = 0;
      let previous: StackItem | undefined;
      for (let index = this.start; index < this.items.length; index++) {
        const item = this.itemAt(index);
        if (item === undefined) break;
        total += spaceBetween(previous, item) + item.box.height;
        previous = item;
      }
      this.cachedHeight = total;
    }
    return this.cachedHeight;
  }

  get minHead(): number {
    return this.itemAt(this.start)?.box.minHead ?? 0;
  }

  draw(out: Element[], x: number, y: number): void {
    let cursor = y;
    let previous: StackItem | undefined;
    for (let index = this.start; index < this.items.length; index++) {
      const item = this.itemAt(index);
      if (item === undefined) break;
      cursor += spaceBetween(previous, item);
      item.box.draw(out, x, cursor);
      cursor += item.box.height;
      previous = item;
    }
  }

  split(height: number, final: boolean): Split | null {
    const head: StackItem[] = [];
    let used = 0;

    for (let index = this.start; index < this.items.length; index++) {
      const item = this.itemAt(index);
      if (item === undefined) break;

      if (item.pageBreak === true) return [new Stack(head), this.rest(index + 1)];

      const space = spaceBetween(head.at(-1), item);
      const room = height - used - space;
      const held = item.keepWithNext === true ? this.items[index + 1]?.box.minHead ?? 0 : 0;

      if (item.box.height + held <= room) {
        head.push(item);
        used += space + item.box.height;
        continue;
      }

      // With something above it, an item that doesn't fit has a better
      // offer waiting: the top of the next page.
      if (head.length > 0) {
        const part = held > 0 ? null : item.box.split(room, false);
        return part === null ? [new Stack(head), this.rest(index)] : this.cut(head, item, index, part);
      }

      // First in this stack, it starts a page only if the stack does.
      if (held > 0 && item.box.height <= room) {
        // A kept item waits for a page where what follows it fits too. At
        // the top of a page it can't do better by waiting.
        if (!final) return null;
        head.push(item);
        used += item.box.height;
        continue;
      }
      const part = item.box.split(room, final);
      return part === null ? null : this.cut(head, item, index, part);
    }
    return [new Stack(head), null];
  }

  /** End the head with the part of `item` that fit; the rest continues. */
  private cut(head: StackItem[], item: StackItem, index: number, part: Split): Split {
    const [fitting, tail] = part;
    head.push({ ...item, box: fitting });
    return [new Stack(head), tail === null ? this.rest(index + 1) : this.rest(index, tail)];
  }
}

// ─── Frame ───────────────────────────────────────────────────────────────────

/** Space around a box. */
export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** How a `Frame` looks. */
export interface FrameStyle {
  readonly width: number;
  readonly padding: Insets;
  readonly fill: Rgba | null;
  readonly stroke: StrokeMessage | null;
  readonly radius: number;
  readonly bar: { readonly width: number; readonly color: Rgba } | null;
}

/** A box with padding and a background: sections, callouts, code blocks. */
export class Frame implements Box {
  private readonly inner: Box;
  private readonly style: FrameStyle;

  constructor(inner: Box, style: FrameStyle) {
    this.inner = inner;
    this.style = style;
  }

  private get paddingY(): number {
    return this.style.padding.top + this.style.padding.bottom;
  }

  get height(): number {
    return this.inner.height + this.paddingY;
  }

  get minHead(): number {
    return this.inner.minHead + this.paddingY;
  }

  draw(out: Element[], x: number, y: number): void {
    const { width, padding, fill, stroke, radius, bar } = this.style;
    const height = this.height;
    if (fill !== null || stroke !== null) {
      out.push({ rect: { x, y, width, height, radius, fill, stroke } });
    }
    if (bar !== null) {
      out.push({
        rect: { x, y, width: bar.width, height, radius: 0, fill: bar.color, stroke: null },
      });
    }
    this.inner.draw(out, x + padding.left, y + padding.top);
  }

  split(height: number, final: boolean): Split | null {
    if (this.height <= height) return [this, null];
    // Less room than the padding alone takes: nothing of the frame fits.
    const room = height - this.paddingY;
    if (room < 0) return null;
    const part = this.inner.split(room, final);
    if (part === null) return null;
    const [head, tail] = part;
    return [new Frame(head, this.style), tail === null ? null : new Frame(tail, this.style)];
  }
}

// ─── Row ─────────────────────────────────────────────────────────────────────

/** A box placed `x` points from the left of its `Row`. */
export interface Slot {
  readonly box: Box;
  readonly x: number;
}

/** Vertical rules between the slots of a `Row`. */
export interface Dividers {
  readonly positions: readonly number[];
  readonly stroke: StrokeMessage;
}

/** Boxes side by side: columns, and list items with their markers. */
export class Row implements Box {
  private readonly slots: readonly Slot[];
  private readonly dividers: Dividers | null;
  /** Every slot must start on the same page, as a marker and its text do. */
  private readonly together: boolean;

  constructor(
    slots: readonly Slot[],
    options: { readonly dividers?: Dividers | null; readonly together?: boolean } = {},
  ) {
    this.slots = slots;
    this.dividers = options.dividers ?? null;
    this.together = options.together ?? false;
  }

  get height(): number {
    return Math.max(0, ...this.slots.map((slot) => slot.box.height));
  }

  get minHead(): number {
    return Math.max(0, ...this.slots.map((slot) => slot.box.minHead));
  }

  draw(out: Element[], x: number, y: number): void {
    for (const slot of this.slots) slot.box.draw(out, x + slot.x, y);
    if (this.dividers !== null) {
      const height = this.height;
      for (const position of this.dividers.positions) {
        const lineX = x + position;
        const stroke = this.dividers.stroke;
        out.push({ line: { x1: lineX, y1: y, x2: lineX, y2: y + height, stroke } });
      }
    }
  }

  split(height: number, final: boolean): Split | null {
    if (this.height <= height) return [this, null];

    const heads: Slot[] = [];
    const tails: Slot[] = [];
    for (const slot of this.slots) {
      const part = slot.box.split(height, final);
      if (part === null) {
        if (this.together) return null;
        tails.push(slot);
        continue;
      }
      const [head, tail] = part;
      heads.push({ box: head, x: slot.x });
      if (tail !== null) tails.push({ box: tail, x: slot.x });
    }

    if (heads.length === 0) return null;
    const dividers = this.dividers;
    return [new Row(heads, { dividers }), new Row(tails, { dividers })];
  }
}

// ─── Pagination ──────────────────────────────────────────────────────────────

/** Cut content into pages, each no taller than `height`. */
export function* paginate(content: Box, height: number): Work<Box[]> {
  // A height that isn't a number never compares as fitting or not fitting,
  // so cutting it into pages wouldn't end.
  if (!Number.isFinite(content.height) || !Number.isFinite(height)) {
    throw new SaurioError("layout", "The document's height isn't a finite number");
  }
  const pages: Box[] = [];
  let rest: Box | null = content;

  while (rest !== null) {
    // Each part starts a page, so no box has a better offer to wait for.
    const part: Split | null = rest.split(height, true);
    if (part === null) {
      throw new SaurioError(
        "layout",
        `A block needs ${Math.ceil(rest.minHead)}pt of height, but a page only has ` +
          `${Math.floor(height)}pt. Make it smaller, or reduce the margins.`,
      );
    }
    pages.push(part[0]);
    rest = part[1];
    yield;
  }
  return pages;
}
