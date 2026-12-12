/**
 * Full renders through the WASM core, including the protocol contract: Rust
 * rejects unknown fields, so rendering every element kind proves both sides of
 * the protocol still agree.
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { VERSION, imageSize, PDF, registerFont, SaurioError } from "../src/index.ts";
import { drawDocument } from "../src/pipeline/draw.ts";
import { layoutDocument } from "../src/pipeline/layout.ts";
import {
  afterCoreFailure,
  coreGeneration,
  coreVersion,
  ensureWasm,
  PdfSession,
} from "../src/runtime/wasm.ts";
import * as glue from "../wasm/sauriopdf_core.js";
import { schedule } from "../src/scheduler.ts";
import { isPdf, lorem, pagesOf, PIXEL_PNG, textsOf } from "./helpers.ts";

const FONT = fileURLToPath(
  new URL("../fonts/liberation-fonts-ttf-2.1.5/LiberationMono-Regular.ttf", import.meta.url),
);

test("package and core versions agree", async () => {
  await ensureWasm();
  assert.equal(coreVersion(), VERSION);
  for (const file of ["../package.json", "../jsr.json"]) {
    const manifest = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.equal((JSON.parse(manifest) as { version: string }).version, VERSION, file);
  }
});

test("every element kind crosses the protocol", async () => {
  const pdf = new PDF({
    title: "All",
    author: "Tests",
    subject: "Protocol",
    keywords: ["a", "b"],
    language: "en",
    creator: "test",
  });
  pdf.h1("Title").p("Text").hr().list(["one"]).code("x").callout("note", { title: "T" });
  pdf.table({ columns: ["A"], rows: [["1"]], borders: "all", striped: true });
  pdf.image(PIXEL_PNG, { width: 20 });
  pdf.section((box) => box.p("in"), { fill: "surface", border: true });
  pdf.canvas(60, (canvas) => {
    canvas
      .rect(0, 0, 20, 20, { fill: "accent", stroke: "ink", radius: 3 })
      .circle(40, 10, 8, { fill: "accent/50" })
      .line(0, 30, 50, 30, { dash: [2, 2], cap: "round", join: "bevel" })
      .path([[60, 0], [80, 0], [70, 20]], { fill: "danger", closed: true })
      .text("Label", 90, 0, { width: 60, align: "center" })
      .image(PIXEL_PNG, 160, 0, { width: 10 })
      .link("https://example.com", 0, 0, 10, 10);
  });
  assert.ok(isPdf(await pdf.render()));
});

test("the metadata actually reaches the file", async () => {
  const text = (compress: boolean): Promise<string> => {
    const pdf = new PDF({ title: "Findable Title", keywords: ["Needle"], compress });
    pdf.p(lorem(800));
    return pdf.render().then((bytes) => new TextDecoder("latin1").decode(bytes));
  };
  const plain = await text(false);
  assert.ok(plain.includes("Findable Title"));
  assert.ok(plain.includes("Needle"));
});

test("compress changes the output", async () => {
  const size = async (compress: boolean): Promise<number> => {
    const pdf = new PDF({ compress });
    pdf.p(lorem(4000));
    return (await pdf.render()).length;
  };
  assert.ok((await size(true)) < (await size(false)));
});

test("rendering twice works", async () => {
  const pdf = new PDF();
  pdf.p("again");
  assert.equal((await pdf.render()).length, (await pdf.render()).length);
});

test("the bytes sit on a plain ArrayBuffer, as Response and Blob expect", async () => {
  const pdf = new PDF();
  pdf.p("bytes");
  const bytes: Uint8Array<ArrayBuffer> = await pdf.render();
  assert.ok(bytes.buffer instanceof ArrayBuffer);
  assert.ok(isPdf(new Uint8Array(await new Response(bytes).arrayBuffer())));
});

test("a PDF/A level that needs tagging is refused", async () => {
  const pdf = new PDF({ pdfa: "2a" as "2b", title: "x", language: "en" });
  pdf.p("x");
  await assert.rejects(pdf.render(), /Unknown PDF\/A level/);
});

test("every supported PDF/A level validates", async () => {
  for (const pdfa of ["1b", "2b", "2u", "3b", "3u"] as const) {
    const pdf = new PDF({ pdfa, title: "Archive", language: "en" });
    pdf.p("Archived");
    assert.ok(isPdf(await pdf.render()), `PDF/A-${pdfa}`);
  }
});

test("an unknown font is a font error at render time", async () => {
  const pdf = new PDF();
  pdf.p("x", { font: "Nope" });
  await assert.rejects(pdf.render(), (error: SaurioError) =>
    error.code === "font" && error.message.includes("registerFont"));
});

test("fonts register from a path, and re-registering updates metrics", async () => {
  await registerFont("Replaceable", FONT);
  const width = async (): Promise<number | undefined> => {
    const pdf = new PDF();
    pdf.p("iiii", { font: "Replaceable", align: "right" });
    return textsOf((await pagesOf(pdf))[0])[0]?.x;
  };
  const mono = await width();

  const sans = FONT.replace("LiberationMono-Regular", "LiberationSans-Regular");
  await registerFont("Replaceable", { regular: sans });
  assert.notEqual(await width(), mono);
});

test("a file that isn't a font is rejected when registering", async () => {
  await assert.rejects(
    registerFont("Junk", new Uint8Array([1, 2, 3])),
    (error: SaurioError) => error.code === "font",
  );
});

test("images load from bytes and paths, and repeats are stored once", async () => {
  const folder = mkdtempSync(join(tmpdir(), "sauriopdf-"));
  try {
    const path = join(folder, "dot.png");
    writeFileSync(path, PIXEL_PNG);

    const pdf = new PDF();
    pdf.header((band) => band.image(path, { width: 10 }));
    pdf.image(PIXEL_PNG, { width: 10 }).image(PIXEL_PNG.slice(), { width: 10 }).p(lorem(2000));
    const pages = await pagesOf(pdf);
    assert.ok(pages.length > 1);

    const indices = pages.flatMap((page) =>
      page.elements.flatMap((element) => "image" in element ? [element.image.image] : [])
    );
    assert.ok(indices.length > 3);
    assert.deepEqual([...new Set(indices)], [0]);
    assert.ok(isPdf(await pdf.render()));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a missing image file rejects instead of hanging", async () => {
  const pdf = new PDF();
  pdf.image("/definitely/not/here.png");
  await assert.rejects(pdf.render());
});

test("unsupported image bytes are an image error", async () => {
  const pdf = new PDF();
  pdf.image(new Uint8Array([1, 2, 3, 4]));
  await assert.rejects(pdf.render(), (error: SaurioError) => error.code === "image");
});

test("imageSize reads a PNG header", () => {
  assert.deepEqual(imageSize(PIXEL_PNG), { width: 1, height: 1 });
  assert.equal(imageSize(new Uint8Array(4)), null);
});

test("save writes a PDF file", async () => {
  const folder = mkdtempSync(join(tmpdir(), "sauriopdf-"));
  try {
    const path = join(folder, "out.pdf");
    const pdf = new PDF();
    pdf.p("file");
    await pdf.save(path);
    assert.ok(isPdf(readFileSync(path)));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("response carries the PDF and its headers", async () => {
  const pdf = new PDF();
  pdf.p("web");
  const response = await pdf.response({ filename: "a.pdf", inline: true });
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(response.headers.get("content-disposition"), 'inline; filename="a.pdf"');
  assert.ok(isPdf(new Uint8Array(await response.arrayBuffer())));
});

/** A PNG signature and header claiming `width`×`height`, with nothing valid after. */
function pngClaiming(width: number, height: number): Uint8Array {
  const data = new Uint8Array(64).fill(7);
  data.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(data.buffer).setUint32(16, width);
  new DataView(data.buffer).setUint32(20, height);
  return data;
}

