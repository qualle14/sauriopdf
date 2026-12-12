/**
 * Flow: the content API. Methods record blocks and return `this`, so nothing is
 * measured until a render starts. That's what lets layout pause, run again, and
 * use the final page count. The same API fills a document, a section, a column
 * and a header.
 */

import { Canvas } from "./canvas.ts";
import { SaurioError } from "./errors.ts";
import type { ImageSource } from "./images.ts";
import {
  callout,
  type CalloutOptions,
  type CodeOptions,
  codeBlock,
  type ColumnOptions,
  columns,
  fixedBox,
  heading,
  imageBlock,
  type ImageOptions,
  list,
  type ListOptions,
  paragraph,
  rule,
  type RuleOptions,
  section,
  type SectionOptions,
  spacer,
  type TextOptions,
  type Track,
} from "./layout/blocks.ts";
import type { Block, Inline } from "./layout/env.ts";
import { type Column, table, type TableOptions } from "./layout/table.ts";

/** Options for `canvas()`. */
export interface CanvasOptions {
  readonly after?: number;
}

/** Fill a child flow. */
export type FlowCallback<C extends string> = (flow: Flow<C>) => void;

/** Past this many columns, `columns(n)` hands out a plain array. */
type MaxTupleColumns = 24;

/**
 * `N` items as a tuple when `N` is a literal count, so `([left, right])` needs
 * no `?.` under `noUncheckedIndexedAccess`. A count that isn't a literal (or
 * isn't a small whole number) falls back to an array.
 */
export type ColumnFlows<F, N extends number, Built extends F[] = []> = number extends N
  ? readonly F[]
  : Built["length"] extends N ? Readonly<Built>
  : Built["length"] extends MaxTupleColumns ? readonly F[]
  : ColumnFlows<F, N, [...Built, F]>;

/** A sequence of blocks. */
export class Flow<C extends string = never> {
  private readonly recorded: Block[] = [];

  /** Add a block. */
  protected push(block: Block): this {
    this.recorded.push(block);
    return this;
  }

  /**
   * The recorded blocks, for layout.
   *
   * @internal
   */
  blocks(): readonly Block[] {
    return this.recorded;
  }

  private child(fill: FlowCallback<C>): readonly Block[] {
    const flow = new Flow<C>();
    fill(flow);
    return flow.blocks();
  }

  // ── Text ───────────────────────────────────────────────────────────────────

  /** A heading of the largest size. */
  h1(content: Inline<C>, options: TextOptions<C> = {}): this {
    return this.heading(1, content, options);
  }

  /** A second-level heading. */
  h2(content: Inline<C>, options: TextOptions<C> = {}): this {
    return this.heading(2, content, options);
  }

  /** A third-level heading. */
  h3(content: Inline<C>, options: TextOptions<C> = {}): this {
    return this.heading(3, content, options);
  }

  /** A fourth-level heading. */
  h4(content: Inline<C>, options: TextOptions<C> = {}): this {
    return this.heading(4, content, options);
  }

  /** A heading of a level chosen at runtime. */
  heading(level: 1 | 2 | 3 | 4, content: Inline<C>, options: TextOptions<C> = {}): this {
    return this.push(heading(level, content, options));
  }

  /** A paragraph. Mix styles with `bold()`, `italic()`, `link()` or spans. */
  p(content: Inline<C>, options: TextOptions<C> = {}): this {
    return this.push(paragraph(content, options));
  }

  /** A bullet or numbered list. */
  list(items: readonly Inline<C>[], options: ListOptions<C> = {}): this {
    return this.push(list(items, options));
  }

  /** A code block in the theme's monospaced font. */
  code(content: string, options: CodeOptions<C> = {}): this {
    return this.push(codeBlock(content, options));
  }

  /** A highlighted note. */
  callout(content: Inline<C>, options: CalloutOptions = {}): this {
    return this.push(callout(content, options));
  }

