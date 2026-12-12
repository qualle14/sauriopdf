//! The font store: embedded Liberation families, fonts registered at runtime,
//! and the glyph metrics TypeScript needs for layout.
//!
//! Parsing a font is real work, so each variant is loaded once per WASM
//! instance and shared by every document, along with its shaped words.
//! `Font` is `Arc`-backed and font bytes are never copied. Registering a family
//! again replaces it and drops whatever was loaded from the old bytes.

use crate::error::{PdfError, Result};
use crate::shape::ShapeCache;
use krilla::Data;
use krilla::text::Font;
use rustybuzz::{Face, ttf_parser};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

// ─── Embedded fonts ──────────────────────────────────────────────────────────

macro_rules! embedded {
    ($file:literal) => {
        include_bytes!(concat!("../../fonts/liberation-fonts-ttf-2.1.5/", $file))
    };
}

/// An embedded font's bytes, borrowed straight from the binary. `None` when
/// `family` isn't embedded.
fn embedded_font(family: &str, bold: bool, italic: bool) -> Option<&'static [u8]> {
    Some(match (family, bold, italic) {
        ("Liberation Sans", false, false) => embedded!("LiberationSans-Regular.ttf"),
        ("Liberation Sans", true, false) => embedded!("LiberationSans-Bold.ttf"),
        ("Liberation Sans", false, true) => embedded!("LiberationSans-Italic.ttf"),
        ("Liberation Sans", true, true) => embedded!("LiberationSans-BoldItalic.ttf"),
        ("Liberation Mono", false, false) => embedded!("LiberationMono-Regular.ttf"),
        ("Liberation Mono", true, false) => embedded!("LiberationMono-Bold.ttf"),
        ("Liberation Mono", false, true) => embedded!("LiberationMono-Italic.ttf"),
        ("Liberation Mono", true, true) => embedded!("LiberationMono-BoldItalic.ttf"),
        _ => return None,
    })
}

// ─── Store ───────────────────────────────────────────────────────────────────

/// A parsed font plus the bytes rustybuzz and ttf-parser read from.
pub struct LoadedFont {
    pub font: Font,
    pub shapes: ShapeCache,
    data: Data,
}

impl LoadedFont {
    pub fn bytes(&self) -> &[u8] {
        self.data.as_ref()
    }

    /// The font parsed for shaping. Cheap enough to do per call (microseconds),
    /// and it borrows the bytes, so it can't be stored next to them.
    pub fn face(&self) -> Result<Face<'_>> {
        Face::from_slice(self.bytes(), 0).ok_or(PdfError::InvalidFont)
    }

    fn parse(data: Data) -> Result<Self> {
        let font = Font::new(data.clone(), 0).ok_or(PdfError::InvalidFont)?;
        Ok(Self { font, shapes: ShapeCache::default(), data })
    }
}

/// Registered bytes of one family, a file per style.
#[derive(Default)]
struct Family {
    regular: Option<Data>,
    bold: Option<Data>,
    italic: Option<Data>,
    bold_italic: Option<Data>,
}

impl Family {
    const fn variant(&self, bold: bool, italic: bool) -> Option<&Data> {
        match (bold, italic) {
            (false, false) => self.regular.as_ref(),
            (true, false) => self.bold.as_ref(),
            (false, true) => self.italic.as_ref(),
            (true, true) => self.bold_italic.as_ref(),
        }
    }

    const fn variant_mut(&mut self, bold: bool, italic: bool) -> &mut Option<Data> {
        match (bold, italic) {
            (false, false) => &mut self.regular,
            (true, false) => &mut self.bold,
            (false, true) => &mut self.italic,
            (true, true) => &mut self.bold_italic,
        }
    }
}

#[derive(Default)]
struct Store {
    registered: HashMap<String, Family>,
    loaded: HashMap<(String, bool, bool), Rc<LoadedFont>>,
}

thread_local! {
    static STORE: RefCell<Store> = RefCell::new(Store::default());
}

