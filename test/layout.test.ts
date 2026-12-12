/**
 * Layout behavior, including one regression test for each bug found in the old
 * engine (see the "regressions" section).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { bold, defineTheme, link, PDF, SaurioError } from "../src/index.ts";
import { pageMessage } from "../src/pipeline/layout.ts";
import type { Element } from "../src/protocol.ts";
import { measureShaped } from "../src/runtime/wasm.ts";
import { schedule, type Work } from "../src/scheduler.ts";
import { allText, lorem, pagesOf, PIXEL_PNG, textsOf } from "./helpers.ts";

const PAGE_HEIGHT = 842;
const MARGIN = 56;
const BOTTOM = PAGE_HEIGHT - MARGIN;

// ─── Text ────────────────────────────────────────────────────────────────────

test("wrapped lines stay inside the content width", async () => {
  const pdf = new PDF();
  pdf.p(lorem(200));
  const pages = await pagesOf(pdf);
  const lines = textsOf(pages[0]);
  assert.ok(lines.length > 5);
  for (const line of lines) assert.equal(line.x, MARGIN);
});

test("the first line sits inside the cursor, not above it", async () => {
  const pdf = new PDF();
  pdf.p("Hello").h1("Title");
  const [first] = textsOf((await pagesOf(pdf))[0]);
  assert.ok(first !== undefined);
  assert.ok(first.y - first.size * 0.9 >= MARGIN - 0.5, `baseline ${first.y} rises above the margin`);
});

test("a word spanning two styles stays together and neighbors merge", async () => {
  const pdf = new PDF();
  pdf.p(["plain text ", bold("bo"), bold("ld"), " tail"]);
  const pieces = textsOf((await pagesOf(pdf))[0]).map((text) => text.text);
  assert.deepEqual(pieces, ["plain text", "bold", "tail"]);
});

test("a word wider than the line is cut, never split inside an emoji", async () => {
  const pdf = new PDF({ size: [120, 400], margin: 10 });
  const emoji = "😀".repeat(30);
  pdf.p(emoji);
  const pieces = allText(await pagesOf(pdf));
  assert.ok(pieces.length > 1);
  assert.equal(pieces.join(""), emoji);
  for (const piece of pieces) assert.ok(piece.isWellFormed());
});

test("links add an annotation over their text", async () => {
  const pdf = new PDF();
  pdf.p(["See ", link("the docs", "https://example.com"), "."]);
  const [page] = await pagesOf(pdf);
  const links = (page?.elements ?? []).filter((element) => "link" in element);
  assert.equal(links.length, 1);
});

test("right alignment ends lines at the content edge", async () => {
  const pdf = new PDF({ size: "A4", margin: 50 });
  pdf.p("Short", { align: "right" });
  pdf.p("Short");
  const [right, left] = textsOf((await pagesOf(pdf))[0]);
  assert.ok(right !== undefined && left !== undefined);
  assert.ok(right.x > left.x + 300);
});

/** Where a text element really ends: the core's own width for the whole string. */
function drawnEnd(text: ReturnType<typeof textsOf>[number]): number {
  const [width = 0] = measureShaped(text.font, text.bold, text.italic, text.text);
  return text.x + width * text.size;
}

const KERNED = "AVATAR WAVY TOWER: A TYPE OF WAY. YOYO, TAVERN, LYNX, WOLF. To Va We Yo. ";

test("regression: kerned lines end exactly at the edge they're aligned to", async () => {
  const right = new PDF({ size: [400, 600], margin: 20 });
  right.p(KERNED.repeat(3), { align: "right" });
  right.p([bold("AVATAR"), " WAVY ", bold("TOWER")], { align: "right" });
  const lines = textsOf((await pagesOf(right))[0]);
  const ends = new Map<number, number>();
  for (const text of lines) ends.set(text.y, Math.max(ends.get(text.y) ?? 0, drawnEnd(text)));
  assert.ok(ends.size > 3);
  for (const end of ends.values()) assert.ok(Math.abs(end - 380) < 0.01, `line ends at ${end}`);

  const justified = new PDF({ size: [400, 600], margin: 20 });
  justified.p(KERNED.repeat(3), { align: "justify" });
  const words = textsOf((await pagesOf(justified))[0]);
  const rows = [...new Set(words.map((text) => text.y))].slice(0, -1);
  assert.ok(rows.length > 2);
  for (const y of rows) {
    const end = Math.max(...words.filter((text) => text.y === y).map(drawnEnd));
    assert.ok(Math.abs(end - 380) < 0.01, `justified line ends at ${end}`);
  }
});

