/**
 * PDF: a document, and the front door of the library.
 *
 * @example
 * ```ts
 * const pdf = new PDF({ title: "Hello", theme: defineTheme({ accent: "#0f766e" }) });
 * pdf.h1("Hello").p(["This is ", bold("easy"), "."]);
 * await pdf.save("hello.pdf");
 * ```
 */

import { Canvas } from "./canvas.ts";
import { asSaurioError, nonNegative, positive, SaurioError } from "./errors.ts";
import { Flow } from "./flow.ts";
import type { Insets } from "./layout/box.ts";
import { pageBreak } from "./layout/blocks.ts";
import type { PreparedDocument } from "./protocol.ts";
import { layoutDocument } from "./pipeline/layout.ts";
import { drawDocument } from "./pipeline/draw.ts";
import { type RunOptions, schedule, throwIfAborted } from "./scheduler.ts";
import { writeBytes } from "./runtime/env.ts";
import type { ResourcePath } from "./runtime/env.ts";
import { ensureWasm } from "./runtime/wasm.ts";
import { type Theme, themes } from "./theme/theme.ts";

// ─── Options ─────────────────────────────────────────────────────────────────

/** A named paper size. */
export type PageSizeName = "A3" | "A4" | "A5" | "Letter" | "Legal" | "Tabloid";

/** Paper sizes in points, short edge first. */
const PAGE_SIZES: Readonly<Record<PageSizeName, readonly [number, number]>> = {
  A3: [842, 1191],
  A4: [595, 842],
  A5: [420, 595],
  Letter: [612, 792],
  Legal: [612, 1008],
  Tabloid: [792, 1224],
};

const DEFAULT_MARGIN = 56;

/** Supported PDF/A levels. The "a" levels need tagged PDF, which isn't produced. */
export type PdfALevel = "1b" | "2b" | "2u" | "3b" | "3u";

/** Page margins: one value, `[vertical, horizontal]`, four sides, or by name. */
export type Margin =
  | number
  | readonly [vertical: number, horizontal: number]
  | readonly [top: number, right: number, bottom: number, left: number]
  | Insets;

/** Document settings. Everything is optional. */
export interface PDFOptions<C extends string = never> {
  readonly title?: string;
  readonly author?: string;
  readonly subject?: string;
  readonly keywords?: readonly string[];
  /** Natural language, as a BCP 47 tag such as `"es-MX"`. */
  readonly language?: string;
  readonly creator?: string;
  /** A paper name, or `[width, height]` in points. */
  readonly size?: PageSizeName | readonly [number, number];
  readonly orientation?: "portrait" | "landscape";
  readonly margin?: Margin;
  /** How the document looks. Build one with `defineTheme()`. */
  readonly theme?: Theme<C>;
  /** Validate against a PDF/A level. Rendering fails if the document breaks it. */
  readonly pdfa?: PdfALevel;
  /** Compress page content. On by default. */
  readonly compress?: boolean;
  /**
   * The most pixels (width × height) an image may have, 100 million by
   * default. Guards against files that claim a size no memory could hold.
   */
  readonly maxImagePixels?: number;
}

/** What page-level callbacks receive. */
export interface PageContext {
  /** This page's number, from 1. */
  readonly page: number;
  /** How many pages the document has. */
  readonly pages: number;
  /** Page size in points. */
  readonly width: number;
  readonly height: number;
}

/** Options for `header()` and `footer()`. */
export interface BandOptions {
  /** Reserved height. Without it, the first page's content decides. */
  readonly height?: number;
}

/** Options for `response()`. */
export interface ResponseOptions extends RunOptions {
  /** File name offered to the browser. */
  readonly filename?: string;
  /** Open in the browser instead of downloading. */
  readonly inline?: boolean;
}

/** Fills a header or footer. */
export type BandCallback<C extends string> = (band: Flow<C>, context: PageContext) => void;

/** Draws behind a page's content. */
export type BackgroundCallback<C extends string> = (
  canvas: Canvas<C>,
  context: PageContext,
) => void;

/** A header or footer as registered. */
export interface Band {
  readonly fill: BandCallback<string>;
  readonly height: number | null;
}

/** Everything layout needs from a document. Internal. */
export interface DocumentModel {
  readonly options: PDFOptions<string>;
  readonly theme: Theme<string>;
  readonly width: number;
  readonly height: number;
  readonly margin: Insets;
  readonly content: Flow<string>;
  readonly header: Band | null;
  readonly footer: Band | null;
  readonly background: BackgroundCallback<string> | null;
}

// ─── Resolving options ───────────────────────────────────────────────────────

function pageSize(options: PDFOptions<string>): readonly [number, number] {
  const size = options.size ?? "A4";
  const [first, second] = typeof size === "string" ? PAGE_SIZES[size] ?? [] : size;
  const usable = (side: number | undefined): side is number =>
    side !== undefined && Number.isFinite(side) && side > 0;
  if (!usable(first) || !usable(second)) {
    const names = Object.keys(PAGE_SIZES).join(", ");
    throw new SaurioError(
      "layout",
      `Invalid page size ${JSON.stringify(size)}: use one of ${names}, or [width, height]`,
    );
  }

  const wide = first > second;
  const landscape = options.orientation === "landscape";
  const swap = options.orientation !== undefined && landscape !== wide;
  return swap ? [second, first] : [first, second];
}

