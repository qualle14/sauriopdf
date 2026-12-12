//! The error type shared by every module of the core.

use thiserror::Error;

/// Anything that can go wrong while drawing a document. One variant per
/// cause, so the wording of a message lives here and nowhere else.
#[derive(Debug, Error)]
pub enum PdfError {
    // ── Fonts ────────────────────────────────────────────────────────────────
    #[error("Invalid font data")]
    InvalidFont,
    #[error("Invalid font for '{family}': {reason}")]
    InvalidFontFile { family: String, reason: String },
    #[error("Font '{0}' has no regular variant to stand in for the requested style")]
    NoRegularVariant(String),
    #[error("Unknown font '{0}': register it with registerFont() before rendering")]
    UnknownFont(String),
    #[error("Expected two words with a space between: '{0}'")]
    NotAWordPair(String),

    // ── Images ───────────────────────────────────────────────────────────────
    #[error("Unsupported image format (expected PNG, JPEG, GIF or WebP)")]
    UnsupportedImage,
    #[error("Invalid image data: {0}")]
    InvalidImage(String),
    #[error("Image index {0} is out of range")]
    UnknownImage(usize),
    #[error("Invalid image dimensions")]
    ImageSize,

    // ── Drawing ──────────────────────────────────────────────────────────────
    #[error("Invalid {0} geometry")]
    Geometry(&'static str),
    #[error("Invalid page dimensions")]
    PageSize,
    #[error("Invalid link area")]
    LinkArea,
    #[error("This session has already finished")]
    Finished,
    #[error("Krilla failed to serialize the PDF: {0}")]
    Serialize(String),

    // ── PDF/A ────────────────────────────────────────────────────────────────
    #[error("Unknown PDF/A level '{0}'")]
    UnknownPdfALevel(String),
    #[error("Invalid PDF/A configuration: {0}")]
    PdfAConfiguration(String),
    #[error(
        "PDF/A-1 doesn't allow transparency (a PNG with an alpha channel or a color with \
         opacity below 1); use PDF/A-2b or later"
    )]
    PdfATransparency,
    #[error("PDF/A validation failed: {0}")]
    PdfAValidation(String),

    // ── Messages ─────────────────────────────────────────────────────────────
    #[error(
        "The layout engine sent a message the core can't read ({0}). A number that isn't \
         finite usually causes this"
    )]
    Protocol(#[from] serde_json::Error),
}

impl PdfError {
    /// The `code` this error carries into JavaScript, one of `SaurioError`'s.
    /// A message that can't be read isn't the caller's to branch on, so it
    /// counts as a rendering failure.
    pub const fn code(&self) -> &'static str {
        match self {
            Self::InvalidFont
            | Self::InvalidFontFile { .. }
            | Self::NoRegularVariant(_)
            | Self::UnknownFont(_)
            | Self::NotAWordPair(_) => "font",
            Self::UnsupportedImage
            | Self::InvalidImage(_)
            | Self::UnknownImage(_)
            | Self::ImageSize => "image",
            Self::Geometry(_)
            | Self::PageSize
            | Self::LinkArea
            | Self::Finished
            | Self::Serialize(_)
            | Self::UnknownPdfALevel(_)
            | Self::PdfAConfiguration(_)
            | Self::PdfATransparency
            | Self::PdfAValidation(_)
            | Self::Protocol(_) => "render",
        }
    }
}

/// Result alias used across the crate.
pub type Result<T> = std::result::Result<T, PdfError>;
