# Migrating from 0.4 to 0.5

0.5 is a rebuild. The Rust/Krilla core is the same idea, but the TypeScript API on top of it is
new, so almost every call changes. This guide maps the 0.4 API to the 0.5 one. For what 0.5 adds,
see the [README](README.md) and the [changelog](CHANGELOG.md).

## Before you start

- **Node.js 22 or later** (0.4 ran on 18). Bun, Deno and browsers are still supported, and
  Cloudflare Workers are new. Browsers need WebAssembly SIMD: Chrome and Edge 92, Firefox 90,
  Safari 16.4.
- **Deno from JSR needs `--allow-net=jsr.io`**, because the core is fetched by URL.
- **ESM only**, as before.
- **Layout runs at render time.** In 0.4 every call measured and placed content immediately. In
  0.5 the methods only record content, and nothing is measured until `render()`, `save()` or
  `response()`. That is why there is no `cursor` anymore, and why a document can be rendered
  more than once.

## A whole document, before and after

0.4:

```ts
import { init, PDF, rect, text } from "sauriopdf";

await init();

const pdf = new PDF({ title: "Invoice #1042", margin: 60 });

pdf.header(40, (ctx) => {
  ctx.add(rect(0, 0, ctx.width, ctx.height).fill("#1a1a2e"));
  ctx.add(text("ACME CORP").at(24, 14).size(15).bold().color("white"));
});
pdf.footer(24, (ctx) => {
  ctx.add(text(`Page ${ctx.pageNum} of ${ctx.totalPages}`).at(0, 8).size(9).center().maxWidth(ctx.width));
});

pdf
  .h1("Invoice #1042")
  .p("Due: March 31, 2026", { color: "slategray" })
  .table({
    headers: ["Item", "Qty", "Total"],
    rows: [["Widget Pro", "3", "$59.97"]],
    striped: true,
    columnAligns: ["Left", "Center", "Right"],
  })
  .p("Total: $59.97", { bold: true, align: "Right" });

await pdf.save("invoice.pdf");
```

0.5:

```ts
import { defineTheme, PDF } from "sauriopdf";

const pdf = new PDF({
  title: "Invoice #1042",
  margin: 60,
  theme: defineTheme({ accent: "#1a1a2e" }),
});

pdf.header((band) => {
  band.section((bar) => bar.p("ACME CORP", { size: 15, bold: true, color: "onAccent" }), {
    fill: "accent",
  });
});
pdf.footer((band, { page, pages }) => {
  band.p(`Page ${page} of ${pages}`, { size: 9, align: "center", color: "muted" });
});

pdf
  .h1("Invoice #1042")
  .p("Due: March 31, 2026", { color: "muted" })
  .table({
    columns: [
      { header: "Item", key: "item", width: "1fr" },
      { header: "Qty", key: "qty", align: "center" },
      { header: "Total", key: "total", align: "right", format: (total) => `$${total.toFixed(2)}` },
    ],
    rows: [{ item: "Widget Pro", qty: 3, total: 59.97 }],
    striped: true,
  })
  .p("Total: $59.97", { bold: true, align: "right" });

await pdf.save("invoice.pdf");
```

## Setup and output

| 0.4 | 0.5 |
|---|---|
| `await init()` | Remove it. The core loads on the first render. Platforms that can neither read files nor fetch from `import.meta.url` call `useWasm(source)` once instead. |
| `await pdf.generate()` | `await pdf.render()`, which returns a `Uint8Array` |
| `await pdf.save(path)`, which returned the bytes | `await pdf.save(path)`, which returns nothing. Call `render()` if you need the bytes. |
| — | `await pdf.response({ filename })` gives a `Response` for `fetch` handlers |
| `quickPDF(path, (pdf) => …)` | `const pdf = new PDF(); …; await pdf.save(path)` |
| `pdf.toDocumentJSON()`, `generatePdf(json)` | Removed. The JSON format between TypeScript and the core is internal now. |
| `version()` | `VERSION` |
| `measureChars()`, `testWasm()`, `PAGE_SIZES` | Removed |
| Errors were plain `Error`s | `SaurioError`, with a `code`: `font`, `image`, `layout`, `theme`, `render`, `runtime` or `aborted` |

## Document options

Options are only given to the constructor. The fluent setters are gone.

