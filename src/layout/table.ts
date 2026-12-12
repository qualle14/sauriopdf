/**
 * Tables. Column widths are computed once from every row, so columns line up
 * across pages. Each row is measured and drawn from the same laid-out cells, so
 * pagination uses real heights. A row that doesn't fit moves to the next page
 * whole; only a row taller than a page splits between lines. The header repeats
 * on each page.
 */

import { nonNegative, SaurioError } from "../errors.ts";
import type { Element, Rgba, StrokeMessage } from "../protocol.ts";
import type { Work } from "../scheduler.ts";
import type { Color } from "../theme/theme.ts";
import { resolveTracks, type Track } from "./blocks.ts";
import type { Box, Split } from "./box.ts";
import type { Block, Inline, LayoutEnv, Span, TextStyle } from "./env.ts";
import { type Align, layoutText, naturalWidth, type Run, type TextBox } from "./text.ts";

/** How often long tables give way to other work, in rows. */
const ROWS_PER_STEP = 64;

// ─── Options ─────────────────────────────────────────────────────────────────

/** A cell's value. Numbers and booleans are shown as written; nothing is an empty cell. */
export type CellValue<C extends string = never> =
  | Inline<C>
  | number
  | bigint
  | boolean
  | null
  | undefined;

/** What every column has, whatever it shows. */
interface ColumnLook {
  /** Header text. */
  readonly header?: string;
  /** Width: points, `"30%"`, `"2fr"`, or `"auto"` to size from content. */
  readonly width?: Track | "auto";
  readonly align?: Exclude<Align, "justify">;
}

/**
 * A column that reads one field of each row. One member per field, so that
 * `format` receives that field's own type: with `key: "price"` on rows whose
 * price is a number, `format: (value) => value.toFixed(2)` just works. A
 * field a cell can't show as it is (a `Date`, an object) must have a
 * `format`, which the compiler then asks for.
 */
type KeyedColumn<R, C extends string> = {
  readonly [K in keyof R & string]:
    & ColumnLook
    & {
      /** The field to read when rows are objects. */
      readonly key: K;
    }
    & Formatted<R[K], (value: R[K], row: R) => CellValue<C>, C>;
}[keyof R & string];

/**
 * A column's `format`: optional when a cell can show the field as it is, or
 * when its type isn't known (`unknown`, `any`); required otherwise. The
 * brackets keep a union such as `string | Date` whole, so one member a cell
 * can't show is enough to require it.
 */
type Formatted<Field, Format, C extends string> = unknown extends Field
  ? { readonly format?: Format }
  : [Field] extends [CellValue<C>] ? { readonly format?: Format }
  : { readonly format: Format };

/** A column read by position (array rows), or computed from the whole row. */
interface FreeColumn<R, C extends string> extends ColumnLook {
  readonly key?: undefined;
  /** Turn a value into what the cell shows. */
  readonly format?: (value: unknown, row: R) => CellValue<C>;
}

/** A table column, in a list made only of column objects. */
export type Column<R, C extends string = never> = KeyedColumn<R, C> | FreeColumn<R, C>;

/**
 * A table column in a list that also holds name shorthands. `format` takes
 * its value untyped here: with strings in the list, TypeScript can no longer
 * tell which column an object without a `key` is, and would leave the
 * callback's parameters untyped. Write every column as an object to get
 * `Column`'s typed values.
 */
export type LooseColumn<R, C extends string = never> =
  | {
    readonly [K in keyof R & string]:
      & ColumnLook
      & {
        /** The field to read when rows are objects. */
        readonly key: K;
      }
      & Formatted<R[K], (value: unknown, row: R) => CellValue<C>, C>;
  }[keyof R & string]
  | FreeColumn<R, C>;

/** Which grid lines to draw. */
export type TableBorders = "all" | "rows" | "none";

/** Options for `table()`. `Col` is what the column list holds. */
export interface TableOptions<
  R,
  C extends string = never,
  Col = string | LooseColumn<R, C>,