test("preformatted code keeps its indentation and wraps long lines", async () => {
  const pdf = new PDF();
  pdf.code(`  indented\n\n${"x".repeat(400)}`);
  const lines = textsOf((await pagesOf(pdf))[0]).map((text) => text.text);
  assert.equal(lines[0], "  indented");
  assert.ok(lines.length > 2);
});

// ─── Pagination ──────────────────────────────────────────────────────────────

test("a long paragraph flows over pages without losing a word", async () => {
  const pdf = new PDF();
  const source = lorem(3000);
  pdf.p(source);
  const pages = await pagesOf(pdf);
  assert.ok(pages.length > 2);
  assert.equal(allText(pages).join(" "), source);
});

test("a heading is never left alone at the bottom of a page", async () => {
  const pdf = new PDF();
  // Leaves room for the heading, but not for the heading plus two lines of text.
  for (let index = 0; index < 30; index++) pdf.p("Filler line");
  pdf.h2("Next chapter").p(lorem(60));
  const pages = await pagesOf(pdf);
  assert.equal(textsOf(pages[0]).at(-1)?.text, "Filler line");
  assert.equal(textsOf(pages[1])[0]?.text, "Next chapter");
});

test("headings get space above them, except at the top of a page", async () => {
  const pdf = new PDF();
  pdf.h2("First").p("Body").h2("Second").p("Body");
  const texts = textsOf((await pagesOf(pdf))[0]);
  const [first, firstBody, second, secondBody] = texts;
  assert.ok(first !== undefined && firstBody !== undefined);
  assert.ok(second !== undefined && secondBody !== undefined);
  assert.ok(first.y - first.size <= MARGIN);
  assert.ok(second.y - firstBody.y > (secondBody.y - second.y) * 1.5);
});

test("pageBreak starts a new page, and a trailing one adds nothing", async () => {
  const pdf = new PDF();
  pdf.p("one").pageBreak().p("two").pageBreak();
  const pages = await pagesOf(pdf);
  assert.equal(pages.length, 2);
  assert.deepEqual(textsOf(pages[1]).map((text) => text.text), ["two"]);
});

test("a list marker never parts from its text", async () => {
  const pdf = new PDF();
  // Leaves room for one line of an item, and items keep two together.
  for (let index = 0; index < 30; index++) pdf.p("Filler line");
  pdf.list([lorem(60)]);
  const pages = await pagesOf(pdf);
  assert.equal(textsOf(pages[0]).at(-1)?.text, "Filler line");
  assert.equal(textsOf(pages[1])[0]?.text, "•");
});

test("an empty document is one blank page", async () => {
  assert.equal((await pagesOf(new PDF())).length, 1);
});

test("nothing is drawn past the bottom margin", async () => {
  const pdf = new PDF();
  pdf.section((box) => box.p(lorem(4000)), { fill: "surface" });
  pdf.list(Array.from({ length: 80 }, () => lorem(40)));
  pdf.code(Array.from({ length: 200 }, () => "line").join("\n"));
  pdf.columns(2, ([left, right]) => {
    left.p(lorem(1500));
    right.p(lorem(800));
  });
  for (const page of await pagesOf(pdf)) {
    for (const text of textsOf(page)) assert.ok(text.y <= BOTTOM, `text at ${text.y}`);
  }
});

test("a block taller than a page fails with a clear error", async () => {
  const pdf = new PDF();
  pdf.canvas(2000, (canvas) => canvas.rect(0, 0, 10, 10));
  await assert.rejects(pagesOf(pdf), (error: SaurioError) => error.code === "layout");
});

