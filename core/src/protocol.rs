//! The messages TypeScript sends to Rust, one JSON document per page.
//!
//! TypeScript owns layout, so every element arrives fully positioned. Unknown
//! fields are rejected: when `src/protocol.ts` and this file disagree, a test
//! fails instead of a value being dropped without a trace.

use crate::error::Result;
use serde::Deserialize;
use serde::de::DeserializeOwned;

/// Read one message. A message that doesn't match these types becomes a
/// `PdfError::Protocol`, which says where it came from.
pub fn read<T: DeserializeOwned>(json: &str) -> Result<T> {
    Ok(serde_json::from_str(json)?)
}

/// Document-wide settings, sent once when a session starts.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Config {
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Vec<String>,
    pub language: Option<String>,
    pub creator: String,
    pub producer: String,
    pub pdfa: Option<String>,
    pub compress: bool,
}

/// One page of positioned elements, painted in order.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Page {
    pub width: f32,
    pub height: f32,
    pub elements: Vec<Element>,
}

/// `[red, green, blue, alpha]`, channels 0–255 and alpha 0–1.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Color(pub u8, pub u8, pub u8, pub f32);

/// How a line is drawn.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Stroke {
    pub color: Color,
    pub width: f32,
    #[serde(default)]
    pub cap: Cap,
    #[serde(default)]
    pub join: Join,
    #[serde(default)]
    pub dash: Vec<f32>,
}

/// Line ends.
#[derive(Debug, Default, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Cap {
    #[default]
    Butt,
    Round,
    Square,
}

/// Line corners.
#[derive(Debug, Default, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Join {
    #[default]
    Miter,
    Round,
    Bevel,
}

/// Something painted on a page. All coordinates are points from the page's
/// top-left corner, with y growing downward.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "lowercase")]
pub enum Element {
    Text {
        text: String,
        x: f32,
        /// The baseline, not the top of the line.
        y: f32,
        font: String,
        size: f32,
        bold: bool,
        italic: bool,
        color: Color,
    },
    Rect {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        radius: f32,
        fill: Option<Color>,
        stroke: Option<Stroke>,
    },
    Circle {
        x: f32,
        y: f32,
        radius: f32,
        fill: Option<Color>,
        stroke: Option<Stroke>,
    },
    Line {
        x1: f32,
        y1: f32,
        x2: f32,
        y2: f32,
        stroke: Stroke,
    },
    Path {
        points: Vec<[f32; 2]>,
        closed: bool,
        fill: Option<Color>,
        stroke: Option<Stroke>,
    },
    Image {
        /// Index returned by `addImage`.
        image: usize,
        x: f32,
        y: f32,
        width: f32,
        height: f32,
    },
    Link {
        url: String,
        x: f32,
        y: f32,
        width: f32,
        height: f32,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::PdfError;

    #[test]
    fn an_unreadable_message_is_a_protocol_error() {
        // What `JSON.stringify` makes of a NaN coordinate.
        let error = read::<Page>(r#"{"width":null,"height":1,"elements":[]}"#).unwrap_err();
        assert!(matches!(error, PdfError::Protocol(_)));
        assert_eq!(error.code(), "render");
        assert!(error.to_string().contains("finite"));
    }

    #[test]
    fn each_kind_of_error_has_its_code() {
        assert_eq!(PdfError::UnknownFont(String::new()).code(), "font");
        assert_eq!(PdfError::UnsupportedImage.code(), "image");
        assert_eq!(PdfError::Finished.code(), "render");
    }
}