> {
  /** Columns. A string is shorthand for `{ header, key }`. */
  readonly columns: readonly Col[];
  /** Rows: objects read through `key`, or arrays read by position. */
  readonly rows: readonly R[];
  /** Shade alternate rows. */
  readonly striped?: boolean;
  readonly borders?: TableBorders;
  /** Repeat the header on each page. */
  readonly repeatHeader?: boolean;
  readonly size?: number;
  readonly font?: string;
  readonly cellPadding?: number;
  readonly headerFill?: Color<C>;
  readonly headerColor?: Color<C>;
  readonly stripeFill?: Color<C>;
  readonly color?: Color<C>;
  readonly after?: number;
}

// ─── Laid-out rows ───────────────────────────────────────────────────────────

interface TableCell {
  readonly box: TextBox;
  readonly x: number;
}

interface TableRow {
  readonly cells: readonly TableCell[];
  readonly height: number;
  readonly fill: Rgba | null;
}

function rowHeight(cells: readonly TableCell[], padding: number): number {
  return Math.max(0, ...cells.map((cell) => cell.box.height)) + padding * 2;
}

function drawRow(
  out: Element[],
  row: TableRow,
  x: number,
  y: number,
  width: number,
  padding: number,
): void {
  if (row.fill !== null) {
    out.push({
      rect: { x, y, width, height: row.height, radius: 0, fill: row.fill, stroke: null },
    });
  }
  for (const cell of row.cells) cell.box.draw(out, x + cell.x + padding, y + padding);
}

/** Divide a row between lines. Returns null when no line fits in `height`. */
function splitRow(
  row: TableRow,
  height: number,
  padding: number,
): readonly [TableRow, TableRow] | null {
  const lineBox = row.cells[0]?.box.lineBox ?? 0;
  const lines = lineBox > 0 ? Math.floor((height - padding * 2) / lineBox) : 0;
  if (lines < 1) return null;

  const heads = row.cells.map((cell) => ({ ...cell, box: cell.box.take(lines)[0] }));
  const tails = row.cells.map((cell) => ({ ...cell, box: cell.box.take(lines)[1] }));
  return [
    { ...row, cells: heads, height: rowHeight(heads, padding) },
    { ...row, cells: tails, height: rowHeight(tails, padding) },
  ];
}

// ─── Table box ───────────────────────────────────────────────────────────────

interface TableLook {
  readonly width: number;
  readonly padding: number;
  /** Column edges from the left, without the outer two. */
  readonly edges: readonly number[];
  readonly header: TableRow | null;
  readonly repeatHeader: boolean;
  /** The tallest a page's content can be: rows that fit in it aren't split. */
  readonly pageHeight: number;
  readonly rowLines: boolean;
  readonly columnLines: boolean;
  readonly frame: boolean;
  readonly stroke: StrokeMessage;
}

/** The rows of one table, or the part of them on one page. */
class TableBox implements Box {
  private readonly look: TableLook;
  private readonly rows: readonly TableRow[];
  private readonly start: number;
  private readonly end: number;
  /** What's left of the row at `start`, after a split through it. */
  private readonly remainder: TableRow | null;
  private readonly showHeader: boolean;

  constructor(
    look: TableLook,
    rows: readonly TableRow[],
    range: { readonly start: number; readonly end: number; readonly header: boolean },
    remainder: TableRow | null = null,
  ) {
    this.look = look;
    this.rows = rows;
    this.start = range.start;
    this.end = range.end;
    this.showHeader = range.header;
    this.remainder = remainder;
  }

  /** Whether a row could sit whole on a page of its own, under the header. */
  private fitsOnAPage(row: TableRow): boolean {
    const repeated = this.look.repeatHeader ? this.look.header?.height ?? 0 : 0;
    return row.height + Math.max(repeated, this.headerHeight) <= this.look.pageHeight;
  }

  private rowAt(index: number): TableRow | undefined {
    return index === this.start && this.remainder !== null ? this.remainder : this.rows[index];
  }

  private get headerHeight(): number {
    return this.showHeader ? this.look.header?.height ?? 0 : 0;
  }

  get height(): number {
    let total = this.headerHeight;
    for (let index = this.start; index < this.end; index++) {
      total += this.rowAt(index)?.height ?? 0;
    }
    return total;
  }

