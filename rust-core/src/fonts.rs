//! Font data — the embedded Liberation families and the `FontManager` that
//! resolves a family/style to raw font bytes for rendering.

use crate::error::{PdfError, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

// Font subsetting is handled automatically by Krilla during document.finish().
// Krilla uses the `subsetter` crate internally — it tracks every glyph drawn via
// draw_text() and subsets each font variant when serializing the PDF.
// No manual subsetting needed on our side.

// ─── Font family ─────────────────────────────────────────────────────────────

/// Font family configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FontFamily {
    pub name: String,
    pub normal: Option<Vec<u8>>,
    pub bold: Option<Vec<u8>>,
    pub italic: Option<Vec<u8>>,
    pub bold_italic: Option<Vec<u8>>,
}

impl FontFamily {
    /// The requested style's bytes, falling back to the regular variant.
    pub fn variant(&self, bold: bool, italic: bool) -> Option<&[u8]> {
        let data = match (bold, italic) {
            (true, true) => self.bold_italic.as_ref(),
            (true, false) => self.bold.as_ref(),
            (false, true) => self.italic.as_ref(),
            (false, false) => self.normal.as_ref(),
        };
        data.or(self.normal.as_ref()).map(|v| v.as_slice())
    }
}

// ─── Embedded fonts ──────────────────────────────────────────────────────────

const SANS_REGULAR: &[u8] = include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationSans-Regular.ttf");
const SANS_BOLD: &[u8] = include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationSans-Bold.ttf");
const SANS_ITALIC: &[u8] = include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationSans-Italic.ttf");
const SANS_BOLD_ITALIC: &[u8] = include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationSans-BoldItalic.ttf");
const MONO_REGULAR: &[u8] = include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationMono-Regular.ttf");
const MONO_BOLD: &[u8] = include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationMono-Bold.ttf");
const MONO_ITALIC: &[u8] = include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationMono-Italic.ttf");
const MONO_BOLD_ITALIC: &[u8] = include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationMono-BoldItalic.ttf");

/// Borrow an embedded font's bytes straight from the binary — no copy. `None` if
/// `family` isn't one of the embedded families.
pub fn embedded_font(family: &str, bold: bool, italic: bool) -> Option<&'static [u8]> {
    Some(match (family, bold, italic) {
        ("Liberation Sans", false, false) => SANS_REGULAR,
        ("Liberation Sans", true, false) => SANS_BOLD,
        ("Liberation Sans", false, true) => SANS_ITALIC,
        ("Liberation Sans", true, true) => SANS_BOLD_ITALIC,
        ("Liberation Mono", false, false) => MONO_REGULAR,
        ("Liberation Mono", true, false) => MONO_BOLD,
        ("Liberation Mono", false, true) => MONO_ITALIC,
        ("Liberation Mono", true, true) => MONO_BOLD_ITALIC,
        _ => return None,
    })
}

// ─── Font manager ────────────────────────────────────────────────────────────

/// Font manager — loads and provides font data to Krilla.
/// Subsetting is handled automatically by Krilla during PDF serialization.
pub struct FontManager {
    fonts: HashMap<String, FontFamily>,
    embedded_fonts_loaded: bool,
}

impl FontManager {
    pub fn new() -> Self {
        Self {
            fonts: HashMap::new(),
            embedded_fonts_loaded: false,
        }
    }

    /// Load embedded default fonts (Liberation Sans + Mono, 4 variants each).
    /// Font bytes are compiled into the binary via include_bytes!.
    pub fn load_embedded_fonts(&mut self) -> Result<()> {
        if self.embedded_fonts_loaded {
            return Ok(());
        }

        for family in ["Liberation Sans", "Liberation Mono"] {
            let variant = |bold, italic| embedded_font(family, bold, italic).map(<[u8]>::to_vec);
            self.fonts.insert(
                family.to_string(),
                FontFamily {
                    name: family.to_string(),
                    normal: variant(false, false),
                    bold: variant(true, false),
                    italic: variant(false, true),
                    bold_italic: variant(true, true),
                },
            );
        }

        self.embedded_fonts_loaded = true;
        Ok(())
    }

    /// Register a custom font family.
    pub fn register_font(&mut self, family: FontFamily) -> Result<()> {
        if family.normal.is_none()
            && family.bold.is_none()
            && family.italic.is_none()
            && family.bold_italic.is_none()
        {
            return Err(PdfError::FontError(
                "Font family must have at least one variant".to_string(),
            ));
        }

        self.fonts.insert(family.name.clone(), family);
        Ok(())
    }

    /// Get font data for a specific family and style.
    pub fn get_font(&self, family: &str, bold: bool, italic: bool) -> Result<&[u8]> {
        let font_family = self
            .fonts
            .get(family)
            .ok_or_else(|| PdfError::FontError(format!("Font family '{}' not found", family)))?;

        font_family.variant(bold, italic).ok_or_else(|| {
            PdfError::FontError(format!("No suitable font variant found for '{}'", family))
        })
    }

}

impl Default for FontManager {
    fn default() -> Self {
        Self::new()
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_font_manager_creation() {
        let manager = FontManager::new();
        assert_eq!(manager.fonts.len(), 0);
    }

    #[test]
    fn test_register_font() {
        let mut manager = FontManager::new();
        let family = FontFamily {
            name: "Test".to_string(),
            normal: Some(vec![1, 2, 3]),
            bold: None,
            italic: None,
            bold_italic: None,
        };

        assert!(manager.register_font(family).is_ok());
        assert_eq!(manager.fonts.len(), 1);
    }
}