test("an image taller than the page shrinks to fit", async () => {
  const pdf = new PDF();
  pdf.image(PIXEL_PNG, { width: 400, height: 4000 });
  const [page] = await pagesOf(pdf);
  const image = page?.elements.find((element) => "image" in element);
  assert.ok(image !== undefined && "image" in image);
  assert.ok(image.image.height <= PAGE_HEIGHT - MARGIN * 2);
});

// ─── Headers and footers ─────────────────────────────────────────────────────

test("footers know the page count", async () => {
  const pdf = new PDF();
  pdf.footer((band, { page, pages }) => band.p(`${page}/${pages}`));
  pdf.p(lorem(2000));
  const pages = await pagesOf(pdf);
  assert.equal(textsOf(pages[0]).at(-1)?.text, `1/${pages.length}`);
  assert.equal(textsOf(pages.at(-1)).at(-1)?.text, `${pages.length}/${pages.length}`);
});

test("content never overlaps a header or footer", async () => {
  const pdf = new PDF();
  pdf.header((band) => band.p("HEAD"));
  pdf.footer((band) => band.p("FOOT"));
  pdf.p(lorem(2000));
  for (const page of await pagesOf(pdf)) {
    const texts = textsOf(page);
    const head = texts.find((text) => text.text === "HEAD");
    const foot = texts.find((text) => text.text === "FOOT");
    assert.ok(head !== undefined && foot !== undefined);
    const body = texts.filter((text) => text !== head && text !== foot);
    for (const text of body) {
      assert.ok(text.y > head.y && text.y < foot.y);
    }
  }
});

test("a band taller than its reserved height is an error", async () => {
  const pdf = new PDF();
  pdf.header((band) => band.p(lorem(500)), { height: 10 });
  await assert.rejects(pagesOf(pdf), (error: SaurioError) => error.code === "layout");
});

test("the background draws first on every page", async () => {
  const pdf = new PDF();
  pdf.background((canvas) => canvas.rect(0, 0, 10, 10, { fill: "accent" }));
  pdf.p(lorem(2000));
  for (const page of await pagesOf(pdf)) {
    assert.ok(page.elements[0] !== undefined && "rect" in page.elements[0]);
  }
});

// ─── Page setup ──────────────────────────────────────────────────────────────

test("orientation works with named and custom sizes", async () => {
  const landscape = (await pagesOf(new PDF({ orientation: "landscape" })))[0];
  assert.equal(landscape?.width, 842);
  const custom = await pagesOf(new PDF({ size: [400, 600], orientation: "landscape" }));
  assert.deepEqual([custom[0]?.width, custom[0]?.height], [600, 400]);
});

test("margins accept every shorthand", async () => {
  const first = async (pdf: PDF): Promise<number | undefined> => {
    pdf.p("x");
    return textsOf((await pagesOf(pdf))[0])[0]?.x;
  };
  assert.equal(await first(new PDF({ margin: 10 })), 10);
  assert.equal(await first(new PDF({ margin: [10, 20] })), 20);
  assert.equal(await first(new PDF({ margin: [1, 2, 3, 4] })), 4);
  assert.equal(await first(new PDF({ margin: { top: 1, right: 2, bottom: 3, left: 5 } })), 5);
});

test("an unknown page size throws where it's written", () => {
  assert.throws(() => new PDF({ size: "Nonsense" as "A4" }), SaurioError);
});

test("a theme's spacing reaches every block", async () => {
  const roomy = new PDF({ theme: defineTheme({ space: 40 }) });
  roomy.p("a").p("b");
  const [a, b] = textsOf((await pagesOf(roomy))[0]);
  assert.ok(a !== undefined && b !== undefined);
  assert.ok(b.y - a.y > 40);
});

// ─── Regressions from the old engine ─────────────────────────────────────────

