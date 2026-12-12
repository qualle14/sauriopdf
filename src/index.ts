/**
 * SaurioPDF: PDF generation for Node.js, Bun, Deno, Cloudflare Workers and
 * browsers.
 *
 * @example
 * ```ts
 * import { bold, defineTheme, PDF } from "sauriopdf";
 *
 * const pdf = new PDF({ title: "Invoice", theme: defineTheme({ accent: "#0f766e" }) });
 * pdf.h1("Invoice #1042").p(["Due ", bold("March 31")]);
 * await pdf.save("invoice.pdf");
 * ```
 *
 * @module
 */

export type {
  CanvasTextOptions,
  ShapeStyle,
} from "./canvas.ts";
export { Canvas } from "./canvas.ts";
export { type ErrorCode, SaurioError } from "./errors.ts";
export type { CanvasOptions, ColumnFlows, FlowCallback } from "./flow.ts";
export { Flow } from "./flow.ts";
export { type FontFiles, type FontSource, registerFont } from "./fonts.ts";
export { type ImageSize, type ImageSource, imageSize } from "./images.ts";
export type {
  CalloutOptions,
  CalloutTone,
  CodeOptions,
  ColumnOptions,
  ImageOptions,
  ListOptions,
  RuleOptions,
  SectionOptions,
  TextOptions,
  Track,
} from "./layout/blocks.ts";
export type { Insets } from "./layout/box.ts";
export { bold, type Inline, italic, link, type Span } from "./layout/env.ts";
export type {
  CellValue,
  Column,
  LooseColumn,
  TableBorders,
  TableOptions,
} from "./layout/table.ts";
export type { Align } from "./layout/text.ts";
export {
  type BackgroundCallback,
  type BandCallback,
  type BandOptions,
  type Margin,
  type PageContext,
  type PageSizeName,
  PDF,
  type PdfALevel,
  type PDFOptions,
  type ResponseOptions,
} from "./pdf.ts";
export type { LineCap, LineJoin } from "./protocol.ts";
export { useWasm, type WasmSource } from "./runtime/wasm.ts";
export type { RunOptions } from "./scheduler.ts";
export {
  type Color,
  type ColorLiteral,
  type ColorToken,
  defineTheme,
  type Theme,
  type ThemeFonts,
  type ThemeInput,
  type ThemeMetrics,
  themes,
  type ThemeType,
} from "./theme/theme.ts";
export { cm, inch, mm } from "./units.ts";

/** The library's version. */
export const VERSION = "0.5.0";
