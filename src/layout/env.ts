/**
 * What every block receives while being laid out, plus inline text: the small
 * vocabulary (`bold()`, `link()`) for mixing styles inside a paragraph.
 */

import { positive } from "../errors.ts";
import { DEFAULT_MAX_IMAGE_PIXELS, ImageTable } from "../images.ts";
import type { Rgba } from "../protocol.ts";
import type { Work } from "../scheduler.ts";
import { type Color, resolveColor, type Theme } from "../theme/theme.ts";
import type { StackItem } from "./box.ts";
import { fontVariant } from "./metrics.ts";
import type { Run, RunStyle } from "./text.ts";

// ─── Inline text ─────────────────────────────────────────────────────────────

/** Part of a paragraph with its own style. Omitted fields inherit. */
export interface Span<C extends string = never> {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strike?: boolean;
  readonly color?: Color<C>;
  readonly font?: string;
  readonly size?: number;
  readonly link?: string;
}

/** Anything accepted as text: a string, a span, or a mix of both. */
export type Inline<C extends string = never> =
  | string
  | Span<C>
  | readonly (string | Span<C>)[];

/** Bold text inside a paragraph. */
export function bold(text: string): Span {
  return { text, bold: true };
}

/** Italic text inside a paragraph. */
export function italic(text: string): Span {
  return { text, italic: true };
}

/** A hyperlink inside a paragraph, colored and underlined by the theme. */
export function link(text: string, url: string): Span<never> {
  return { text, link: url, color: "accent", underline: true };
}

// ─── Environment ─────────────────────────────────────────────────────────────

/** The base style a block sets its text in. */
export interface TextStyle {
  readonly font: string;
  readonly size: number;
  readonly color: Rgba;
  readonly bold: boolean;
  readonly italic: boolean;
}

/** Shared state of one layout. Internally all tokens are plain strings. */
export class LayoutEnv {
  readonly theme: Theme<string>;
  readonly images: ImageTable;
  /** The tallest anything may be. Images shrink to fit it. */
  contentHeight: number = Number.POSITIVE_INFINITY;
  private readonly styles = new Map<string, RunStyle>();

  constructor(
    theme: Theme<string>,
    maxImagePixels: number = DEFAULT_MAX_IMAGE_PIXELS,
    signal?: AbortSignal,
  ) {
    this.theme = theme;
    this.images = new ImageTable(maxImagePixels, signal);
  }

  color(value: Color<string>): Rgba {
    return resolveColor(this.theme, value);
  }

  /**
   * The style for a set of properties. Equal styles are the same object, which
   * is what lets `layoutText` merge neighboring words by identity.
   */
  private runStyle(base: TextStyle, span: Omit<Span<string>, "text">): RunStyle {
    const family = span.font ?? base.font;
    const boldness = span.bold ?? base.bold;
    const slant = span.italic ?? base.italic;
    const size = span.size ?? base.size;
    const color = span.color === undefined ? base.color : this.color(span.color);
    const underline = span.underline ?? false;
    const strike = span.strike ?? false;
    const url = span.link ?? null;

    const key = [family, boldness, slant, size, color, underline, strike, url].join("|");
    let style = this.styles.get(key);
    if (style === undefined) {
      style = {
        variant: fontVariant(family, boldness, slant),
        size: positive("font size", size),
        color,
        underline,
        strike,
        link: url,
      };
      this.styles.set(key, style);
    }
    return style;
  }

  /** Resolve inline text against a base style. */
  runs(content: Inline<string>, base: TextStyle): Run[] {
    const parts = typeof content === "string" || !isPartList(content) ? [content] : content;
    return parts.map((part) =>
      typeof part === "string"
        ? { text: part, style: this.runStyle(base, {}) }
        : { text: part.text, style: this.runStyle(base, part) }
    );
  }
}

function isPartList(
  content: Exclude<Inline<string>, string>,
): content is readonly (string | Span<string>)[] {
  return Array.isArray(content);
}

/** One recorded piece of content, laid out for a given width. */
export type Block = (env: LayoutEnv, width: number) => Work<StackItem>;