  get minHead(): number {
    const row = this.rowAt(this.start);
    if (row === undefined) return this.headerHeight;
    if (this.fitsOnAPage(row)) return this.headerHeight + row.height;
    const firstLine = (row.cells[0]?.box.lineBox ?? 0) + this.look.padding * 2;
    return this.headerHeight + Math.min(row.height, firstLine);
  }

  draw(out: Element[], x: number, y: number): void {
    const { width, padding, header } = this.look;
    let cursor = y;
    const dividers: number[] = [];

    if (this.showHeader && header !== null) {
      drawRow(out, header, x, cursor, width, padding);
      cursor += header.height;
      dividers.push(cursor);
    }
    for (let index = this.start; index < this.end; index++) {
      const row = this.rowAt(index);
      if (row === undefined) break;
      drawRow(out, row, x, cursor, width, padding);
      cursor += row.height;
      if (index < this.end - 1) dividers.push(cursor);
    }

    this.drawGrid(out, x, y, cursor, dividers);
  }

  private drawGrid(
    out: Element[],
    x: number,
    top: number,
    bottom: number,
    dividers: readonly number[],
  ): void {
    const { width, edges, stroke, rowLines, columnLines, frame } = this.look;
    if (rowLines) {
      for (const y of dividers) {
        out.push({ line: { x1: x, y1: y, x2: x + width, y2: y, stroke } });
      }
    }
    if (columnLines) {
      for (const edge of edges) {
        const lineX = x + edge;
        out.push({ line: { x1: lineX, y1: top, x2: lineX, y2: bottom, stroke } });
      }
    }
    if (frame) {
      out.push({
        rect: { x, y: top, width, height: bottom - top, radius: 0, fill: null, stroke },
      });
    }
  }

  split(height: number, final: boolean): Split | null {
    if (this.height <= height) return [this, null];

    let used = this.headerHeight;
    let index = this.start;
    while (index < this.end && used + (this.rowAt(index)?.height ?? 0) <= height) {
      used += this.rowAt(index)?.height ?? 0;
      index++;
    }

    const continuation = this.look.header !== null && this.look.repeatHeader;
    const row = this.rowAt(index);

    // A row that fits on a page waits for the next one instead of being cut.
    // At the top of this box that means asking the parent for a new page,
    // unless the box already starts one: then it's as high as it will get
    // (a header taller than expected, say), and the row is cut after all.
    const whole = row !== undefined && this.fitsOnAPage(row);
    const atTop = index === this.start;
    if (whole && atTop && !final) return null;
    const part = row === undefined || (whole && !atTop)
      ? null
      : splitRow(row, height - used, this.look.padding);

    if (part !== null) {
      const head = new TableBox(
        this.look,
        this.partialRows(index, part[0]),
        { start: 0, end: index - this.start + 1, header: this.showHeader },
      );
      const tail = new TableBox(
        this.look,
        this.rows,
        { start: index, end: this.end, header: continuation },
        part[1],
      );
      return [head, tail];
    }

    if (index === this.start) return null;

    const head = new TableBox(
      this.look,
      this.rows,
      { start: this.start, end: index, header: this.showHeader },
      this.remainder,
    );
    const tail = new TableBox(this.look, this.rows, {
      start: index,
      end: this.end,
      header: continuation,
    });
    return [head, tail];
  }

  /** The rows from `start` up to `index`, ending in a row cut short. */
  private partialRows(index: number, last: TableRow): TableRow[] {
    const rows: TableRow[] = [];
    for (let at = this.start; at < index; at++) {
      const row = this.rowAt(at);
      if (row !== undefined) rows.push(row);
    }
    rows.push(last);
    return rows;
  }
}

// ─── Column widths ───────────────────────────────────────────────────────────

/**
 * Space for `auto` columns: everyone's preferred width when it all fits, with
 * the leftover shared out. When it doesn't fit, each column keeps its longest
 * word and the rest is shared in proportion to what wrapping costs it.
 */
