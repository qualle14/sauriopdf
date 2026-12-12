//! One document being drawn, a page at a time.
//!
//! A Krilla `Document` owns all of its state, so it can stay alive between WASM
//! calls. Each call draws one page or stores one image and returns, which is
//! what lets the TypeScript scheduler keep the event loop free between them.
//! `finish()` runs Krilla's font subsetting and serialization.

use crate::error::{PdfError, Result};
use crate::fonts::{self, LoadedFont};
use crate::geometry::{circle_path, line_path, polyline_path, rect_path};
use crate::image::{LoadedImage, orientation_transform};
use crate::protocol::{Cap, Color, Config, Element, Join, Page, Stroke};
use crate::shape::shape;
use krilla::action::{Action, LinkAction};
use krilla::annotation::{Annotation, LinkAnnotation, Target};
use krilla::color::rgb;
use krilla::configure::{Archival, ConfigurationBuilder, ValidationError};
use krilla::error::KrillaError;
use krilla::geom::{Path, Point, Rect, Size, Transform};
use krilla::metadata::{DateTime, Metadata};
use krilla::num::NormalizedF32;
use krilla::page::PageSettings;
use krilla::paint::{Fill, FillRule, LineCap, LineJoin, Stroke as KrillaStroke, StrokeDash};
use krilla::surface::Surface;
use krilla::{Document, SerializeSettings};
use rustybuzz::Face;
use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::rc::Rc;

type FontKey<'a> = (&'a str, bool, bool);

// ─── Session ─────────────────────────────────────────────────────────────────

/// A document in progress. `finish()` consumes the Krilla document, so a
/// finished session rejects further pages instead of panicking.
pub struct Session {
    document: Option<Document>,
    images: Vec<LoadedImage>,
}

impl Session {
    pub fn new(config: &Config) -> Result<Self> {
        let mut settings =
            SerializeSettings { compress_content_streams: config.compress, ..Default::default() };
        if let Some(level) = &config.pdfa {
            settings.configuration = ConfigurationBuilder::new()
                .with_archival_validator(archival_level(level)?)
                .finish()
                .map_err(|e| PdfError::PdfAConfiguration(format!("{e:?}")))?;
        }

        let mut document = Document::new_with(settings);
        document.set_metadata(metadata(config));
        Ok(Self { document: Some(document), images: Vec::new() })
    }

    /// Store an image and return the index elements refer to it by.
    pub fn add_image(&mut self, bytes: Vec<u8>) -> Result<usize> {
        self.images.push(LoadedImage::load(bytes)?);
        Ok(self.images.len() - 1)
    }

    /// Draw one page.
    pub fn add_page(&mut self, page: &Page) -> Result<()> {
        let document = self.document.as_mut().ok_or(PdfError::Finished)?;
        let settings = PageSettings::from_wh(page.width, page.height).ok_or(PdfError::PageSize)?;

        // Faces borrow the font bytes, so they live for one page: parsing one
        // costs microseconds, and this way nothing outlives the store's fonts.
        let fonts = load_fonts(&page.elements)?;
        let faces = parse_faces(&fonts)?;

        let mut pdf_page = document.start_page_with(settings);
        let mut surface = pdf_page.surface();
        for element in &page.elements {
            draw(&mut surface, element, &fonts, &faces, &self.images)?;
        }
        surface.finish();

        // Krilla keeps links out of the content stream, as page annotations.
        for element in &page.elements {
            if let Element::Link { url, x, y, width, height } = element {
                let rect = Rect::from_xywh(*x, *y, *width, *height).ok_or(PdfError::LinkArea)?;
                let action = Action::Link(LinkAction::new(url.clone()));
                pdf_page.add_annotation(Annotation::from(LinkAnnotation::new(
                    rect,
                    Target::Action(action),
                )));
            }
        }

        pdf_page.finish();
        Ok(())
    }

    /// Serialize the document.
    pub fn finish(&mut self) -> Result<Vec<u8>> {
        let document = self.document.take().ok_or(PdfError::Finished)?;
        document.finish().map_err(describe_krilla_error)
    }
}

// ─── Configuration ───────────────────────────────────────────────────────────

/// The levels this library can meet. The "a" levels need a tagged document,
/// which layout doesn't produce, so Krilla would reject every file.
fn archival_level(level: &str) -> Result<Archival> {
    Ok(match level {
        "1b" => Archival::A1_B,
        "2b" => Archival::A2_B,
        "2u" => Archival::A2_U,
        "3b" => Archival::A3_B,
        "3u" => Archival::A3_U,
        other => return Err(PdfError::UnknownPdfALevel(other.to_string())),
    })
}

fn metadata(config: &Config) -> Metadata {
    let mut meta = Metadata::new()
        .creation_date(current_utc_date())
        .creator(config.creator.clone())
        .producer(config.producer.clone())
        .keywords(config.keywords.clone());
    if let Some(title) = &config.title {
        meta = meta.title(title.clone());
    }
    if let Some(author) = &config.author {
        meta = meta.authors(vec![author.clone()]);
    }
    if let Some(subject) = &config.subject {
        meta = meta.description(subject.clone());
    }
    if let Some(language) = &config.language {
        meta = meta.language(language.clone());
    }
    meta
}

