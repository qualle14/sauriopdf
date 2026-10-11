//! Integration tests for SaurioPDF Core.

use sauriopdf_core::*;

#[test]
fn test_version() {
    // Compare against Cargo.toml directly so this doesn't go stale on every bump.
    assert_eq!(version(), env!("CARGO_PKG_VERSION"));
}

#[test]
fn test_document_creation() {
    let config = document::DocumentConfig::default();
    let mut doc = document::PdfDocument::new(config);

    // Should start with no pages (pages are added lazily).

    // Add a page.
    doc.add_page();

    // Should render without error, even if empty.
    let result = doc.render();
    assert!(result.is_ok(), "Failed to render empty document");
}

#[test]
fn test_text_element() {
    use content::{TextElement, ContentElement};
    use types::{Point, Color, TextAlign};

    let text = TextElement {
        content: "Test text".to_string(),
        position: Point { x: 100.0, y: 100.0 },
        font_family: "Liberation Sans".to_string(),
        font_size: 12.0,
        color: Color { r: 0, g: 0, b: 0, a: 1.0 },
        bold: false,
        italic: false,
        align: TextAlign::Left,
        max_width: None,
    };

    let element = ContentElement::Text(text);

    // Should serialize to JSON.
    let json = serde_json::to_string(&element);
    assert!(json.is_ok());
}

#[test]
fn test_color_creation() {
    use types::Color;

    let black = Color { r: 0, g: 0, b: 0, a: 1.0 };
    assert_eq!(black.r, 0);
    assert_eq!(black.a, 1.0);

    let transparent = Color { r: 255, g: 0, b: 0, a: 0.5 };
    assert_eq!(transparent.a, 0.5);
}

#[test]
fn test_page_dimensions() {
    use types::{PageSize, Orientation, PageDimensions};

    let a4_portrait = PageDimensions::from_page_size(PageSize::A4, Orientation::Portrait);
    assert_eq!(a4_portrait.width, 595.0);
    assert_eq!(a4_portrait.height, 842.0);

    let a4_landscape = PageDimensions::from_page_size(PageSize::A4, Orientation::Landscape);
    assert_eq!(a4_landscape.width, 842.0);
    assert_eq!(a4_landscape.height, 595.0);
}

#[test]
fn test_margin_creation() {
    use types::Margin;

    let uniform = Margin::uniform(72.0);
    assert_eq!(uniform.top, 72.0);
    assert_eq!(uniform.right, 72.0);
    assert_eq!(uniform.bottom, 72.0);
    assert_eq!(uniform.left, 72.0);

    let symmetric = Margin::symmetric(50.0, 30.0);
    assert_eq!(symmetric.top, 50.0);
    assert_eq!(symmetric.bottom, 50.0);
    assert_eq!(symmetric.left, 30.0);
    assert_eq!(symmetric.right, 30.0);
}

#[test]
fn test_error_handling() {
    use error::PdfError;

    let err = PdfError::FontError("Test error".to_string());
    assert!(err.to_string().contains("Font error"));

    let err2 = PdfError::RenderError("Test render error".to_string());
    assert!(err2.to_string().contains("Rendering error"));
}

// ─── Images ──────────────────────────────────────────────────────────────────

/// The classic 1×1 transparent GIF.
const GIF_1X1: &[u8] = &[
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0xFF, 0xFF,
    0xFF, 0x00, 0x00, 0x00, 0x21, 0xF9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2C, 0x00, 0x00,
    0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3B,
];

/// The classic 1×1 transparent PNG.
const PNG_1X1: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
    0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
    0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
    0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

fn b64(bytes: &[u8]) -> String {
    use base64::{engine::general_purpose, Engine as _};
    general_purpose::STANDARD.encode(bytes)
}

fn image_element(image: Option<usize>, data: Option<String>) -> content::ContentElement {
    content::ContentElement::Image(content::ImageElement {
        image,
        data,
        position: types::Point { x: 10.0, y: 10.0 },
        width: None,
        height: None,
        format: None,
    })
}

fn render_with_images(images: Vec<String>, elements: Vec<content::ContentElement>) -> Result<Vec<u8>> {
    let mut doc = document::PdfDocument::new(document::DocumentConfig::default());
    doc.set_images(images);
    for element in elements {
        doc.add_page().add_content(element);
    }
    doc.render()
}

#[test]
fn test_gif_renders() {
    let result = render_with_images(vec![], vec![image_element(None, Some(b64(GIF_1X1)))]);
    assert!(result.is_ok(), "GIF should render: {:?}", result.err());
}

#[test]
fn test_shared_image_on_every_page_renders() {
    let pages = (0..5).map(|_| image_element(Some(0), None)).collect();
    let result = render_with_images(vec![b64(PNG_1X1)], pages);
    assert!(result.is_ok(), "shared image should render: {:?}", result.err());
}

#[test]
fn test_image_index_out_of_range_is_an_error() {
    let err = render_with_images(vec![], vec![image_element(Some(3), None)]).unwrap_err();
    assert!(err.to_string().contains("out of range"), "{err}");
}

#[test]
fn test_unsupported_image_format_says_what_is_supported() {
    let bmp = b64(&[0x42, 0x4D, 0, 0, 0, 0, 0, 0]);
    let err = render_with_images(vec![], vec![image_element(None, Some(bmp))]).unwrap_err();
    assert!(err.to_string().contains("expected PNG, JPEG, GIF or WebP"), "{err}");
}