function marginSides(margin: Margin): Insets {
  if (typeof margin === "number") {
    return { top: margin, right: margin, bottom: margin, left: margin };
  }
  if ("top" in margin) return margin;
  const [first, second, third, fourth] = margin as readonly number[];
  const top = first ?? 0;
  const right = second ?? top;
  return { top, right, bottom: third ?? top, left: fourth ?? right };
}

function resolveMargin(margin: Margin): Insets {
  const { top, right, bottom, left } = marginSides(margin);
  return {
    top: nonNegative("margin", top),
    right: nonNegative("margin", right),
    bottom: nonNegative("margin", bottom),
    left: nonNegative("margin", left),
  };
}

function bandOf<C extends string>(fill: BandCallback<C>, options: BandOptions): Band {
  const height = options.height === undefined ? null : nonNegative("band height", options.height);
  return { fill, height };
}

// ─── File names in headers ───────────────────────────────────────────────────

const DEFAULT_FILENAME = "document.pdf";

/**
 * The `filename` parameters of a `Content-Disposition` header, as RFC 6266
 * asks: a plain ASCII name every client understands, and when the real name
 * has anything else (accents, other scripts), the full name percent-encoded
 * as `filename*`, which current browsers prefer. A header value can't carry
 * those characters raw: `Headers` rejects them.
 */
function filenameParameters(name: string = DEFAULT_FILENAME): string {
  // Control characters can't appear in a file name or a header.
  // deno-lint-ignore no-control-regex
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, "");
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const plain = `filename="${ascii === "" ? DEFAULT_FILENAME : ascii}"`;
  if (ascii === clean) return plain;

  // `encodeURIComponent` leaves these four alone, but RFC 5987 doesn't.
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${plain}; filename*=UTF-8''${encoded}`;
}

// ─── Document ────────────────────────────────────────────────────────────────

/** A PDF document. Add content, then `render()` or `save()`. */
export class PDF<C extends string = never> extends Flow<C> {
  private readonly options: PDFOptions<C>;
  private headerBand: Band | null = null;
  private footerBand: Band | null = null;
  private backgroundDraw: BackgroundCallback<string> | null = null;

  constructor(options: PDFOptions<C> = {}) {
    super();
    this.options = options;
    // Fail where the mistake is, not at render time.
    pageSize(options);
    resolveMargin(options.margin ?? DEFAULT_MARGIN);
    if (options.maxImagePixels !== undefined) positive("maxImagePixels", options.maxImagePixels);
  }

  /**
   * A band repeated at the top of every page, inside the margin.
   *
   * @example
   * ```ts
   * pdf.header((band) => band.p("ACME", { bold: true, color: "muted" }));
   * ```
   */
  header(fill: BandCallback<C>, options: BandOptions = {}): this {
    this.headerBand = bandOf(fill, options);
    return this;
  }

  /**
   * A band repeated at the bottom of every page, inside the margin.
   *
   * @example
   * ```ts
   * pdf.footer((band, { page, pages }) => {
   *   band.p(`Page ${page} of ${pages}`, { align: "center", color: "muted" });
   * });
   * ```
   */
  footer(fill: BandCallback<C>, options: BandOptions = {}): this {
    this.footerBand = bandOf(fill, options);
    return this;
  }

  /** Draw behind every page's content, from the page's top-left corner. */
  background(draw: BackgroundCallback<C>): this {
    this.backgroundDraw = draw;
    return this;
  }

  /** Start a new page. */
  pageBreak(): this {
    return this.push(pageBreak());
  }

  /**
   * The document as layout sees it.
   *
   * @internal
   */
  model(): DocumentModel {
    const options = this.options;
    const [width, height] = pageSize(options);
    return {
      options,
      theme: options.theme ?? themes.light,
      width,
      height,
      margin: resolveMargin(options.margin ?? DEFAULT_MARGIN),
      content: this,
      header: this.headerBand,
      footer: this.footerBand,
      background: this.backgroundDraw,
    };
  }

  /**
   * Lay out and draw the document. This takes turns with other work on the
   * thread, and rendering again after adding content is fine.
   */
  async render(options: RunOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
    throwIfAborted(options.signal);
    await ensureWasm();
    const run = function* (model: DocumentModel) {
      const prepared: PreparedDocument = yield* layoutDocument(model, options.signal);
      return yield* drawDocument(prepared);
    };
    try {
      return await schedule(run(this.model()), options);
    } catch (cause) {
      throw asSaurioError(cause, "render");
    }
  }

  /** Render and write to a file. */
  async save(path: ResourcePath, options: RunOptions = {}): Promise<void> {
    await writeBytes(path, await this.render(options));
  }

  /** Render into a `Response`, for `fetch` handlers on any runtime. */
  async response(options: ResponseOptions = {}): Promise<Response> {
    const bytes = await this.render(options);
    const disposition = options.inline === true ? "inline" : "attachment";
    return new Response(bytes, {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `${disposition}; ${filenameParameters(options.filename)}`,
      },
    });
  }
}