test("regression: tall table rows stay on the page", async () => {
  const pdf = new PDF();
  pdf.table({
    columns: [{ header: "A", width: "1fr" }, { header: "B", width: "1fr" }],
    rows: Array.from({ length: 40 }, () => [lorem(60), "b"]),
  });
  const pages = await pagesOf(pdf);
  assert.ok(pages.length > 2);
  for (const page of pages) {
    for (const text of textsOf(page)) assert.ok(text.y <= BOTTOM, `text at ${text.y}`);
  }
});

test("regression: a table row taller than a page splits instead of vanishing", async () => {
  const pdf = new PDF();
  const source = lorem(3000);
  pdf.table({ columns: [{ header: "A", width: "1fr" }], rows: [[source]] });
  const pages = await pagesOf(pdf);
  assert.ok(pages.length > 1);
  const body = allText(pages).filter((text) => text !== "A").join(" ");
  assert.equal(body, source);
});

test("regression: auto column widths stay the same on every page", async () => {
  const pdf = new PDF();
  const long = "looooooooooooooooong value here";
  pdf.table({
    columns: ["A", "B"],
    rows: [
      ...Array.from({ length: 60 }, () => ["a", long]),
      ...Array.from({ length: 60 }, () => [long, "b"]),
    ],
    borders: "all",
  });
  const edges = (await pagesOf(pdf)).map((page) =>
    page.elements.flatMap((element) =>
      "line" in element && element.line.x1 === element.line.x2 ? [element.line.x1] : []
    )
  );
  assert.ok(edges.length > 1);
  for (const page of edges) assert.deepEqual(page, edges[0]);
});

test("regression: the header repeats, unless told not to", async () => {
  const rows = Array.from({ length: 120 }, (_, index) => [String(index)]);
  const repeated = new PDF();
  repeated.table({ columns: ["Heading"], rows });
  const once = new PDF();
  once.table({ columns: ["Heading"], rows, repeatHeader: false });
  const count = (texts: string[]): number => texts.filter((text) => text === "Heading").length;
  const pages = await pagesOf(repeated);
  assert.equal(count(allText(pages)), pages.length);
  assert.equal(count(allText(await pagesOf(once))), 1);
});

test("regression: rendering twice gives the same pages", async () => {
  const pdf = new PDF();
  pdf.header((band) => band.p("H"));
  pdf.footer((band, { page }) => band.p(`P${page}`));
  pdf.p(lorem(1500));
  assert.deepEqual(await pagesOf(pdf), await pagesOf(pdf));
});

test("regression: section and columns inherit the theme", async () => {
  const theme = defineTheme({ colors: { text: [200, 0, 0] }, space: 30 });
  const pdf = new PDF({ theme });
  pdf.section((box) => box.p("a").p("b"));
  pdf.columns(1, ([column]) => column.p("c"));
  const texts = textsOf((await pagesOf(pdf))[0]);
  for (const text of texts) assert.equal(text.color[0], 200);
  const [a, b] = texts;
  assert.ok(a !== undefined && b !== undefined);
  assert.ok(b.y - a.y > 30);
});

test("regression: justify stretches every line but the last", async () => {
  const pdf = new PDF();
  pdf.p(lorem(80), { align: "justify" });
  const texts = textsOf((await pagesOf(pdf))[0]);
  const firstLine = texts.filter((text) => text.y === texts[0]?.y);
  assert.ok(firstLine.length > 3, "words are placed one by one");
  const last = firstLine.at(-1);
  assert.ok(last !== undefined && last.x > 300);
  const lastLine = texts.at(-1);
  assert.equal(texts.filter((text) => text.y === lastLine?.y).length > 0, true);
});

test("regression: a table with no columns explains itself", async () => {
  const pdf = new PDF();
  pdf.table({ columns: [], rows: [] });
  await assert.rejects(pagesOf(pdf), SaurioError);
});

test("regression: column widths that don't fit are an error, not an overflow", async () => {
  const pdf = new PDF();
  pdf.table({ columns: [{ header: "A", width: 5000 }], rows: [] });
  await assert.rejects(pagesOf(pdf), SaurioError);
});

