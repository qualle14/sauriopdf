//! Image loading for rendering — format sniffing, EXIF orientation, and the
//! size an image is drawn at when the caller leaves width/height out.
//!
//! Every supported format goes straight to Krilla's own decoder (`from_png`,
//! `from_jpeg`, `from_gif`, `from_webp`); nothing is decoded and re-encoded on
//! our side.

use crate::error::{PdfError, Result};
use krilla::geom::Transform;
use krilla::image::Image;
use krilla::Data;

/// A decoded-on-demand Krilla image plus the EXIF orientation it must be
/// drawn with. Cheap to clone (`Image` is `Arc`-backed).
#[derive(Clone)]
pub(super) struct LoadedImage {
    pub image: Image,
    pub orientation: u8,
}

impl LoadedImage {
    /// Detect the format from magic bytes and hand `data` to Krilla.
    pub fn load(data: Vec<u8>) -> Result<Self> {
        let orientation = if is_jpeg(&data) { jpeg_orientation(&data) } else { 1 };
        let image = if data.starts_with(b"\x89PNG") {
            Image::from_png(Data::from(data), false)
        } else if is_jpeg(&data) {
            Image::from_jpeg(Data::from(data), false)
        } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
            Image::from_gif(Data::from(data), false)
        } else if data.len() >= 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
            Image::from_webp(Data::from(data), false)
        } else {
            return Err(PdfError::ImageError(
                "Unsupported image format (expected PNG, JPEG, GIF or WebP)".to_string(),
            ));
        }
        .map_err(|e| PdfError::ImageError(format!("Invalid image data: {e}")))?;

        Ok(Self { image, orientation })
    }

    /// Pixel size as displayed, i.e. with the EXIF orientation applied — a
    /// portrait phone photo stored landscape reports portrait.
    pub fn display_size(&self) -> (f32, f32) {
        let (w, h) = self.image.size();
        if (5..=8).contains(&self.orientation) {
            (h as f32, w as f32)
        } else {
            (w as f32, h as f32)
        }
    }

    /// The box to draw into: the caller's width/height, filling in a missing
    /// one from the display aspect ratio, or the display pixel size (1px = 1pt)
    /// when both are missing.
    pub fn resolve_size(&self, width: Option<f32>, height: Option<f32>) -> (f32, f32) {
        let (pw, ph) = self.display_size();
        match (width, height) {
            (Some(w), Some(h)) => (w, h),
            (Some(w), None) => (w, if pw > 0.0 { w * ph / pw } else { w }),
            (None, Some(h)) => (if ph > 0.0 { h * pw / ph } else { h }, h),
            (None, None) => (pw, ph),
        }
    }
}

fn is_jpeg(data: &[u8]) -> bool {
    data.starts_with(&[0xFF, 0xD8, 0xFF])
}

// ─── EXIF orientation ────────────────────────────────────────────────────────

/// The EXIF orientation (1–8) stored in a JPEG's APP1 segment, or 1 when there
/// is none or it can't be read. Phones save photos in sensor orientation and
/// set this tag instead of rotating the pixels.
pub(super) fn jpeg_orientation(data: &[u8]) -> u8 {
    let mut i = 2;
    while i + 4 <= data.len() && data[i] == 0xFF {
        let marker = data[i + 1];
        if marker == 0xFF {
            i += 1; // fill byte
            continue;
        }
        if marker == 0xDA || marker == 0xD9 {
            break; // start of scan / end of image: no more metadata
        }
        let len = u16::from_be_bytes([data[i + 2], data[i + 3]]) as usize;
        if marker == 0xE1 {
            if let Some(segment) = data.get(i + 4..i + 2 + len) {
                if let Some(tiff) = segment.strip_prefix(b"Exif\0\0") {
                    return tiff_orientation(tiff).unwrap_or(1);
                }
            }
        }
        i += 2 + len;
    }
    1
}

