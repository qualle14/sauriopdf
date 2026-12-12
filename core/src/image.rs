//! Image loading for rendering: format sniffing and EXIF orientation.
//!
//! Every supported format goes straight to Krilla's own decoder (`from_png`,
//! `from_jpeg`, `from_gif`, `from_webp`). Without its `rayon` feature, which
//! WASM can't use, Krilla decodes right away, so `load` holds the whole cost:
//! hundreds of milliseconds for a large PNG.

use crate::error::{PdfError, Result};
use krilla::Data;
use krilla::geom::Transform;
use krilla::image::Image;

/// A Krilla image plus the EXIF orientation it must be drawn with. Cheap to
/// clone (`Image` is `Arc`-backed).
#[derive(Clone)]
pub(crate) struct LoadedImage {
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
        } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(&b"WEBP"[..]) {
            Image::from_webp(Data::from(data), false)
        } else {
            return Err(PdfError::UnsupportedImage);
        }
        .map_err(PdfError::InvalidImage)?;

        Ok(Self { image, orientation })
    }
}

fn is_jpeg(data: &[u8]) -> bool {
    data.starts_with(&[0xFF, 0xD8, 0xFF])
}

// ─── EXIF orientation ────────────────────────────────────────────────────────

/// The EXIF orientation (1–8) stored in a JPEG's APP1 segment, or 1 when there
/// is none or it can't be read. Phones save photos in sensor orientation and
/// set this tag instead of rotating the pixels.
pub(crate) fn jpeg_orientation(data: &[u8]) -> u8 {
    let mut i = 2;
    // A segment: 0xFF, its marker, then its length in two bytes.
    while let Some(&[0xFF, marker, high, low]) = data.get(i..i + 4) {
        if marker == 0xFF {
            i += 1; // fill byte
            continue;
        }
        if marker == 0xDA || marker == 0xD9 {
            break; // start of scan / end of image: no more metadata
        }
        let len = usize::from(u16::from_be_bytes([high, low]));
        if marker == 0xE1
            && let Some(segment) = data.get(i + 4..i + 2 + len)
            && let Some(tiff) = segment.strip_prefix(b"Exif\0\0")
        {
            return tiff_orientation(tiff).unwrap_or(1);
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
    // Offsets come from the file, so every sum is checked: on wasm32 `usize`
    // has 32 bits and an offset near the top would wrap around.
    let u16_at = |at: usize| -> Option<u16> {
        let b: [u8; 2] = tiff.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if little_endian { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
    };
    let u32_at = |at: usize| -> Option<u32> {
        let b: [u8; 4] = tiff.get(at..at.checked_add(4)?)?.try_into().ok()?;
        Some(if little_endian { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    };

    let ifd = usize::try_from(u32_at(4)?).ok()?;
    let entries = usize::from(u16_at(ifd)?);
    for k in 0..entries {
        let entry = ifd.checked_add(2 + k * 12)?;
        if u16_at(entry)? == 0x0112 {
            let value = u16_at(entry.checked_add(8)?)?;
            return (1..=8).contains(&value).then_some(value as u8);
        }
    }
    None
}

/// How to draw an image stored with EXIF `orientation` so it shows upright in a
/// `w`×`h` box at the origin: the size to draw the stored pixels at (swapped for
/// the 90° orientations) and the transform from stored to displayed space.
pub(crate) fn orientation_transform(orientation: u8, w: f32, h: f32) -> ((f32, f32), Transform) {
    // `Transform::from_row(sx, ky, kx, sy, tx, ty)` maps a stored point (u, v)
    // to x = sx·u + kx·v + tx, y = ky·u + sy·v + ty (y grows downward).
    match orientation {
        2 => ((w, h), Transform::from_row(-1.0, 0.0, 0.0, 1.0, w, 0.0)), // mirrored
        3 => ((w, h), Transform::from_row(-1.0, 0.0, 0.0, -1.0, w, h)),  // 180°
        4 => ((w, h), Transform::from_row(1.0, 0.0, 0.0, -1.0, 0.0, h)), // flipped
        5 => ((h, w), Transform::from_row(0.0, 1.0, 1.0, 0.0, 0.0, 0.0)), // transposed
        6 => ((h, w), Transform::from_row(0.0, 1.0, -1.0, 0.0, w, 0.0)), // 90° clockwise
        7 => ((h, w), Transform::from_row(0.0, -1.0, -1.0, 0.0, w, h)),  // transversed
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
        let value =
            if little_endian { orientation.to_le_bytes() } else { orientation.to_be_bytes() };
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
    fn offsets_past_the_end_are_ignored() {
        let mut tiff = vec![b'I', b'I', 0x2A, 0];
        tiff.extend_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(tiff_orientation(&tiff), None);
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
            mapped.sort_unstable();
            assert_eq!(
                mapped,
                vec![(0, 0), (0, 200), (300, 0), (300, 200)],
                "orientation {orientation}"
            );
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