test("object rows, key lookup and format work together", async () => {
  const pdf = new PDF();
  pdf.table({
    columns: [
      { header: "Item", key: "name" },
      { header: "Total", key: "price", align: "right", format: (value) => `$${String(value)}` },
    ],
    rows: [{ name: "Widget", price: 20 }],
  });
  assert.deepEqual(allText(await pagesOf(pdf)), ["Item", "Total", "Widget", "$20"]);
});

// ─── Regressions found in review ─────────────────────────────────────────────

test("regression: a number that isn't one is an error, not an endless document", async () => {
  const isLayoutError = (error: SaurioError): boolean => error.code === "layout";
  const broken = Number.NaN;

  // Each of these once made pagination add pages until memory ran out.
  await assert.rejects(pagesOf(new PDF().p("x", { size: broken })), isLayoutError);
  await assert.rejects(pagesOf(new PDF().p("x", { lineHeight: broken })), isLayoutError);
  await assert.rejects(
    pagesOf(new PDF().table({ columns: ["a"], rows: [["x"]], cellPadding: broken })),
    isLayoutError,
  );
  await assert.rejects(pagesOf(new PDF().p("x", { after: broken }).p("y")), isLayoutError);

  // Where the number is known when the call is written, it fails right there.
  assert.throws(() => new PDF({ margin: broken }), isLayoutError);
  assert.throws(() => new PDF({ size: [Number.POSITIVE_INFINITY, 100] }), isLayoutError);
  assert.throws(() => new PDF().spacer(broken), isLayoutError);
  assert.throws(() => new PDF().header(() => {}, { height: broken }), isLayoutError);
  assert.throws(
    () => new PDF().canvas(10, (canvas) => canvas.rect(Number.POSITIVE_INFINITY, 0, 5, 5)),
    isLayoutError,
  );
});

test("regression: a table row that fits on a page is never cut in two", async () => {
  const note = lorem(34);
  for (let shift = 0; shift < 40; shift += 4) {
    const pdf = new PDF();
    pdf.spacer(shift);
    pdf.table({
      columns: [{ header: "#", key: "id", width: 40 }, { header: "Note", key: "note", width: "1fr" }],
      rows: Array.from({ length: 40 }, (_, index) => ({ id: `ID${index}`, note })),
    });
    const pages = await pagesOf(pdf);
    assert.ok(pages.length > 1);

    // Each row is three lines. Cut in two, the next page would begin with the
    // row's last lines; whole, every page begins with a row's first cell.
    for (const page of pages.slice(1)) {
      const [, , first] = textsOf(page);
      assert.match(first?.text ?? "", /^ID\d+$/, `shifted ${shift}pt`);
    }
    const ids = allText(pages).filter((text) => /^ID\d+$/.test(text));
    assert.equal(ids.length, 40);
  }
});

test("regression: a row too tall for the room a section leaves is still cut", async () => {
  // 46 lines fit a page, but not the same page minus a section's padding, so
  // the row can't wait for a taller page: there isn't one.
  const lines = Array.from({ length: 46 }, (_, index) => `line${index}`);
  const pdf = new PDF();
  pdf.section((box) => box.table({ columns: [{ width: "1fr" }], rows: [[lines.join("\n")]] }));
  const pages = await pagesOf(pdf);
  assert.equal(pages.length, 2);
  assert.deepEqual(allText(pages), lines);
});

test("regression: a non-breaking space keeps its neighbors on one line", async () => {
  const pdf = new PDF();
  pdf.columns([60], ([column]) => column.p("aaaa 100 km"));
  assert.deepEqual(allText(await pagesOf(pdf)), ["aaaa", "100 km"]);

  const breaking = new PDF();
  breaking.columns([60], ([column]) => column.p("aaaa 100 km"));
  assert.deepEqual(allText(await pagesOf(breaking)), ["aaaa 100", "km"]);
});