/// Read tag 0x0112 (Orientation) from IFD0 of a TIFF header.
fn tiff_orientation(tiff: &[u8]) -> Option<u8> {
    let little_endian = match tiff.get(0..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let u16_at = |at: usize| -> Option<u16> {
        let b = tiff.get(at..at + 2)?;
        Some(if little_endian { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) })
    };
    let u32_at = |at: usize| -> Option<u32> {
        let b = tiff.get(at..at + 4)?;
        let b = [b[0], b[1], b[2], b[3]];
        Some(if little_endian { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    };

    let ifd = u32_at(4)? as usize;
    let entries = u16_at(ifd)? as usize;
    for k in 0..entries {
        let entry = ifd + 2 + k * 12;
        if u16_at(entry)? == 0x0112 {
            let value = u16_at(entry + 8)?;
            return (1..=8).contains(&value).then_some(value as u8);
        }
    }
    None
}

/// How to draw an image stored with EXIF `orientation` so it shows upright in a
/// `w`×`h` box at the origin: the size to draw the stored pixels at (swapped for
/// the 90° orientations) and the transform from stored to displayed space.
pub(super) fn orientation_transform(orientation: u8, w: f32, h: f32) -> ((f32, f32), Transform) {
    // `Transform::from_row(sx, ky, kx, sy, tx, ty)` maps a stored point (u, v)
    // to x = sx·u + kx·v + tx, y = ky·u + sy·v + ty (y grows downward).
    match orientation {
        2 => ((w, h), Transform::from_row(-1.0, 0.0, 0.0, 1.0, w, 0.0)), // mirrored
        3 => ((w, h), Transform::from_row(-1.0, 0.0, 0.0, -1.0, w, h)), // 180°
        4 => ((w, h), Transform::from_row(1.0, 0.0, 0.0, -1.0, 0.0, h)), // flipped
        5 => ((h, w), Transform::from_row(0.0, 1.0, 1.0, 0.0, 0.0, 0.0)), // transposed
        6 => ((h, w), Transform::from_row(0.0, 1.0, -1.0, 0.0, w, 0.0)), // 90° clockwise
        7 => ((h, w), Transform::from_row(0.0, -1.0, -1.0, 0.0, w, h)), // transversed
        8 => ((h, w), Transform::from_row(0.0, -1.0, 1.0, 0.0, 0.0, h)), // 90° counter-clockwise
        _ => ((w, h), Transform::identity()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A minimal JPEG prefix: SOI + APP1 Exif carrying only the orientation tag.
    fn jpeg_with_orientation(orientation: u16, little_endian: bool) -> Vec<u8> {
        let mut tiff: Vec<u8> = if little_endian {
            vec![b'I', b'I', 0x2A, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0]
        } else {
            vec![b'M', b'M', 0, 0x2A, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1]
        };
        let value = if little_endian { orientation.to_le_bytes() } else { orientation.to_be_bytes() };
        tiff.extend_from_slice(&value);
        tiff.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
        let len = (tiff.len() + 8) as u16;
        let mut out = vec![0xFF, 0xD8, 0xFF, 0xE1];
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(b"Exif\0\0");
        out.extend_from_slice(&tiff);
        out.extend_from_slice(&[0xFF, 0xDA, 0, 2]);
        out
    }

    #[test]
    fn reads_exif_orientation_in_both_byte_orders() {
        assert_eq!(jpeg_orientation(&jpeg_with_orientation(6, false)), 6);
        assert_eq!(jpeg_orientation(&jpeg_with_orientation(8, true)), 8);
    }

    #[test]
    fn missing_or_invalid_orientation_is_upright() {
        assert_eq!(jpeg_orientation(&[0xFF, 0xD8, 0xFF, 0xDA, 0, 2]), 1);
        assert_eq!(jpeg_orientation(&jpeg_with_orientation(42, false)), 1);
    }

    #[test]
    fn every_orientation_maps_the_stored_image_onto_the_box() {
        let (w, h) = (300.0, 200.0);
        for orientation in 1..=8 {
            let ((sw, sh), t) = orientation_transform(orientation, w, h);
            let corners = [(0.0, 0.0), (sw, 0.0), (0.0, sh), (sw, sh)];
            let mut mapped: Vec<(i32, i32)> = corners
                .iter()
                .map(|&(u, v)| {
                    let (x, y) = apply(&t, u, v);
                    (x.round() as i32, y.round() as i32)
                })
                .collect();
            mapped.sort();
            assert_eq!(mapped, vec![(0, 0), (0, 200), (300, 0), (300, 200)], "orientation {orientation}");
        }
    }

    #[test]
    fn orientation_6_puts_the_first_stored_row_on_the_right() {
        // EXIF 6: stored row 0 is the visual right edge, column 0 the top edge.
        let ((sw, sh), t) = orientation_transform(6, 300.0, 200.0);
        assert_eq!(apply(&t, 0.0, 0.0), (300.0, 0.0)); // stored top-left → top-right
        assert_eq!(apply(&t, 0.0, sh), (0.0, 0.0)); // stored bottom-left → top-left
        assert_eq!(apply(&t, sw, 0.0), (300.0, 200.0)); // stored top-right → bottom-right
    }

    /// Map a stored point through `t`, same convention as tiny-skia and PDF `cm`.
    fn apply(t: &Transform, u: f32, v: f32) -> (f32, f32) {
        (t.sx() * u + t.kx() * v + t.tx(), t.ky() * u + t.sy() * v + t.ty())
    }
}
