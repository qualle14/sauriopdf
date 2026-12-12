# Changelog

All notable changes to SaurioPDF. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Before 1.0, a minor version (0.x.0)
may break the API, and a patch version (0.x.y) doesn't.

## [0.5.0] - 2026-12-12

A rebuild. The Rust/Krilla core stays in WebAssembly, and a new TypeScript layout engine sits on
top of it. The API changed completely: see [MIGRATING.md](MIGRATING.md) for every 0.4 call and
its replacement.

### Added

- Cooperative rendering. `render()` yields to the event loop every few milliseconds, and
  concurrent documents take turns, so one large PDF doesn't stall a server. On Node.js, the worst
  stall while rendering a ~270-page document fell from about 360 ms to about 8 ms.
- Cancellation: `render({ signal })`, `save(path, { signal })` and `response({ signal })` reject
  with an `aborted` error.
- Cloudflare Workers support through the `workerd` export condition.
- `response()`, which returns a `Response` for `fetch` handlers.
- Themes: `defineTheme()` derives every color and size from a few seeds, in OKLCH, with named
  tokens (`"accent"`, `"muted"`, `"accent/40"`), your own type-checked tokens, and `themes.dark`.
- Mixed inline styles: `bold()`, `italic()`, `link()` and spans with `underline`, `strike`,
  `color`, `font` and `size`.
- Tables with object rows and a typed `format` per column, widths in points, percentages, `fr`
  shares or `auto`, `repeatHeader`, and a `borders` style.
- Sections, columns, lists and tables split across pages however they nest, and headings are
  never left alone at the bottom of a page.
- `canvas()` blocks and page `background()`s for drawing at explicit coordinates.
- Images and fonts from bytes, a path or a URL. `maxImagePixels` refuses oversized images.
- `language` and `creator` document options, and `mm()`, `cm()`, `inch()`.
- `SaurioError` with a `code` for every intentional error. Numbers are checked where they enter,
  so a `NaN` size is a `layout` error instead of a broken document.
- If the core crashes, it restarts with its fonts: that render fails, and the next one works.
- A worker pool, `createPool()`, for Node.js, Bun, Deno and browsers. Fonts registered on the
  main thread reach the workers.
- Text is measured with the same shaping used to draw it, kerning and ligatures included, so
  right, center and justified text lines up exactly.
- `llms.txt`, a reference for language models writing code against 0.5, in the package.

### Changed

- **Breaking:** every public API. The main ones: no `init()`, `generate()` is `render()`,
  options go to the constructor, layout methods record content and lay it out at render time,
  `section()` and `columns()` take their content callback first, drawing happens on a canvas
  instead of with element builders, and fonts are registered with `registerFont()`.
- **Breaking:** Node.js 22 or later is required (was 18). Browsers need WebAssembly SIMD.
- **Breaking:** colors are theme tokens or literals (`"#rrggbb"`, `[r, g, b]`); CSS color names
  are no longer accepted.
- **Breaking:** alignment and orientation values are lowercase (`"right"`, `"landscape"`).
- The default margin is 56 points (was 72), and tables default to `borders: "rows"`.
- Heading sizes come from the theme's size and scale instead of fixed values.
- From JSR, Deno needs `--allow-net=jsr.io`, because the core is fetched by URL.
- Rust core: edition 2024, wasm-bindgen 0.2.130, `zlib-rs` with WebAssembly SIMD for faster
  compression.

### Removed

- `init()`, `generate()`, `quickPDF()`, `toDocumentJSON()`, `generatePdf()`, `measureChars()`,
  `testWasm()`, `version()` (use `VERSION`) and `PAGE_SIZES`.
- The element builders (`text()`, `rect()`, `circle()`, `line()`, `path()`, `image()`, `link()`
  as page elements) and `pdf.add()`. Use `canvas()` or `background()`.
- `loadFont()`, `loadFonts()`, `loadLiberationSans()`, `loadLiberationMono()`,
  `loadBuiltinFonts()` and the `Font` constants. The Liberation fonts are built in.
- The fluent setters (`title()`, `margins()`, `gap()`, `landscape()`, `conformsTo()`…) and the
  `cursor`, `contentWidth`, `pageWidth` and `pageHeight` getters.
- `initPool()`, `generateWithPool()`, `terminatePool()` and `isPoolActive()`. Use `createPool()`.
- PDF/A levels `1a`, `2a` and `3a`. They need tagged PDF and never produced valid files.

### Fixed

- Table rows taller than the space left were drawn off the page, and a row taller than a whole
  page vanished.
- Automatic column widths changed from page to page.
- `section()` and `columns()` lost the theme and the gap.
- Rendering the same document twice duplicated its headers.
- A custom page size ignored `orientation`.
- `Justify` alignment, `compress` and `keywords` had no effect.

## [0.4.0] - 2026-10-10

### Added

- GIF images, and WebP through Krilla (the `image` crate is gone).
- JPEG EXIF orientation is applied.
- An image without a width or height follows its aspect ratio.

### Changed

- Faster rendering: `opt-level = 3`, `measureChars()` no longer copies the embedded fonts on each
  call, and text is shaped with a cached rustybuzz face (byte-identical output). A 52-page report
  went from 330 ms to 99 ms.
- Repeated images are sent to the core and decoded once, with native base64.
- **Breaking:** `measureChars()` returns one width per UTF-16 unit, so its length changes for
  astral characters.
- **Breaking:** `image()` without a size uses the image's pixel size instead of 100 × 100.
- **Breaking:** `toDocumentJSON()` emits an `images` table, and image elements carry an index.
- Comments and examples are in English (`ejemplo-*` became `example-*`).

### Fixed

- Emoji and other astral characters broke text wrapping.
- Clearer errors for corrupt images.

## [0.3.0] - 2026-09-05

### Added

- An opt-in worker pool (`sauriopdf/pool`): `initPool()`, `generateWithPool()`,
  `terminatePool()`, `isPoolActive()`.
- A `theme` document option for default heading and text colors.
- A `font` option for `table()`.

### Changed

- Text wraps with real glyph metrics from the font instead of an average character width.
- Krilla 0.6 to 0.8.2.
- One build with the fonts always embedded: the slim build and `mod.slim.ts` are gone.
- npm publishing uses OIDC trusted publishing.

## [0.2.1] - 2026-04-07

### Fixed

- A stale comment in `mod.slim.ts`.

## [0.2.0] - 2026-04-07

### Added

- A slim build without embedded fonts.
- `Font` constants, `callout()`, `columnAligns` for tables, `gap`, and the `cursor`,
  `contentWidth`, `pageWidth` and `pageHeight` getters.
- Publishing to JSR and npm from CI.

## 0.1.0 - 2026-03-02

First release, on JSR.

[0.5.0]: https://github.com/qualle14/sauriopdf/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/qualle14/sauriopdf/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/qualle14/sauriopdf/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/qualle14/sauriopdf/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/qualle14/sauriopdf/releases/tag/v0.2.0