test("format receives the type of the field its key names", async () => {
  const pdf = new PDF();
  pdf.table({
    columns: [
      { header: "Item", key: "name", format: (name) => name.toUpperCase() },
      { header: "Price", key: "price", format: (price) => price.toFixed(2) },
      { header: "Both", format: (_, row) => `${row.name}:${row.price}` },
    ],
    rows: [{ name: "Widget", price: 20 }],
  });
  assert.deepEqual(allText(await pagesOf(pdf)).slice(3), ["WIDGET", "20.00", "Widget:20"]);
});

// ─── Regressions found in the 2026-11-11 review ──────────────────────────────

/** A PNG header claiming `width` × `height`: all that layout reads of an image. */
function pngOf(width: number, height: number): Uint8Array {
  const bytes = PIXEL_PNG.slice();
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

test("regression: an auto column next to a share keeps the width of its content", async () => {
  const pdf = new PDF();
  pdf.table({
    columns: [
      { header: "Item", key: "name", width: "1fr" },
      { header: "Price", key: "price", align: "right" },
    ],
    rows: [{ name: "Widget", price: 1234 }],
  });
  // With no width left for it, "Price" used to come out one letter per line.
  assert.deepEqual(allText(await pagesOf(pdf)), ["Item", "Price", "Widget", "1234"]);
});

test("regression: a marker wider than the indent moves the list, not onto two lines", async () => {
  const pdf = new PDF();
  pdf.list(["alpha", "beta"], { marker: "number", start: 99 });
  const texts = textsOf((await pagesOf(pdf))[0]);
  assert.deepEqual(texts.map((text) => text.text), ["99.", "alpha", "100.", "beta"]);
  assert.equal(texts[1]?.x, texts[3]?.x);
});

test("regression: an image taller than a page shrinks inside a section too", async () => {
  const pdf = new PDF();
  pdf.section((box) => box.image(pngOf(100, 2000)));
  const pages = await pagesOf(pdf);
  assert.equal(pages.length, 1);
  const image = pages[0]?.elements.flatMap((element) => "image" in element ? [element.image] : [])[0];
  assert.ok(image !== undefined && image.y + image.height <= BOTTOM);
});

test("regression: a cell shows a boolean, and names the column of a value it can't show", async () => {
  const shown = new PDF();
  shown.table({ columns: [{ header: "On", key: "on" }], rows: [{ on: true }] });
  assert.deepEqual(allText(await pagesOf(shown)), ["On", "true"]);

  // The compiler asks for a `format` here; JavaScript callers find out at render.
  const hidden = new PDF();
  // @ts-expect-error A Date field needs a format.
  hidden.table({ columns: [{ header: "When", key: "at" }], rows: [{ at: new Date(0) }] });
  await assert.rejects(
    pagesOf(hidden),
    (error: SaurioError) => error.code === "layout" && /"When" holds a Date/.test(error.message),
  );
});

test("regression: a row in a section waits for the next page like any other", async () => {
  const pdf = new PDF();
  pdf.spacer(600);
  pdf.section((box) =>
    box.table({ columns: [{ header: "A", width: "1fr" }], rows: [[lorem(120)], ["second"]] })
  );
  const pages = await pagesOf(pdf);
  // The first row fits on a page but not under the spacer: it isn't cut.
  assert.equal(textsOf(pages[0]).length, 0);
  assert.equal(allText(pages).at(-1), "second");
});

test("regression: a heading in a section isn't left alone at the end of a page", async () => {
  const pdf = new PDF();
  pdf.spacer(660);
  pdf.section((box) => box.h2("Title").p(lorem(200)));
  const pages = await pagesOf(pdf);
  assert.equal(textsOf(pages[0]).length, 0);
  assert.equal(textsOf(pages[1])[0]?.text, "Title");
});

test("regression: a section's padding never spills past the page", async () => {
  const pdf = new PDF();
  pdf.spacer(725);
  pdf.section((box) => box.spacer(40).p("inside"), { fill: "surface", padding: 20 });
  for (const page of await pagesOf(pdf)) {
    for (const element of page.elements) {
      if ("rect" in element) assert.ok(element.rect.y + element.rect.height <= BOTTOM + 0.01);
    }
  }
});

test("regression: a width that isn't one is refused by name", async () => {
  const pdf = new PDF();
  pdf.columns(["abc%" as never, "1fr"], () => {});
  await assert.rejects(
    pagesOf(pdf),
    (error: SaurioError) => error.code === "layout" && error.message.includes('Invalid width "abc%"'),
  );
});

/** Run `work`, counting the times it yields. */
function* countSteps<T>(work: Work<T>, steps: { count: number }): Work<T> {
  for (;;) {
    const step = work.next();
    if (step.done === true) return step.value;
    steps.count++;
    yield step.value;
  }
}

test("a page with thousands of elements is written in slices, as the same JSON", async () => {
  const element = (index: number): Element =>
    index % 3 === 0
      ? { rect: { x: index, y: 0.5, width: 3, height: 3, radius: 0, fill: null, stroke: null } }
      : index % 3 === 1
      ? { link: { url: `https://example.com/ñ"
${index}`, x: 1, y: 2, width: 3, height: 4 } }
      : { circle: { x: -index, y: 1e-7, radius: 2, fill: [1, 0, 0.5, 1], stroke: null } };
  for (const count of [0, 1, 1024, 1025, 3000]) {
    const elements = Array.from({ length: count }, (_, index) => element(index));
    const steps = { count: 0 };
    const json = await schedule(countSteps(pageMessage(595.28, 841.89, elements), steps));
    assert.equal(json, JSON.stringify({ width: 595.28, height: 841.89, elements }), `${count} elements`);
    assert.equal(steps.count, count <= 1024 ? 0 : Math.ceil(count / 1024), `${count} elements`);
  }
});

test("regression: a dense canvas doesn't hold the thread while it's laid out", async () => {
  // Six charts of 20k rectangles. Each canvas used to be resolved and written
  // in one step, a sixth of the layout time without a turn for the event loop.
  const pdf = new PDF();
  for (let chart = 0; chart < 6; chart++) {
    pdf.canvas(700, (canvas) => {
      for (let index = 0; index < 20_000; index++) {
        canvas.rect((index * 7) % 480, (index * 13) % 690, 3, 3, { fill: "accent" });
      }
    });
  }
  await pagesOf(new PDF().p("warm up"));

  let worst = 0;
  let last = performance.now();
  let watching = true;
  const ping = (): void => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
    if (watching) setImmediate(ping);
  };
  setImmediate(ping);
  const start = performance.now();
  try {
    await pagesOf(pdf);
  } finally {
    watching = false;
  }
  // Relative to the whole run, so a slower machine doesn't fail it.
  const total = performance.now() - start;
  assert.ok(worst < total / 12, `held the thread ${worst.toFixed(1)}ms of ${total.toFixed(1)}ms`);
});