  // ── Structure ──────────────────────────────────────────────────────────────

  /**
   * A table. Rows can be objects or arrays.
   *
   * @example
   * ```ts
   * pdf.table({
   *   columns: [
   *     { header: "Item", key: "name", width: "1fr" },
   *     { header: "Price", key: "price", align: "right", format: (v) => `$${v}` },
   *   ],
   *   rows: [{ name: "Widget", price: 20 }],
   *   striped: true,
   * });
   * ```
   *
   * With every column written as an object, `format` receives the type of the
   * field its `key` names. A list that mixes in name shorthands
   * (`["Item", { ... }]`) gets the value as `unknown`.
   */
  table<R>(options: TableOptions<R, C, Column<R, C>>): this;
  table<R>(options: TableOptions<R, C>): this;
  table<R>(options: TableOptions<R, C> | TableOptions<R, C, Column<R, C>>): this {
    return this.push(table(options as unknown as TableOptions<unknown, string>));
  }

  /** Blank vertical space, in points. Defaults to two theme gaps. */
  spacer(height?: number): this {
    return this.push(
      height === undefined
        ? function* (env, width) {
          return yield* spacer(env.theme.metrics.gap * 2)(env, width);
        }
        : spacer(height),
    );
  }

  /** A horizontal rule. */
  hr(options: RuleOptions<C> = {}): this {
    return this.push(rule(options));
  }

  /** An image from bytes, a path or a URL. */
  image(source: ImageSource, options: ImageOptions = {}): this {
    return this.push(imageBlock(source, options));
  }

  /**
   * A box around other blocks.
   *
   * @example
   * ```ts
   * pdf.section((box) => box.h3("Note").p("Inside."), { fill: "surface" });
   * ```
   */
  section(content: FlowCallback<C>, options: SectionOptions<C> = {}): this {
    // Before 0.5 the options came first; JavaScript callers get told so.
    if (typeof content !== "function") {
      throw new SaurioError(
        "layout",
        "section() takes the content first: section((box) => box.p(...), { fill: ... })",
      );
    }
    return this.push(section(this.child(content), options));
  }

  /**
   * Columns side by side: a count, or one width per column. The callback
   * gets exactly that many flows.
   *
   * @example
   * ```ts
   * pdf.columns(2, ([left, right]) => {
   *   left.p("Left");
   *   right.p("Right");
   * });
   * pdf.columns(["2fr", "1fr"], ([main, side]) => { ... }, { divider: true });
   * ```
   */
  columns<const N extends number>(
    count: N,
    fill: (columns: ColumnFlows<Flow<C>, N>) => void,
    options?: ColumnOptions<C>,
  ): this;
  columns<const T extends readonly Track[]>(
    widths: T,
    fill: (columns: { readonly [K in keyof T]: Flow<C> }) => void,
    options?: ColumnOptions<C>,
  ): this;
  columns(
    layout: number | readonly Track[],
    fill: (columns: readonly Flow<C>[]) => void,
    options: ColumnOptions<C> = {},
  ): this {
    const tracks: readonly Track[] = typeof layout === "number"
      ? Array.from({ length: layout }, (): Track => "1fr")
      : layout;
    const flows = tracks.map(() => new Flow<C>());
    fill(flows);
    return this.push(
      columns(tracks, flows.map((flow) => flow.blocks()), options),
    );
  }

  /**
   * A drawing area of a fixed height, with its own coordinates.
   *
   * @example
   * ```ts
   * pdf.canvas(60, (c) => c.circle(30, 30, 20, { fill: "accent" }));
   * ```
   */
  canvas(height: number, draw: (canvas: Canvas<C>) => void, options: CanvasOptions = {}): this {
    const canvas = new Canvas<C>();
    draw(canvas);
    return this.push(function* (env) {
      const paint = yield* canvas.resolve(env);
      return fixedBox(height, options.after ?? env.theme.metrics.gap, paint);
    });
  }
}
