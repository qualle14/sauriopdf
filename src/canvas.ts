/**
 * The canvas: free drawing at explicit coordinates, for what blocks can't do.
 * Calls are recorded and resolved during layout, so theme tokens work here too.
 */

import { finite } from "./errors.ts";
import { fitImage, type ImageOptions } from "./layout/blocks.ts";
import type { Paint } from "./layout/box.ts";
import type { Inline, LayoutEnv } from "./layout/env.ts";
import { type Align, layoutText } from "./layout/text.ts";
import type { ImageSource } from "./images.ts";
import type { Element, LineCap, LineJoin, Rgba, StrokeMessage } from "./protocol.ts";
import type { Work } from "./scheduler.ts";
import type { Color } from "./theme/theme.ts";

/** Fill and outline of a shape. */
export interface ShapeStyle<C extends string = never> {
  readonly fill?: Color<C>;
  readonly stroke?: Color<C>;
  /** Outline thickness. Defaults to the theme's hairline. */
  readonly strokeWidth?: number;
  /** Dash pattern, in points. */
  readonly dash?: readonly number[];
  readonly cap?: LineCap;
  readonly join?: LineJoin;
}

/** Options for canvas text. `x` and `y` give the top-left corner of the text. */
export interface CanvasTextOptions<C extends string = never> {
  readonly size?: number;
  readonly color?: Color<C>;
  readonly font?: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  /** Wrap at this width. Required for `align` to have an effect. */
  readonly width?: number;
  readonly align?: Align;
}

/** A recorded call: resolves itself against the theme, then paints. */
type Operation = (env: LayoutEnv) => Work<Paint>;

/** Width for text that shouldn't wrap. */
const UNBOUNDED = 1e6;

/** Calls resolved per scheduler step: a few hundred microseconds of text. */
const OPERATIONS_PER_STEP = 32;

/**
 * Check a call's coordinates as it's recorded, so the error points at the
 * line that passed them instead of surfacing at render time.
 */
function coordinates(shape: string, ...values: readonly number[]): void {
  for (const value of values) finite(`${shape} coordinate`, value);
}

function strokeOf(env: LayoutEnv, style: ShapeStyle<string>): StrokeMessage | null {
  if (style.stroke === undefined) return null;
  return {
    color: env.color(style.stroke),
    width: finite("stroke width", style.strokeWidth ?? env.theme.metrics.hairline),
    ...(style.cap === undefined ? {} : { cap: style.cap }),
    ...(style.join === undefined ? {} : { join: style.join }),
    ...(style.dash === undefined
      ? {}
      : { dash: style.dash.map((length) => finite("dash length", length)) }),
  };
}

function fillOf(env: LayoutEnv, style: ShapeStyle<string>): Rgba | null {
  return style.fill === undefined ? null : env.color(style.fill);
}

/** A surface to draw on. All coordinates are in points. */
export class Canvas<C extends string = never> {
  private readonly operations: Operation[] = [];

  private shape(build: (env: LayoutEnv) => Paint): this {
    this.operations.push(function* (env) {
      return build(env);
    });
    return this;
  }

  /** A rectangle, optionally with rounded corners. */
  rect(
    x: number,
    y: number,
    width: number,
    height: number,
    style: ShapeStyle<C> & { readonly radius?: number } = {},
  ): this {
    coordinates("rect", x, y, width, height, style.radius ?? 0);
    return this.shape((env) => {
      const fill = fillOf(env, style);
      const stroke = strokeOf(env, style);
      const radius = style.radius ?? 0;
      return (out, ox, oy) => {
        out.push({ rect: { x: ox + x, y: oy + y, width, height, radius, fill, stroke } });
      };
    });
  }

  /** A circle around (x, y). */
  circle(x: number, y: number, radius: number, style: ShapeStyle<C> = {}): this {
    coordinates("circle", x, y, radius);
    return this.shape((env) => {
      const fill = fillOf(env, style);
      const stroke = strokeOf(env, style);
      return (out, ox, oy) => {
        out.push({ circle: { x: ox + x, y: oy + y, radius, fill, stroke } });
      };
    });
  }

  /** A straight line. Defaults to the theme's `border` color. */
  line(x1: number, y1: number, x2: number, y2: number, style: ShapeStyle<C> = {}): this {
    coordinates("line", x1, y1, x2, y2);
    return this.shape((env) => {
      // With a color always set, there is always a stroke.
      const stroke = strokeOf(env, { stroke: "border", ...style }) as StrokeMessage;
      return (out, ox, oy) => {
        out.push({ line: { x1: ox + x1, y1: oy + y1, x2: ox + x2, y2: oy + y2, stroke } });
      };
    });
  }

  /** Connected straight segments. */
  path(
    points: readonly (readonly [number, number])[],
    style: ShapeStyle<C> & { readonly closed?: boolean } = {},
  ): this {
    coordinates("path", ...points.flat());
    return this.shape((env) => {
      const fill = fillOf(env, style);
      const stroke = strokeOf(env, style);
      const closed = style.closed ?? false;
      return (out, ox, oy) => {
        out.push({
          path: {
            points: points.map(([x, y]) => [ox + x, oy + y] as const),
            closed,
            fill,
            stroke,
          },
        });
      };
    });
  }

  /** Text, wrapped when `width` is set. */
  text(content: Inline<C>, x: number, y: number, options: CanvasTextOptions<C> = {}): this {
    coordinates("text", x, y);
    return this.shape((env) => {
      const { type, fonts } = env.theme;
      const runs = env.runs(content, {
        font: options.font ?? fonts.body,
        size: options.size ?? type.size,
        color: env.color(options.color ?? "text"),
        bold: options.bold ?? false,
        italic: options.italic ?? false,
      });
      const box = layoutText(runs, {
        width: options.width ?? UNBOUNDED,
        lineHeight: type.lineHeight,
        align: options.align ?? "left",
      });
      return (out, ox, oy) => box.draw(out, ox + x, oy + y);
    });
  }

  /** An image at (x, y). */
  image(source: ImageSource, x: number, y: number, options: ImageOptions = {}): this {
    coordinates("image", x, y);
    this.operations.push(function* (env) {
      const stored = yield* env.images.load(source);
      const size = fitImage(
        stored,
        options,
        options.width ?? Number.POSITIVE_INFINITY,
        options.height ?? Number.POSITIVE_INFINITY,
      );
      return (out, ox, oy) => {
        out.push({ image: { image: stored.index, x: ox + x, y: oy + y, ...size } });
      };
    });
    return this;
  }

  /** A clickable area. */
  link(url: string, x: number, y: number, width: number, height: number): this {
    coordinates("link", x, y, width, height);
    return this.shape(() => (out, ox, oy) => {
      out.push({ link: { url, x: ox + x, y: oy + y, width, height } });
    });
  }

  /**
   * Resolve the recorded calls, for layout.
   *
   * @internal
   */
  *resolve(env: LayoutEnv): Work<Paint> {
    const paints: Paint[] = [];
    for (const [index, operation] of this.operations.entries()) {
      paints.push(yield* operation(env));
      // A chart can record tens of thousands of calls; resolving them in one
      // step held the thread for ~25ms (20k rectangles, measured on Node).
      if (index % OPERATIONS_PER_STEP === OPERATIONS_PER_STEP - 1) yield;
    }
    return (out: Element[], x: number, y: number) => {
      for (const paint of paints) paint(out, x, y);
    };
  }
}