| 0.4 | 0.5 |
|---|---|
| `pageSize: "Letter"` | `size: "Letter"` |
| `customSize: [w, h]` | `size: [w, h]` |
| `orientation: "Landscape"`, `.landscape()` | `orientation: "landscape"` |
| `margin`, `.margins(n)` | `margin`: a number, `[vertical, horizontal]`, `[top, right, bottom, left]` or `{ top, right, bottom, left }`. **The default is now 56 points, not 72.** |
| `gap: 8`, `.gap(n)` | The theme's `space` scales every gap. For one block, pass `after` (the space below it, in points). |
| `pdfa: "2b"`, `.conformsTo("2b")` | `pdfa: "2b"`. The "a" levels (`1a`, `2a`, `3a`) are gone: they need tagged PDF, which was never produced. |
| `.title()`, `.author()` and the other setters | `title`, `author`, `subject`, `keywords` in the constructor. `language` and `creator` are new. |
| `theme: { heading, text }` | `theme: defineTheme({ … })`. See [Colors and themes](#colors-and-themes). |
| `pdf.cursor`, `contentWidth`, `pageWidth`, `pageHeight` | Removed, because nothing is placed until render time. Bands and backgrounds get `{ width, height }` in their context. |

## Layout methods

Every content method now works the same way on the document, a section, a column and a header or
footer, because all of them are a `Flow`. Alignment values are lowercase everywhere: `"left"`,
`"center"`, `"right"`, `"justify"`.

| 0.4 | 0.5 |
|---|---|
| `h1`–`h4(text, opts)`, with fixed sizes 28/22/17/14 | `h1`–`h4(content, options)`. Sizes come from the theme: `size × scale^(5 − level)`, about 27/21.5/17/14 with the defaults. |
| `p(text, { align: "Right" })` | `p(content, { align: "right" })`. `content` can also mix styles: `["Due ", bold("now")]`. |
| `list(items, { style: "numbered" })` | `list(items, { marker: "number" })` |
| `list(items, { bullet: "–" })` | `list(items, { marker: "–" })` |
| `code(source, opts)` | `code(text, options)`, same options |
| `callout(msg, { type: "error" })` | `callout(content, { tone: "danger" })`. Tones: `info`, `success`, `warning`, `danger`. |
| `img(data, { width, height })` | `image(source, { width, height, align })`. `source` can also be a path or a URL. |
| `hr({ color, width })`, `spacer(n)` | Same |
| `newPage()`, `pageBreak()` | `pageBreak()`, on the document only |

### Tables

| 0.4 | 0.5 |
|---|---|
| `headers: ["Item", "Qty"]` with `rows: string[][]` | `columns: ["Item", "Qty"]` with `rows: [["Widget", 3]]`. Cells can be numbers, booleans and styled text, not only strings. |
| — | Rows as objects: `columns: [{ header: "Item", key: "name" }]`, `rows: [{ name: "Widget" }]`, with a typed `format(value, row)` per column |
| `widths: [0.5, 120]` (fractions or points) | Each column's `width`: `120`, `"30%"`, `"2fr"` or `"auto"` |
| `columnAligns: ["Left", "Right"]` | Each column's `align: "right"` |
| `borders: true` (the default) / `false` | `borders: "all"`, `"rows"` (**the new default**) or `"none"` |
| `fontSize` | `size` |
| `headerBg`, `stripedBg`, `textColor` | `headerFill`, `stripeFill`, `color` |
| `headerColor`, `striped`, `font`, `cellPadding` | Same |
| `rowBg` | Removed. Use `stripeFill` with `striped`, or a section around the table. |
| — | `repeatHeader` (default `true`) |

Rows that fit on a page now move to the next page whole instead of being cut.

### Sections and columns

The callback comes first and the options last, for every block that holds other blocks.

```ts
// 0.4
pdf.section({ background: "#f5f5f5", borderColor: "#ccc", padding: 12 }, (s) => s.p("Note"));
pdf.columns(2, ([left, right]) => { left.p("A"); right.p("B"); }, { widths: [0.6, 0.4] });

// 0.5
pdf.section((box) => box.p("Note"), { fill: "surface", border: true, padding: 12 });
pdf.columns(["3fr", "2fr"], ([left, right]) => { left.p("A"); right.p("B"); });
```

Calling `section()` with the options first throws a `layout` error that says so. In section
options, `background` is now `fill` and `borderColor` is now `border` (`true` or a color). In
`columns()`, the widths replace the count instead of going in the options. `gap` and `divider`
work as before.

## Headers, footers and drawing

0.4 drew with element builders at absolute positions (`pdf.add(...)`, `ctx.add(...)`). 0.5 draws on
a canvas instead: either a block in the flow with its own height, or a page background.

| 0.4 | 0.5 |
|---|---|
| `pdf.header(height, (ctx) => ctx.add(...))` | `pdf.header((band, ctx) => band.p(...), { height })`. The band is a flow, so any block works in it. |
| `ctx.pageNum`, `ctx.totalPages` | `ctx.page`, `ctx.pages`. `ctx.width` and `ctx.height` are the page's. |
| `pdf.add(...elements)` at page coordinates | `pdf.canvas(height, (canvas) => …)` in the flow, with coordinates from the canvas's top-left corner. For something on every page, use `pdf.background((canvas, ctx) => …)`, which draws at page coordinates. |
| A filled bar drawn behind a header | `band.section((bar) => bar.p(…), { fill: "accent" })`: it takes the band's width by itself. |

Each element builder becomes a canvas method, and its chained setters become one options object:

| 0.4 | 0.5 |
|---|---|
| `text("Hi").at(x, y).size(12).bold().color(c)` | `canvas.text("Hi", x, y, { size: 12, bold: true, color: c })` |
| `.maxWidth(w).center()` | `{ width: w, align: "center" }` |
| `.underline()`, `.strikethrough()` | A span: `canvas.text({ text: "Hi", underline: true }, x, y)`, or `strike: true` |
| `.opacity(0.5)` | A color with alpha: `"accent/50"` or `[r, g, b, 0.5]` |
| `.font(Font.Mono)` | `{ font: "Liberation Mono" }` |
| `rect(x, y, w, h).fill(c).stroke(c, 2).round(4)` | `canvas.rect(x, y, w, h, { fill: c, stroke: c, strokeWidth: 2, radius: 4 })` |
| `circle(x, y, r).fill(c)` | `canvas.circle(x, y, r, { fill: c })` |
| `line(x1, y1, x2, y2).color(c).width(2).dash(4, 2)` | `canvas.line(x1, y1, x2, y2, { stroke: c, strokeWidth: 2, dash: [4, 2] })` |
| `.lineCap("Round")`, `.lineJoin("Bevel")` | `{ cap: "round", join: "bevel" }` |
| `path(points).fill(c).closed()` | `canvas.path(points, { fill: c, closed: true })` |
| `image(data).at(x, y).size(w, h)` | `canvas.image(source, x, y, { width: w, height: h })` |
| `link(url, x, y, w, h)` | `canvas.link(url, x, y, w, h)`. In text, `link("label", url)` makes a span. |
| `imageSize(data)` | Same. The type is `ImageSize` (was `ImageDimensions`). |

## Colors and themes

Colors are no longer CSS names. A color is a theme token (`"accent"`, `"muted"`, `"danger"`), a
token at an opacity (`"accent/40"`), or a literal: `"#1a1a2e"`, `[26, 26, 46]`,
`[26, 26, 46, 0.5]`. A name that isn't a token, such as `"slategray"`, is an error that lists the
valid ones.

```ts
// 0.4
new PDF({ theme: { heading: "#1a1a2e", text: "#333333" } });
pdf.p("Note", { color: "slategray" });

// 0.5
const theme = defineTheme({ ink: "#1a1a2e", accent: "#0f766e", colors: { brand: "#7c3aed" } });
const pdf = new PDF({ theme });
pdf.p("Note", { color: "muted" }).p("Ours", { color: "brand" });
```

The theme also sets the fonts, the base size and scale, the line height, the spacing and the
corner radius. See [Themes](README.md#themes).

## Fonts

| 0.4 | 0.5 |
|---|---|
| `loadBuiltinFonts()`, `loadLiberationSans(dir)`, `loadLiberationMono(dir)` | Remove them: Liberation Sans and Liberation Mono are built in. |
| `loadFont("Inter", "./Inter.ttf")` | `registerFont("Inter", { regular: "./Inter.ttf" })` |
| `loadFonts([{ name: "Inter", path }, { name: "Inter Bold", path }])` | `registerFont("Inter", { regular, bold, italic, boldItalic })` |
| `Font.Sans`, `Font.SansBold`, `Font.Mono`… | Family names with `bold`/`italic` options: `{ font: "Liberation Mono", bold: true }`. The theme's `fonts` sets the defaults. |
| The pool's own `registerFont` | The main `registerFont`: it reaches the workers too. |

A font is still selected by family name plus `bold`/`italic`, never by a name like `"Inter Bold"`.
An unknown family is now a `font` error at render time.

## Worker pool

| 0.4 | 0.5 |
|---|---|
| `await initPool(size)` | `const pool = await createPool({ size })`. The default is the number of cores minus one (was at most 4). |
| `await generateWithPool(pdf)` | `await pool.render(pdf, { signal })` |
| `terminatePool()` | `await pool.close()`, or `await using pool = …` on Node.js 24 and later |
| `isPoolActive()` | Keep the `pool` object. `pool.size` gives the number of workers. |
| `init()` before the pool | Not needed |

`createPool()` still throws where there are no threads, such as Cloudflare Workers, rather than
falling back silently.
