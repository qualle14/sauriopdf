//! SaurioPDF's Rust core, compiled to WebAssembly.
//!
//! TypeScript does all layout. This crate receives pages of positioned elements
//! and turns them into PDF bytes through Krilla, plus the font metrics layout
//! needs. Modules:
//! - `session`: a document being drawn page by page
//! - `fonts`: font storage and metrics
//! - `protocol`: the JSON messages coming from TypeScript
//! - `shape`, `image`, `geometry`: drawing helpers

// Tests may panic: that's how they fail.
#![cfg_attr(test, allow(clippy::indexing_slicing, clippy::unwrap_used, clippy::panic))]

use error::PdfError;
use wasm_bindgen::prelude::*;

mod error;
mod fonts;
mod geometry;
mod image;
mod protocol;
mod session;
mod shape;

// ─── Errors ──────────────────────────────────────────────────────────────────

/// What every export returns on failure: a JavaScript `Error` with the core
/// error's message and a `code` property saying what kind it is. `JsError`
/// would carry the message alone, and TypeScript would have to guess the kind.
type JsResult<T> = Result<T, JsValue>;

fn thrown(error: PdfError) -> JsValue {
    let thrown = js_sys::Error::new(&error.to_string());
    // Setting a property on a fresh `Error` can't fail.
    let _ = js_sys::Reflect::set(&thrown, &"code".into(), &error.code().into());
    thrown.into()
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────

/// Route Rust panics to `console.error`.
#[wasm_bindgen(start)]
pub fn start() {
    #[cfg(feature = "console_error_panic_hook")]
    console_error_panic_hook::set_once();
}

/// The version of this crate.
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Replace this instance with a fresh one on the next call into the module.
///
/// A panic here aborts (unwinding on WebAssembly still needs a nightly
/// compiler), and an abort stops mid-call: locks stay taken and memory stays
/// allocated, so the instance can't be trusted again. TypeScript calls this
/// after any such trap, then `version()` to make the swap happen at once (see
/// `src/runtime/wasm.ts` for why). Everything the old instance held is gone
/// with it, registered fonts included, which TypeScript registers again.
#[wasm_bindgen(js_name = resetCore)]
pub fn reset_core() {
    wasm_bindgen::handler::schedule_reinit();
}

/// Panic on purpose. The tests call this to prove the library recovers from
/// a panic. Only a build with the `testing` feature has it.
#[cfg(feature = "testing")]
#[wasm_bindgen(js_name = panicForTesting)]
#[allow(clippy::panic)]
pub fn panic_for_testing() {
    panic!("panicForTesting() was called");
}

// ─── Fonts ───────────────────────────────────────────────────────────────────

/// Register one variant of a font family in this WASM instance.
#[wasm_bindgen(js_name = registerFont)]
pub fn register_font(family: &str, bold: bool, italic: bool, bytes: Vec<u8>) -> JsResult<()> {
    fonts::register(family, bold, italic, bytes).map_err(thrown)
}

/// Advance widths in ems, one per UTF-16 code unit of `text`, each character
/// on its own. For breaking inside a word; whole words use `measureShaped`.
#[wasm_bindgen(js_name = measureText)]
pub fn measure_text(family: &str, bold: bool, italic: bool, text: &str) -> JsResult<Vec<f32>> {
    fonts::measure(family, bold, italic, text).map_err(thrown)
}

/// For each `\n`-separated line of `texts`, three numbers: its width in ems
/// (kerning and ligatures included, exactly as it will be drawn) and the ids
/// of the glyphs it begins and ends with, -1 when it has none.
#[wasm_bindgen(js_name = measureShaped)]
pub fn measure_shaped(family: &str, bold: bool, italic: bool, texts: &str) -> JsResult<Vec<f32>> {
    fonts::measure_shaped(family, bold, italic, texts).map_err(thrown)
}

/// The width in ems of the space between two words drawn in one string, for
/// each `\n`-separated line of `pairs` (two words, one space between them).
#[wasm_bindgen(js_name = measureGaps)]
pub fn measure_gaps(family: &str, bold: bool, italic: bool, pairs: &str) -> JsResult<Vec<f32>> {
    fonts::measure_gaps(family, bold, italic, pairs).map_err(thrown)
}

/// `[ascender, descender, capHeight]` in ems.
#[wasm_bindgen(js_name = verticalMetrics)]
pub fn vertical_metrics(family: &str, bold: bool, italic: bool) -> JsResult<Vec<f32>> {
    fonts::vertical_metrics(family, bold, italic).map_err(thrown)
}

// ─── Documents ───────────────────────────────────────────────────────────────

/// A document being drawn, one call per image or page, so JavaScript can
/// return to the event loop between them. A call is short for ordinary pages,
/// but a page with tens of thousands of elements or a large PNG (decoded in
/// `addImage`) can block for tens to hundreds of milliseconds; the worker pool
/// keeps those off the main thread.
#[wasm_bindgen]
pub struct PdfSession(session::Session);

#[wasm_bindgen]
impl PdfSession {
    #[wasm_bindgen(constructor)]
    pub fn new(config_json: &str) -> JsResult<Self> {
        let config: protocol::Config = protocol::read(config_json).map_err(thrown)?;
        session::Session::new(&config).map(Self).map_err(thrown)
    }

    /// Store an image; returns the index `Element::Image` refers to it by.
    #[wasm_bindgen(js_name = addImage)]
    pub fn add_image(&mut self, bytes: Vec<u8>) -> JsResult<u32> {
        self.0.add_image(bytes).map(|index| index as u32).map_err(thrown)
    }

    /// Draw one page from its JSON.
    #[wasm_bindgen(js_name = addPage)]
    pub fn add_page(&mut self, page_json: &str) -> JsResult<()> {
        let page: protocol::Page = protocol::read(page_json).map_err(thrown)?;
        self.0.add_page(&page).map_err(thrown)
    }

    /// Serialize the document and return its bytes.
    pub fn finish(&mut self) -> JsResult<Vec<u8>> {
        self.0.finish().map_err(thrown)
    }
}
