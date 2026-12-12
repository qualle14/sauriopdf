/**
 * Shared test helpers. Layout is tested through the page messages it produces,
 * so tests see exactly what the core receives.
 */

import type { PDF } from "../src/index.ts";
import { layoutDocument } from "../src/pipeline/layout.ts";
import type { Element, PageMessage } from "../src/protocol.ts";
import { ensureWasm } from "../src/runtime/wasm.ts";
import { schedule } from "../src/scheduler.ts";

/** Lay out a document and return its pages. */
export async function pagesOf<C extends string>(pdf: PDF<C>): Promise<PageMessage[]> {
  await ensureWasm();
  const prepared = await schedule(layoutDocument(pdf.model()));
  return prepared.pages.map((page) => JSON.parse(page) as PageMessage);
}

type TextElement = Extract<Element, { text: unknown }>["text"];

/** The text elements of a page. */
export function textsOf(page: PageMessage | undefined): TextElement[] {
  return (page?.elements ?? []).flatMap((element) => "text" in element ? [element.text] : []);
}

/** Every string drawn in a document, in order. */
export function allText(pages: readonly PageMessage[]): string[] {
  return pages.flatMap((page) => textsOf(page).map((text) => text.text));
}

/** A paragraph of `words` words. */
export function lorem(words: number): string {
  return Array.from({ length: words }, (_, index) => `word${index % 13}`).join(" ");
}

/** The smallest valid PNG, 1×1 pixel. */
export const PIXEL_PNG: Uint8Array = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (character) => character.charCodeAt(0),
);

/** Assert something is a PDF. */
export function isPdf(bytes: Uint8Array): boolean {
  return String.fromCharCode(...bytes.subarray(0, 4)) === "%PDF";
}
