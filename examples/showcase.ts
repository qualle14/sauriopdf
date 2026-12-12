/**
 * A tour of the layout blocks: text, lists, code, callouts, sections, columns,
 * a canvas, and a table that runs over several pages.
 *
 * Run `node examples/showcase.ts` to write showcase.pdf, or pass another path
 * as the first argument.
 */

import { bold, defineTheme, italic, link, PDF } from "../src/index.ts";

const paragraph =
  "Layout runs in TypeScript and drawing runs in Rust. The two meet at a small protocol of " +
  "positioned elements, so each side can change without the other noticing. Because blocks " +
  "are recorded first and measured later, the engine can pause between them.";

const theme = defineTheme({ accent: "#7c3aed" });
const pdf = new PDF({ title: "SaurioPDF showcase", margin: 48, theme });

pdf.footer((band, { page, pages }) => {
  band.p(`${page} / ${pages}`, { size: 9, color: "muted", align: "right" });
});

pdf.h1("A tour of the blocks");
pdf.p(["Text can mix ", bold("bold"), ", ", italic("italic"), " and ", link("links", "https://example.com"), "."]);
pdf.p(paragraph, { align: "justify" });

pdf.h2("Lists and code");
pdf.columns(["1fr", "1fr"], ([left, right]) => {
  left.list(["Measured once", "Drawn from the same boxes", "Split anywhere it's safe"]);
  right.list(["Fair", "Pausable", "Parallel when you ask"], { marker: "number" });
}, { divider: true });
pdf.code('const pdf = new PDF({ theme });\npdf.h1("Hello");\nawait pdf.save("hello.pdf");');

pdf.h2("Callouts");
pdf.callout("Status colors come from the accent.", { tone: "info", title: "Info" });
pdf.callout("Nothing here was picked by hand.", { tone: "success", title: "Success" });
pdf.callout("Change one seed and they all follow.", { tone: "warning", title: "Warning" });
pdf.callout("Typos in a color name are errors.", { tone: "danger", title: "Danger" });

pdf.section((box) => {
  box.h3("A section").p("Boxes hold any block, and split across pages along with their content.");
}, { fill: "surface", border: true });

pdf.h2("Canvas");
pdf.canvas(70, (canvas) => {
  canvas
    .rect(0, 0, 120, 60, { fill: "accent", radius: 8 })
    .text("Tokens work here too", 10, 22, { color: "onAccent", bold: true, size: 9 })
    .circle(170, 30, 28, { fill: "accent/30", stroke: "accent", strokeWidth: 1.5 })
    .path([[220, 60], [260, 0], [300, 60]], { fill: "warning", closed: true })
    .line(320, 30, 480, 30, { stroke: "danger", strokeWidth: 2, dash: [6, 4], cap: "round" });
});

pdf.h2("A long table");
pdf.table({
  columns: [
    { header: "#", width: 30, align: "right" },
    { header: "Description", width: "1fr" },
    { header: "Status", width: 70, align: "center" },
  ],
  rows: Array.from({ length: 60 }, (_, index) => [
    index + 1,
    index % 7 === 3 ? paragraph : `Row number ${index + 1}`,
    index % 5 === 0 ? "Review" : "Done",
  ]),
  striped: true,
});

await pdf.save(process.argv[2] ?? "showcase.pdf");