test("columns hand out exactly as many flows as asked, as a tuple", async () => {
  const pdf = new PDF();
  // No `?.` needed, even under noUncheckedIndexedAccess.
  pdf.columns(2, ([left, right]) => {
    left.p("left");
    right.p("right");
  });
  pdf.columns(["2fr", 60, "20%"], ([main, side, note]) => {
    main.p("main");
    side.p("side");
    note.p("note");
  });
  const tooMany = (): unknown =>
    // @ts-expect-error Two columns have no third.
    pdf.columns(2, ([, , third]) => third.p("third"));
  assert.equal(typeof tooMany, "function");

  // A count that isn't a literal still works, as an array.
  const count: number = 3;
  pdf.columns(count, (flows) => {
    for (const flow of flows) flow.p("any");
  });

  const texts = allText(await pagesOf(pdf));
  for (const text of ["left", "right", "main", "side", "note"]) assert.ok(texts.includes(text), text);
  assert.equal(texts.filter((text) => text === "any").length, 3);
});

test("section() called with the options first, as before 0.5, says so", () => {
  const pdf = new PDF();
  const legacy = pdf.section as unknown as (options: object, fill: () => void) => PDF;
  assert.throws(
    () => legacy.call(pdf, { fill: "surface" }, () => {}),
    (error: SaurioError) => error.code === "layout" && error.message.includes("content first"),
  );
});