function autoWidths(
  natural: readonly { readonly min: number; readonly max: number }[],
  space: number,
): number[] {
  const wanted = natural.reduce((sum, width) => sum + width.max, 0);
  if (wanted <= space) {
    const scale = wanted > 0 ? space / wanted : 0;
    return natural.map((width) =>
      wanted > 0 ? width.max * scale : space / Math.max(1, natural.length)
    );
  }

  const least = natural.reduce((sum, width) => sum + width.min, 0);
  if (least >= space) {
    return natural.map((width) => (width.min / Math.max(1, least)) * space);
  }
  const flexible = wanted - least;
  return natural.map((width) =>
    width.min + (flexible > 0 ? ((width.max - width.min) / flexible) * (space - least) : 0)
  );
}

interface ResolvedColumn {
  readonly header: string;
  readonly key: string | null;
  readonly width: Track | "auto";
  readonly align: Exclude<Align, "justify">;
  readonly format: ((value: unknown, row: unknown) => CellValue<string>) | null;
}

function resolveColumns(columns: TableOptions<unknown, string>["columns"]): ResolvedColumn[] {
  return columns.map((column) =>
    typeof column === "string"
      ? { header: column, key: column, width: "auto", align: "left", format: null }
      : {
        header: column.header ?? "",
        key: (column.key as string | undefined) ?? null,
        width: column.width ?? "auto",
        align: column.align ?? "left",
        format: column.format ?? null,
      }
  );
}

function cellContent(
  column: ResolvedColumn,
  index: number,
  row: unknown,
): Inline<string> {
  const value: unknown = Array.isArray(row)
    ? row[index]
    : column.key === null
    ? undefined
    : (row as Record<string, unknown>)[column.key];
  const shown: unknown = column.format === null ? value : column.format(value, row);
  if (shown === null || shown === undefined) return "";
  if (typeof shown === "string") return shown;
  if (typeof shown === "number" || typeof shown === "boolean" || typeof shown === "bigint") {
    return String(shown);
  }
  if (isInline(shown)) return shown;

  // The types can't rule this out: a field of any type may sit under a `key`.
  const name = column.header !== "" ? column.header : column.key ?? String(index + 1);
  const kind = shown instanceof Date ? "a Date" : Array.isArray(shown) ? "an array" : `a ${typeof shown}`;
  throw new SaurioError(
    "layout",
    `Column "${name}" holds ${kind}, which a cell can't show. Give the column a ` +
      "format() that returns text.",
  );
}

function isSpan(value: unknown): value is Span<string> {
  return typeof value === "object" && value !== null &&
    typeof (value as { readonly text?: unknown }).text === "string";
}

/** Whether a value is text a cell can set: a span, or a list of strings and spans. */
function isInline(value: unknown): value is Exclude<Inline<string>, string> {
  return Array.isArray(value)
    ? value.every((part) => typeof part === "string" || isSpan(part))
    : isSpan(value);
}

function* columnWidths(
  columns: readonly ResolvedColumn[],
  headerRuns: readonly Run[][],
  bodyRuns: readonly (readonly Run[][])[],
  width: number,
  padding: number,
): Work<number[]> {
  const tracks: Track[] = columns.map((column) => (column.width === "auto" ? 0 : column.width));
  const autos = columns.flatMap((column, index) => (column.width === "auto" ? [index] : []));
  if (autos.length === 0) return resolveTracks(tracks, width);

  const natural = autos.map((column) => {
    const header = naturalWidth(headerRuns[column] ?? []);
    return { min: header.min + padding * 2, max: header.max + padding * 2 };
  });

  for (const [rowIndex, row] of bodyRuns.entries()) {
    for (const [slot, column] of autos.entries()) {
      const cell = naturalWidth(row[column] ?? []);
      const current = natural[slot];
      if (current !== undefined) {
        natural[slot] = {
          min: Math.max(current.min, cell.min + padding * 2),
          max: Math.max(current.max, cell.max + padding * 2),
        };
      }
    }
    if (rowIndex % ROWS_PER_STEP === 0) yield;
  }

  // `auto` columns size themselves before `fr` columns share what's left:
  // otherwise the shares would take everything and leave them no width.
  const shares = tracks.map(isShare);
  const sized = resolveTracks(tracks.map((track, index) => (shares[index] === true ? 0 : track)), width);
  const space = width - sized.reduce((sum, value) => sum + value, 0);
  const wanted = natural.reduce((sum, value) => sum + value.max, 0);
  // Next to a share, an `auto` column takes what its content asks for and
  // no more. Without one, the `auto` columns fill the table between them.
  const shared = shares.includes(true) && wanted <= space
    ? natural.map((value) => value.max)
    : autoWidths(natural, space);
  for (const [slot, column] of autos.entries()) tracks[column] = shared[slot] ?? 0;
  return resolveTracks(tracks, width);
}

