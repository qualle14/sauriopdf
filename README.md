# SaurioPDF

PDF generation for **Node.js, Bun, Deno, Cloudflare Workers and browsers**: a cooperative
layout engine in TypeScript on a Rust/WASM core ([Krilla](https://github.com/LaurenzV/krilla)).

- **Never blocks your server.** Rendering yields to the event loop every few milliseconds, and
  documents take turns, so a small PDF isn't stuck behind a huge one.
- **Parallel when you ask.** An optional worker pool for Node.js, Bun and Deno.
- **Real layout.** Tables, sections and columns split across pages by themselves.
- **One color in, a whole theme out.** No hardcoded colors, and typos in color names are errors.
- **No setup.** Fonts are embedded and subsetted, and there's nothing to initialize.

```bash
npm install sauriopdf           # Node.js, Bun, Workers, bundlers
deno add jsr:@sauriopdf/core    # Deno
```

From JSR, the WASM core is fetched by URL, so Deno needs `--allow-net=jsr.io`. Import from
`@sauriopdf/core` and `@sauriopdf/core/pool` there.

Runs on Node.js 22 or later, Bun, Deno, Cloudflare Workers, and browsers from Chrome and Edge 92,
Firefox 90 and Safari 16.4 (the core needs WebAssembly SIMD). The pool also needs module workers,
which Firefox has from version 114. In a browser app, bundle it with Vite or webpack: both pick up
the WASM core and the pool's worker.

**Coming from 0.4?** The API changed completely. The
[migration guide](https://github.com/qualle14/sauriopdf/blob/main/MIGRATING.md) maps every 0.4
call to its replacement, and the [changelog](https://github.com/qualle14/sauriopdf/blob/main/CHANGELOG.md)
lists what's new. Language models: see [`llms.txt`](https://github.com/qualle14/sauriopdf/blob/main/llms.txt),
also included in the package.

## Quick start

```ts
import { bold, defineTheme, PDF } from "sauriopdf";

const pdf = new PDF({ title: "Invoice #1042", theme: defineTheme({ accent: "#0f766e" }) });

pdf.footer((band, { page, pages }) => {
  band.p(`Page ${page} of ${pages}`, { align: "center", color: "muted", size: 9 });
});

pdf.h1("Invoice #1042");
pdf.p(["Due ", bold("March 31"), "."]);
pdf.table({
  columns: [
    { header: "Item", key: "item", width: "1fr" },
    { header: "Total", key: "total", align: "right", format: (v) => `$${v}` },
  ],
  rows: [{ item: "Widget Pro", total: 59.97 }],
  striped: true,
});

await pdf.save("invoice.pdf");
```

`pdf.render()` returns the bytes. `pdf.response()` returns a `Response` for any `fetch` handler.
Each can run many times, and neither changes the document.

## Content

Every method returns `this`, and the same API fills a document, a section, a column and a header.

| Method | What it does |
|---|---|
| `h1`–`h4`, `heading(level, …)` | Headings, never stranded at the bottom of a page |
| `p(content, options?)` | Paragraph with `align`, `color`, `size`, `font`… |
| `list(items, { marker })` | `"bullet"`, `"number"` or your own marker |
| `table({ columns, rows })` | Rows are objects or arrays; headers repeat, and rows stay whole across pages |
| `code(text)` | Monospaced block; long lines wrap |
| `callout(content, { tone, title })` | `info`, `success`, `warning`, `danger` |
| `section(fill, options?)` | A box around other blocks, with `fill`, `border`, `padding`, `radius` |
| `columns(2 \| ["2fr", "1fr"], fill, options?)` | Side-by-side blocks, with `gap` and `divider` |
| `image(source, options?)` | Bytes, a path or a URL; PNG, JPEG, GIF, WebP |
| `canvas(height, draw)` | Free drawing at explicit coordinates |
| `hr()`, `spacer(height?)` | Rules and space |
| `pageBreak()` | Start a new page, on the document only |

Blocks that hold other blocks take a callback first and their options last:

```ts
pdf.section((box) => box.h3("Note").p("Inside a box."), { fill: "surface", border: true });

pdf.columns(["2fr", "1fr"], ([main, side]) => {
  main.p("Each column is a flow, like the document.");
  side.list(["One", "Two"]);
}, { divider: true });
```

The callback of `columns()` gets exactly as many flows as you asked for, typed as a tuple, so
`([main, side])` needs no `?.` even under `noUncheckedIndexedAccess`.

Text accepts a string or a mix of styles:

```ts
import { bold, italic, link } from "sauriopdf";

pdf.p(["Read ", link("the docs", "https://example.com"), " ", bold("first"), "."]);
pdf.p([{ text: "Custom", color: "accent", size: 14 }, " span"]);
```

Lines break at spaces, and never at a non-breaking space (`"100 km"`).

Widths are points, percentages or shares: `120`, `"30%"`, `"2fr"`. Tables also take `"auto"`.
For other units, use `mm()`, `cm()` and `inch()`.

In a table whose columns are all objects, `format` receives the type of the field its `key`
names:

```ts
pdf.table({
  columns: [
    { header: "Item", key: "name" },
    { header: "Price", key: "price", format: (price) => price.toFixed(2) },   // a number
    { header: "Total", format: (_, row) => (row.price * row.quantity).toFixed(2) },
  ],
  rows: [{ name: "Widget", price: 20, quantity: 3 }],
});
```

A list that mixes in name shorthands (`["Item", { … }]`) gets the value as `unknown`.

## Themes

Layout code contains no colors or sizes: every block asks the theme for a named token, and the
theme derives them all from a few seeds, in OKLCH so they stay balanced.

```ts
const theme = defineTheme({
  accent: "#0f766e",                // status colors are derived from it
  ink: "#111827",                   // neutrals are blended from ink and paper
  paper: "#ffffff",
  colors: { brand: "#7c3aed" },     // your own tokens, autocompleted everywhere
  size: 10.5,                       // heading sizes scale from this
  space: 10,                        // every gap and padding scales from this
});
```

Colors are given as tokens (`"accent"`, `"muted"`, `"brand"`), tokens at an opacity
(`"accent/40"`), or literals (`"#ff0000"`, `[255, 0, 0]`). An unknown name fails with the list
of valid ones. `themes.dark` is included, and a non-white `paper` paints the page.

Tokens: `ink`, `paper`, `accent`, `onAccent`, `text`, `heading`, `muted`, `border`, `surface`,
plus `info`, `success`, `warning`, `danger`, each with a `…Surface` tint.

## Headers, footers and backgrounds

```ts
pdf.header((band) => band.p("ACME", { bold: true, color: "muted" }));
pdf.footer((band, { page, pages }) => band.hr().p(`${page}/${pages}`, { align: "right" }));
pdf.background((canvas, { width, height }) => {
  canvas.text("DRAFT", width / 2 - 60, height / 2, { size: 48, color: "muted/20", bold: true });
});
```

Bands sit inside the page margins and reserve the height of their first page, unless you pass
`{ height }`.

## Fonts

```ts
import { registerFont } from "sauriopdf";

await registerFont("Inter", { regular: "./Inter.ttf", bold: "./Inter-Bold.ttf" });
pdf.p("Hello", { font: "Inter" });
```

Liberation Sans and Liberation Mono are built in. Fonts are available by name process-wide,
including in workers, and only the glyphs used end up in the PDF.

## Concurrency

`render()` is cooperative out of the box: it gives way to the event loop every few milliseconds,
and concurrent documents take turns. This buys fairness, not extra CPU. Large canvases and pages
with thousands of elements are laid out and written in slices too. Pass an `AbortSignal` to
cancel:

```ts
await pdf.render({ signal: AbortSignal.timeout(5_000) });
```

For real parallelism, use the worker pool on Node.js, Bun or Deno:

```ts
import { createPool } from "sauriopdf/pool";

await using pool = await createPool({ size: 4 });
const files = await Promise.all(documents.map((pdf) => pool.render(pdf)));
```

`await using` needs Node.js 24 or a compiler that lowers it. On Node.js 22, call
`await pool.close()` in a `finally` block instead.

Layout stays on the calling thread, because it runs your callbacks, and drawing runs in the
workers. `createPool()` throws where threads don't exist, such as Cloudflare Workers.

## Cloudflare Workers

Import it as usual: the `workerd` export condition loads the WASM core for you.

```ts
import { PDF } from "sauriopdf";

export default {
  fetch() {
    return new PDF().h1("Hello from the edge").response({ filename: "hello.pdf" });
  },
};
```

A render still takes turns there: Workers stop the clock while code runs, so turns are counted
in steps instead of milliseconds, and other requests in the same isolate get the thread too.

The bundle is 5,835 KiB (2,603 KiB gzipped), as `wrangler deploy --dry-run` reports it. The free
plan's 10 ms CPU limit may be too low for anything but small documents.

## Other options

```ts
new PDF({
  size: "Letter",                     // or [width, height] in points
  orientation: "landscape",
  margin: [40, 60],                   // one value, [v, h], [t, r, b, l], or by name
  title: "…", author: "…", subject: "…", keywords: ["…"], language: "es-MX",
  pdfa: "2b",                         // "1b", "2b", "2u", "3b" or "3u"
  compress: true,
  maxImagePixels: 100_000_000,        // refuse images claiming more (the default)
});
```

Errors are `SaurioError`s with a `code`: `font`, `image`, `layout`, `theme`, `render`, `runtime`
or `aborted`. Numbers are checked where they enter: a `NaN` size or margin is a `layout` error
that names the option, not a broken document. If the core itself stops (a panic, or running
out of memory), it's restarted with its fonts: the document that hit it fails with a `render`
error, and the next render works.

Image and font sources given as strings are read as paths or fetched as URLs, so don't pass
strings that come from your users without checking them first.

## Limitations

- Line breaking assumes left-to-right text.
- PDF/A "a" levels and PDF/UA aren't supported, because they need tagged PDF.
- Table cells don't span rows or columns.
- `pool.render()` only moves drawing off the thread, so layout limits how far it scales.
- Drawing a page is one call into the core, which can't pause: a page with tens of thousands of
  shapes holds the thread for tens of milliseconds (about 55 ms for 20,000 rectangles, measured
  on Node.js). Render such documents in the pool.

## Architecture

```
PDF / Flow     record blocks (nothing is measured yet)
layout/        blocks → boxes that know their height, draw themselves and can split
pipeline/      paginate, add bands, serialize one JSON message per page
scheduler      advance generators in turns, yielding to the event loop
core/ (Rust)   PdfSession: addImage, addPage, finish, through Krilla
```

A page is a `Stack` split at the page height. Sections, columns, lists and tables split the same
way, however they nest. See the module comment at the top of each file for the details.

## Development

```bash
npm test               # Node.js
npm run test:bun
npm run test:deno
npm run typecheck      # also checks src/ against ES2023, what Safari 16.4 has
npm run lint           # needs Deno
npm run build:wasm     # needs Rust, wasm-bindgen-cli 0.2.130 (the version Cargo.toml pins)
                       # and the wasm32-unknown-unknown target
npm run build:wasm:testing  # same, plus the export two recovery tests need; never publish it
npm run check:package  # publint, arethetypeswrong and a JSR dry run
```

## License

Apache-2.0. Liberation fonts are under the SIL Open Font License.