test("regression: an image the core rejects is still an image error", async () => {
  const pdf = new PDF();
  pdf.image(pngClaiming(10, 10));
  await assert.rejects(pdf.render(), (error: SaurioError) => error.code === "image");
});

test("an image claiming more pixels than the limit is refused before decoding", async () => {
  const huge = pngClaiming(40_000, 40_000);
  await assert.rejects(
    pagesOf(new PDF().image(huge)),
    (error: SaurioError) => error.code === "image" && error.message.includes("maxImagePixels"),
  );
  // The limit is the document's to raise.
  assert.equal((await pagesOf(new PDF({ maxImagePixels: 2e9 }).image(huge))).length, 1);
});

test("regression: the same image bytes on every page are stored once", async () => {
  const pdf = new PDF();
  pdf.header((band) => band.image(PIXEL_PNG, { width: 10 }));
  pdf.footer((band) => band.image(PIXEL_PNG.slice(), { width: 10 }));
  for (let index = 0; index < 30; index++) pdf.p(lorem(120));
  const prepared = await schedule(layoutDocument(pdf.model()));
  assert.ok(prepared.pages.length > 3);
  assert.equal(prepared.images.length, 1);
});

test("regression: response accepts any file name", async () => {
  const pdf = new PDF();
  pdf.p("web");
  const disposition = async (filename: string): Promise<string | null> =>
    (await pdf.response({ filename })).headers.get("content-disposition");

  assert.equal(
    await disposition("报告 2026.pdf"),
    `attachment; filename="__ 2026.pdf"; filename*=UTF-8''%E6%8A%A5%E5%91%8A%202026.pdf`,
  );
  assert.equal(
    await disposition("año.pdf"),
    `attachment; filename="a_o.pdf"; filename*=UTF-8''a%C3%B1o.pdf`,
  );
  // Quotes and line breaks can't break out of the header.
  assert.equal(
    await disposition('a"b\r\nc.pdf'),
    `attachment; filename="a_bc.pdf"; filename*=UTF-8''a%22bc.pdf`,
  );
  assert.equal(await disposition(""), `attachment; filename="document.pdf"`);
});