/// Register one variant of a family. Rejects bytes that aren't a font here,
/// where the caller can still tell which file was wrong.
pub fn register(family: &str, bold: bool, italic: bool, bytes: Vec<u8>) -> Result<()> {
    ttf_parser::Face::parse(&bytes, 0).map_err(|e| PdfError::InvalidFontFile {
        family: family.to_string(),
        reason: e.to_string(),
    })?;

    STORE.with(|store| {
        let mut store = store.borrow_mut();
        *store.registered.entry(family.to_string()).or_default().variant_mut(bold, italic) =
            Some(Data::from(bytes));
        store.loaded.retain(|(name, _, _), _| name != family);
    });
    Ok(())
}

/// The bytes for a style, falling back to the family's regular variant. A
/// registered family shadows an embedded one of the same name.
fn find_bytes(store: &Store, family: &str, bold: bool, italic: bool) -> Result<Data> {
    if let Some(variants) = store.registered.get(family) {
        return variants
            .variant(bold, italic)
            .or(variants.regular.as_ref())
            .cloned()
            .ok_or_else(|| PdfError::NoRegularVariant(family.to_string()));
    }
    embedded_font(family, bold, italic)
        .map(Data::from)
        .ok_or_else(|| PdfError::UnknownFont(family.to_string()))
}

/// The loaded font for a family and style.
pub fn resolve(family: &str, bold: bool, italic: bool) -> Result<Rc<LoadedFont>> {
    STORE.with(|store| {
        let mut store = store.borrow_mut();
        let key = (family.to_string(), bold, italic);
        if let Some(loaded) = store.loaded.get(&key) {
            return Ok(loaded.clone());
        }
        let loaded = Rc::new(LoadedFont::parse(find_bytes(&store, family, bold, italic)?)?);
        store.loaded.insert(key, loaded.clone());
        Ok(loaded)
    })
}

// ─── Metrics ─────────────────────────────────────────────────────────────────

/// Advance widths of `text` in ems, one entry per UTF-16 code unit so they line
/// up with JavaScript string indices: a character outside the BMP gets its
/// width in the first unit and 0 in the second. A character the font can't map
/// counts as half an em, so one missing glyph can't derail wrapping.
pub fn measure(family: &str, bold: bool, italic: bool, text: &str) -> Result<Vec<f32>> {
    let loaded = resolve(family, bold, italic)?;
    let face = parse_face(loaded.bytes())?;
    let units_per_em = f32::from(face.units_per_em());

    let mut widths = Vec::with_capacity(text.len());
    for ch in text.chars() {
        widths.push(
            face.glyph_index(ch)
                .and_then(|glyph| face.glyph_hor_advance(glyph))
                .map_or(0.5, |units| f32::from(units) / units_per_em),
        );
        if ch.len_utf16() == 2 {
            widths.push(0.0);
        }
    }
    Ok(widths)
}

/// Three numbers for each line of `texts`: its width in ems, shaped as
/// drawing shapes it (so kerning and ligatures count), then the ids of the
/// glyphs it begins and ends with, or -1 when it has none. Layout sends a
/// batch of words in one call; a line may hold spaces but never a line break.
pub fn measure_shaped(family: &str, bold: bool, italic: bool, texts: &str) -> Result<Vec<f32>> {
    let loaded = resolve(family, bold, italic)?;
    let face = loaded.face()?;
    let units_per_em = loaded.font.units_per_em();
    Ok(texts
        .split('\n')
        .flat_map(|text| {
            let measured = loaded.shapes.measure(&face, units_per_em, text);
            [measured.width, measured.first, measured.last]
        })
        .collect())
}