function isShare(track: Track): boolean {
  return typeof track === "string" && track.endsWith("fr");
}

// ─── Block ───────────────────────────────────────────────────────────────────

function layoutRow(
  runs: readonly Run[][],
  columns: readonly ResolvedColumn[],
  widths: readonly number[],
  padding: number,
  lineHeight: number,
  fill: Rgba | null,
): TableRow {
  const cells: TableCell[] = [];
  let x = 0;
  for (const [index, cellRuns] of runs.entries()) {
    const width = widths[index] ?? 0;
    cells.push({
      x,
      box: layoutText(cellRuns, {
        width: Math.max(0, width - padding * 2),
        lineHeight,
        align: columns[index]?.align ?? "left",
      }),
    });
    x += width;
  }
  return { cells, height: rowHeight(cells, padding), fill };
}

function buildLook(
  env: LayoutEnv,
  options: TableOptions<unknown, string>,
  width: number,
  widths: readonly number[],
  padding: number,
  header: TableRow | null,
): TableLook {
  const borders = options.borders ?? "rows";
  const edges: number[] = [];
  let x = 0;
  for (const value of widths.slice(0, -1)) {
    x += value;
    edges.push(x);
  }
  return {
    width,
    padding,
    edges,
    header,
    repeatHeader: options.repeatHeader ?? true,
    pageHeight: env.contentHeight,
    rowLines: borders !== "none",
    columnLines: borders === "all",
    frame: borders === "all",
    stroke: { color: env.color("border"), width: env.theme.metrics.hairline },
  };
}

/** A table. */
export function table(options: TableOptions<unknown, string>): Block {
  return function* (env, width) {
    const { type, fonts, metrics } = env.theme;
    if (options.columns.length === 0) {
      throw new SaurioError("layout", "A table needs at least one column");
    }

    const columns = resolveColumns(options.columns);
    const padding = nonNegative("cell padding", options.cellPadding ?? metrics.cellPadding);
    const lineHeight = type.lineHeight;
    const body: TextStyle = {
      font: options.font ?? fonts.body,
      size: options.size ?? type.size,
      color: env.color(options.color ?? "text"),
      bold: false,
      italic: false,
    };
    const head: TextStyle = {
      ...body,
      color: env.color(options.headerColor ?? "onAccent"),
      bold: true,
    };

    const hasHeader = columns.some((column) => column.header !== "");
    const headerRuns = columns.map((column) => env.runs(column.header, head));

    const bodyRuns: Run[][][] = [];
    for (const [rowIndex, row] of options.rows.entries()) {
      bodyRuns.push(
        columns.map((column, index) => env.runs(cellContent(column, index, row), body)),
      );
      if (rowIndex % ROWS_PER_STEP === 0) yield;
    }

    const widths = yield* columnWidths(columns, headerRuns, bodyRuns, width, padding);

    const header = hasHeader
      ? layoutRow(headerRuns, columns, widths, padding, lineHeight, env.color(options.headerFill ?? "accent"))
      : null;
    const stripe = options.striped === true ? env.color(options.stripeFill ?? "surface") : null;

    const rows: TableRow[] = [];
    for (const [rowIndex, runs] of bodyRuns.entries()) {
      rows.push(
        layoutRow(runs, columns, widths, padding, lineHeight, rowIndex % 2 === 1 ? stripe : null),
      );
      if (rowIndex % ROWS_PER_STEP === 0) yield;
    }

    const look = buildLook(env, options, width, widths, padding, header);
    const box = new TableBox(look, rows, { start: 0, end: rows.length, header: hasHeader });
    return { box, after: options.after ?? metrics.gap };
  };
}