test("a number the core can't read says so in plain words", async () => {
  // Layout checks its numbers, so this goes straight to the core.
  await ensureWasm();
  assert.throws(
    () => new PdfSession("{}"),
    (error: Error & { code?: string }) =>
      error.code === "render" && error.message.includes("layout engine"),
  );
});

// ─── Surviving a panic in the core ───────────────────────────────────────────

const restarted = (error: SaurioError): boolean =>
  error.code === "render" && error.message.includes("restarted");

// The published core can't be made to panic on request. These two tests need
// one built with `npm run build:wasm:testing`, whose glue has one more export,
// and are skipped without it. The library itself never refers to that export.
const panicForTesting = (glue as { readonly panicForTesting?: () => void }).panicForTesting;
const panic = (): void => {
  try {
    panicForTesting?.();
  } catch (cause) {
    throw afterCoreFailure(cause);
  }
};
const cannotPanic = panicForTesting === undefined
  ? "needs a core built with `npm run build:wasm:testing`"
  : false;

test("a panic in the core restarts it, with its fonts, and rendering goes on", { skip: cannotPanic }, async () => {
  await registerFont("Survivor", FONT);
  const pdf = new PDF();
  pdf.p("Still here after the crash", { font: "Survivor" });
  const before = await pdf.render();

  const generation = coreGeneration();
  assert.throws(() => panic(), restarted);
  assert.equal(coreGeneration(), generation + 1);

  // The new instance starts empty: without the font put back, this would be
  // an unknown font. With it, the document comes out the same size.
  const after = await pdf.render();
  assert.ok(isPdf(after));
  assert.equal(after.length, before.length);

  // And it can happen again.
  assert.throws(() => panic(), restarted);
  assert.ok(isPdf(await pdf.render()));
});

test("a document being drawn when the core restarts fails cleanly", { skip: cannotPanic }, async () => {
  const pdf = new PDF();
  for (let index = 0; index < 40; index++) pdf.p(lorem(120));
  const prepared = await schedule(layoutDocument(pdf.model()));
  assert.ok(prepared.pages.length > 2);

  // Draw by hand, one step at a time: the first page, then a crash from
  // somewhere else, as a second document on the same thread would cause.
  const drawing = drawDocument(prepared);
  drawing.next();
  assert.throws(() => panic(), restarted);

  // The session died with the old instance. The next step must say so, and
  // must not use or free the session in the new instance, where its address
  // means something else.
  assert.throws(() => drawing.next(), restarted);
  assert.ok(isPdf(await pdf.render()));
});