// ─── Fonts for a page ────────────────────────────────────────────────────────

fn load_fonts(elements: &[Element]) -> Result<HashMap<FontKey<'_>, Rc<LoadedFont>>> {
    let mut fonts = HashMap::new();
    for element in elements {
        if let Element::Text { font, bold, italic, .. } = element
            && let Entry::Vacant(slot) = fonts.entry((font.as_str(), *bold, *italic))
        {
            slot.insert(fonts::resolve(font, *bold, *italic)?);
        }
    }
    Ok(fonts)
}

fn parse_faces<'a>(
    fonts: &'a HashMap<FontKey<'a>, Rc<LoadedFont>>,
) -> Result<HashMap<FontKey<'a>, Face<'a>>> {
    fonts.iter().map(|(key, font)| Ok((*key, font.face()?))).collect()
}

// ─── Drawing ─────────────────────────────────────────────────────────────────

/// Krilla's surface keeps fill and stroke between draw calls, so every branch
/// here sets both.
fn draw(
    surface: &mut Surface,
    element: &Element,
    fonts: &HashMap<FontKey<'_>, Rc<LoadedFont>>,
    faces: &HashMap<FontKey<'_>, Face<'_>>,
    images: &[LoadedImage],
) -> Result<()> {
    match element {
        Element::Text { text, x, y, font, size, bold, italic, color } => {
            let key = (font.as_str(), *bold, *italic);
            let loaded = &fonts[&key];
            surface.set_stroke(None);
            surface.set_fill(Some(fill(*color)));
            let glyphs = shape(&faces[&key], loaded.font.units_per_em(), &loaded.shapes, text);
            surface.draw_glyphs(
                Point::from_xy(*x, *y),
                &glyphs,
                loaded.font.clone(),
                text,
                *size,
                false,
            );
        }

        Element::Rect { x, y, width, height, radius, fill: paint, stroke: outline } => {
            let path = rect_path(*x, *y, *width, *height, *radius)?;
            draw_path(surface, &path, paint.as_ref(), outline.as_ref());
        }

        Element::Circle { x, y, radius, fill: paint, stroke: outline } => {
            let path = circle_path(*x, *y, *radius)?;
            draw_path(surface, &path, paint.as_ref(), outline.as_ref());
        }

        Element::Line { x1, y1, x2, y2, stroke: outline } => {
            let path = line_path(*x1, *y1, *x2, *y2)?;
            draw_path(surface, &path, None, Some(outline));
        }

        Element::Path { points, closed, fill: paint, stroke: outline } => {
            if let Some(path) = polyline_path(points, *closed)? {
                draw_path(surface, &path, paint.as_ref(), outline.as_ref());
            }
        }

        Element::Image { image, x, y, width, height } => {
            let loaded = images.get(*image).ok_or(PdfError::UnknownImage(*image))?;
            let ((draw_w, draw_h), orient) =
                orientation_transform(loaded.orientation, *width, *height);
            let size = Size::from_wh(draw_w, draw_h).ok_or(PdfError::ImageSize)?;
            surface.push_transform(&Transform::from_translate(*x, *y));
            surface.push_transform(&orient);
            surface.draw_image(loaded.image.clone(), size);
            surface.pop();
            surface.pop();
        }

        // Added as a page annotation after the surface closes.
        Element::Link { .. } => {}
    }
    Ok(())
}

fn draw_path(surface: &mut Surface, path: &Path, paint: Option<&Color>, outline: Option<&Stroke>) {
    surface.set_fill(paint.copied().map(fill));
    surface.set_stroke(outline.map(krilla_stroke));
    surface.draw_path(path);
}

/// Alpha outside 0–1 (rounding in the theme, say) is clamped to the nearest
/// end rather than turned opaque.
fn opacity(alpha: f32) -> NormalizedF32 {
    NormalizedF32::new(alpha.clamp(0.0, 1.0)).unwrap_or(NormalizedF32::ONE)
}

fn fill(color: Color) -> Fill {
    Fill {
        paint: rgb::Color::new(color.0, color.1, color.2).into(),
        opacity: opacity(color.3),
        rule: FillRule::default(),
    }
}

fn krilla_stroke(stroke: &Stroke) -> KrillaStroke {
    KrillaStroke {
        paint: rgb::Color::new(stroke.color.0, stroke.color.1, stroke.color.2).into(),
        opacity: opacity(stroke.color.3),
        width: stroke.width,
        line_cap: match stroke.cap {
            Cap::Butt => LineCap::Butt,
            Cap::Round => LineCap::Round,
            Cap::Square => LineCap::Square,
        },
        line_join: match stroke.join {
            Join::Miter => LineJoin::Miter,
            Join::Round => LineJoin::Round,
            Join::Bevel => LineJoin::Bevel,
        },
        dash: (!stroke.dash.is_empty())
            .then(|| StrokeDash { array: stroke.dash.clone(), offset: 0.0 }),
        ..Default::default()
    }
}

// ─── Errors ──────────────────────────────────────────────────────────────────

