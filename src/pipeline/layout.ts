/**
 * Layout of a whole document: content into pages, bands onto each page.
 *
 * Content is paginated first because a footer can show the total page count.
 * Rendering the same document twice runs this again from the recorded blocks
 * and changes nothing in the document.
 */

import { Canvas } from "../canvas.ts";
import { SaurioError } from "../errors.ts";
import { Flow } from "../flow.ts";
import { layoutBlocks } from "../layout/blocks.ts";
import { paginate } from "../layout/box.ts";
import type { Box, Stack } from "../layout/box.ts";
import { LayoutEnv } from "../layout/env.ts";
import type { Band, DocumentModel, PageContext } from "../pdf.ts";
import type { ConfigMessage, Element, PreparedDocument } from "../protocol.ts";
import type { Work } from "../scheduler.ts";

/** Producer written into every file's metadata. */
const PRODUCER = "SaurioPDF";

const WHITE = 255;

/** Elements serialized per scheduler step: ~0.3-1ms of JSON. */
const ELEMENTS_PER_STEP = 1024;

/**
 * A page as the core reads it: the same text as `JSON.stringify({ width,
 * height, elements })`, built in slices so that a page with tens of thousands
 * of elements doesn't hold the thread while it's written.
 *
 * @internal
 */
export function* pageMessage(
  width: number,
  height: number,
  elements: readonly Element[],
): Work<string> {
  if (elements.length <= ELEMENTS_PER_STEP) return JSON.stringify({ width, height, elements });
  const slices: string[] = [];
  for (let start = 0; start < elements.length; start += ELEMENTS_PER_STEP) {
    yield;
    // Each slice is an array: without its brackets, slices join into one.
    slices.push(JSON.stringify(elements.slice(start, start + ELEMENTS_PER_STEP)).slice(1, -1));
  }
  const size = `"width":${JSON.stringify(width)},"height":${JSON.stringify(height)}`;
  return `{${size},"elements":[${slices.join(",")}]}`;
}

function configOf(model: DocumentModel): ConfigMessage {
  const { options } = model;
  return {
    title: options.title ?? null,
    author: options.author ?? null,
    subject: options.subject ?? null,
    keywords: options.keywords ?? [],
    language: options.language ?? null,
    creator: options.creator ?? PRODUCER,
    producer: PRODUCER,
    pdfa: options.pdfa ?? null,
    compress: options.compress ?? true,
  };
}

function* layoutBand(
  band: Band,
  env: LayoutEnv,
  width: number,
  context: PageContext,
): Work<Stack> {
  const flow = new Flow<string>();
  band.fill(flow, context);
  return yield* layoutBlocks(flow.blocks(), env, width);
}

/** The space a band reserves, measured from the first page unless given. */
function* bandHeight(
  band: Band | null,
  env: LayoutEnv,
  width: number,
  context: PageContext,
): Work<number> {
  if (band === null) return 0;
  if (band.height !== null) return band.height;
  return (yield* layoutBand(band, env, width, context)).height;
}

function isWhite(env: LayoutEnv): boolean {
  const paper = env.color("paper");
  return paper[0] === WHITE && paper[1] === WHITE && paper[2] === WHITE;
}

function* drawBand(
  out: Element[],
  band: Band,
  env: LayoutEnv,
  width: number,
  reserved: number,
  context: PageContext,
  x: number,
  y: (height: number) => number,
): Work<void> {
  const box = yield* layoutBand(band, env, width, context);
  if (box.height > reserved + 0.5) {
    throw new SaurioError(
      "layout",
      `Page ${context.page}'s header or footer needs ${Math.ceil(box.height)}pt, but ` +
        `${Math.floor(reserved)}pt are reserved. Pass a larger { height }.`,
    );
  }
  box.draw(out, x, y(box.height));
}

/**
 * Turn a document into page messages, ready for the core. `signal` is the
 * render's, so that aborting it also cancels images still being read.
 */
export function* layoutDocument(
  model: DocumentModel,
  signal?: AbortSignal,
): Work<PreparedDocument> {
  const { width, height, margin, theme, header, footer, background } = model;
  const env = new LayoutEnv(theme, model.options.maxImagePixels, signal);
  const gap = theme.metrics.gap;
  const innerWidth = width - margin.left - margin.right;
  const sample: PageContext = { page: 1, pages: 1, width, height };

  const headerHeight = yield* bandHeight(header, env, innerWidth, sample);
  const footerHeight = yield* bandHeight(footer, env, innerWidth, sample);
  const top = margin.top + (header === null ? 0 : headerHeight + gap);
  const bottom = margin.bottom + (footer === null ? 0 : footerHeight + gap);

  const contentHeight = height - top - bottom;
  // Written as "not above zero" so a NaN fails here too.
  if (!(innerWidth > 0) || !(contentHeight > 0)) {
    throw new SaurioError(
      "layout",
      `Margins, header and footer leave no room on a ${width}×${height}pt page`,
    );
  }
  env.contentHeight = contentHeight;

  const content = yield* layoutBlocks(model.content.blocks(), env, innerWidth);
  const pages: Box[] = yield* paginate(content, contentHeight);

  const messages: string[] = [];
  for (const [index, page] of pages.entries()) {
    const context: PageContext = { page: index + 1, pages: pages.length, width, height };
    const elements: Element[] = [];

    if (!isWhite(env)) {
      elements.push({
        rect: { x: 0, y: 0, width, height, radius: 0, fill: env.color("paper"), stroke: null },
      });
    }
    if (background !== null) {
      const canvas = new Canvas<string>();
      background(canvas, context);
      (yield* canvas.resolve(env))(elements, 0, 0);
    }
    if (header !== null) {
      yield* drawBand(elements, header, env, innerWidth, headerHeight, context, margin.left, () =>
        margin.top);
    }

    page.draw(elements, margin.left, top);

    if (footer !== null) {
      const floor = height - margin.bottom;
      yield* drawBand(elements, footer, env, innerWidth, footerHeight, context, margin.left, (h) =>
        floor - h);
    }

    messages.push(yield* pageMessage(width, height, elements));
    yield;
  }

  return {
    config: JSON.stringify(configOf(model)),
    images: env.images.images,
    pages: messages,
  };
}