/// The width in ems of the space between two words drawn in one string, for
/// each line of `pairs`, which holds the two words with one space between
/// them. Kerning against the space counts, which the width of a space alone
/// misses.
pub fn measure_gaps(family: &str, bold: bool, italic: bool, pairs: &str) -> Result<Vec<f32>> {
    let loaded = resolve(family, bold, italic)?;
    let face = loaded.face()?;
    let units_per_em = loaded.font.units_per_em();
    pairs
        .split('\n')
        .map(|pair| {
            let (left, right) =
                pair.split_once(' ').ok_or_else(|| PdfError::NotAWordPair(pair.to_string()))?;
            Ok(loaded.shapes.gap(&face, units_per_em, left, right))
        })
        .collect()
}

/// `[ascender, descender, capHeight]` in ems, with the descender positive.
pub fn vertical_metrics(family: &str, bold: bool, italic: bool) -> Result<Vec<f32>> {
    let loaded = resolve(family, bold, italic)?;
    let face = parse_face(loaded.bytes())?;
    let em = f32::from(face.units_per_em());
    let ascender = f32::from(face.ascender()) / em;
    let cap_height = face.capital_height().map_or(ascender, |h| f32::from(h) / em);
    Ok(vec![ascender, f32::from(face.descender()).abs() / em, cap_height])
}

fn parse_face(bytes: &[u8]) -> Result<ttf_parser::Face<'_>> {
    ttf_parser::Face::parse(bytes, 0).map_err(|_| PdfError::InvalidFont)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SANS: &str = "Liberation Sans";

    #[test]
    fn measures_one_width_per_utf16_unit() {
        let widths = measure(SANS, false, false, "\u{1F600}a").unwrap();
        assert_eq!(widths.len(), 3);
        assert!(widths[0] > 0.0);
        assert_eq!(widths[1], 0.0);
        assert!(widths[2] > 0.0);
    }

    #[test]
    fn narrow_and_wide_glyphs_differ() {
        let widths = measure(SANS, false, false, "iM").unwrap();
        assert!(widths[1] > widths[0]);
    }

    #[test]
    fn unknown_family_names_the_fix() {
        let error = measure("Nope", false, false, "a").err().unwrap().to_string();
        assert!(error.contains("registerFont"));
    }

    #[test]
    fn rejects_bytes_that_are_not_a_font() {
        assert!(register("Broken", false, false, vec![1, 2, 3]).is_err());
    }

    #[test]
    fn registering_again_replaces_loaded_metrics() {
        let mono = embedded_font("Liberation Mono", false, false).unwrap().to_vec();
        let sans = embedded_font(SANS, false, false).unwrap().to_vec();
        register("Swap", false, false, mono).unwrap();
        let before = measure("Swap", false, false, "i").unwrap()[0];
        register("Swap", false, false, sans).unwrap();
        assert!(measure("Swap", false, false, "i").unwrap()[0] < before);
    }

    #[test]
    fn shaped_widths_include_kerning_one_per_line() {
        let shaped = measure_shaped(SANS, false, false, "AV\nA V\nAV").unwrap();
        let separate: f32 = measure(SANS, false, false, "AV").unwrap().iter().sum();
        // Width, first glyph and last glyph for each of the three lines.
        assert_eq!(shaped.len(), 9);
        assert!(shaped[0] < separate);
        assert_eq!(shaped[0..3], shaped[6..9]);
        assert!(shaped[1] >= 0.0 && shaped[2] >= 0.0 && shaped[1] != shaped[2]);
    }

    #[test]
    fn gaps_come_one_per_pair_and_need_two_words() {
        let gaps = measure_gaps(SANS, false, false, "TOY AVA\nab cd").unwrap();
        assert_eq!(gaps.len(), 2);
        // "Y" and "A" pull the space in; "b" and "c" leave it alone.
        assert!(gaps[0] < gaps[1]);
        assert!(measure_gaps(SANS, false, false, "alone").is_err());
    }

    #[test]
    fn descender_is_positive() {
        let metrics = vertical_metrics(SANS, false, false).unwrap();
        assert!(metrics[0] > 0.0 && metrics[1] > 0.0 && metrics[2] > 0.0);
    }
}