/// Turn what `Document::finish()` reports into something a caller can act on.
/// Krilla decodes an image in `addImage` but keeps a decoding error with the
/// image, so a corrupt image surfaces here, not when stored or drawn.
fn describe_krilla_error(error: KrillaError) -> PdfError {
    match error {
        KrillaError::Image(_, _, message) => PdfError::InvalidImage(message),
        KrillaError::Validation(errors) => {
            let transparency =
                errors.iter().any(|(e, _)| matches!(e, ValidationError::Transparency(_)));
            if transparency {
                PdfError::PdfATransparency
            } else {
                PdfError::PdfAValidation(format!("{errors:?}"))
            }
        }
        other => PdfError::Serialize(format!("{other:?}")),
    }
}

// ─── Creation date ───────────────────────────────────────────────────────────

/// The creation date, which Krilla's PDF/A validators require. WASM has no
/// clock of its own, so this reads the host's `Date`.
#[cfg(target_arch = "wasm32")]
fn current_utc_date() -> DateTime {
    let now = js_sys::Date::new_0();
    DateTime::new(now.get_utc_full_year() as u16)
        .month(now.get_utc_month() as u8 + 1)
        .day(now.get_utc_date() as u8)
        .hour(now.get_utc_hours() as u8)
        .minute(now.get_utc_minutes() as u8)
        .second(now.get_utc_seconds() as u8)
        .utc_offset_hour(0)
}

/// Native builds exist for `cargo test`, where `js_sys` calls panic. The date
/// doesn't matter there.
#[cfg(not(target_arch = "wasm32"))]
fn current_utc_date() -> DateTime {
    DateTime::new(2026).month(1).day(1).utc_offset_hour(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(pdfa: Option<&str>) -> Config {
        Config {
            title: Some("Test".to_string()),
            author: None,
            subject: None,
            keywords: vec![],
            language: Some("en".to_string()),
            creator: "test".to_string(),
            producer: "test".to_string(),
            pdfa: pdfa.map(str::to_string),
            compress: true,
        }
    }

    fn page(elements: &str) -> Page {
        serde_json::from_str(&format!(r#"{{"width":200,"height":200,"elements":[{elements}]}}"#))
            .unwrap()
    }

    const TEXT: &str = r#"{"text":{"text":"Hi","x":10,"y":20,"font":"Liberation Sans","size":12,
        "bold":false,"italic":false,"color":[0,0,0,1]}}"#;

    #[test]
    fn draws_pages_across_calls_and_finishes_once() {
        let mut session = Session::new(&config(None)).unwrap();
        session.add_page(&page(TEXT)).unwrap();
        session.add_page(&page(TEXT)).unwrap();
        assert!(session.finish().unwrap().starts_with(b"%PDF"));
        assert!(session.finish().is_err());
        assert!(session.add_page(&page(TEXT)).is_err());
    }

    #[test]
    fn unknown_fields_are_rejected() {
        let bad = r#"{"width":1,"height":1,"elements":[{"rect":{"x":0,"surprise":1}}]}"#;
        assert!(serde_json::from_str::<Page>(bad).is_err());
    }

    #[test]
    fn unknown_pdfa_level_is_an_error() {
        assert!(Session::new(&config(Some("9z"))).is_err());
    }

    #[test]
    fn alpha_out_of_range_is_clamped() {
        assert_eq!(opacity(-0.2), NormalizedF32::ZERO);
        assert_eq!(opacity(1.2), NormalizedF32::ONE);
        assert_eq!(opacity(0.5).get(), 0.5);
    }

    #[test]
    fn every_element_kind_draws() {
        let mut session = Session::new(&config(None)).unwrap();
        let stroke = r#"{"color":[0,0,0,1],"width":1,"dash":[2,1]}"#;
        let shapes = format!(
            r#"{{"rect":{{"x":1,"y":1,"width":20,"height":10,"radius":3,
                "fill":[9,9,9,0.5],"stroke":{stroke}}}}},
            {{"circle":{{"x":50,"y":50,"radius":5,"fill":null,"stroke":{stroke}}}}},
            {{"line":{{"x1":0,"y1":0,"x2":9,"y2":0,"stroke":{stroke}}}}}"#
        );
        // The one-point path draws nothing instead of failing.
        let rest = r#"{"path":{"points":[[0,0],[5,5],[9,0]],"closed":true,"fill":[1,2,3,1],
                "stroke":null}},
            {"path":{"points":[[3,3]],"closed":false,"fill":null,"stroke":null}},
            {"link":{"url":"https://example.com","x":0,"y":0,"width":10,"height":10}}"#;
        session.add_page(&page(&[TEXT, &shapes, rest].join(","))).unwrap();
        let pdf = session.finish().unwrap();
        assert!(pdf.windows(4).any(|w| w == b"/URI"));
    }

    #[test]
    fn missing_image_index_is_an_error() {
        let mut session = Session::new(&config(None)).unwrap();
        let image = r#"{"image":{"image":3,"x":0,"y":0,"width":1,"height":1}}"#;
        assert!(session.add_page(&page(image)).is_err());
    }
}
