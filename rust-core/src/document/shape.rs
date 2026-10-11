//! Text shaping with a font face that's parsed once and reused.
//!
//! Krilla's `Surface::draw_text()` shapes through its internal `naive_shape()`,
//! which calls `rustybuzz::Face::from_slice()` on every single call — about as
//! expensive as the shaping itself (~12µs vs ~19µs per line, measured
//! natively). A document draws thousands of wrapped lines in a handful of
//! fonts, so we keep one parsed `Face` per font and shape here instead, then
//! hand the glyphs to `Surface::draw_glyphs()`. The shaping logic mirrors
//! Krilla 0.8's `naive_shape()`, so the output PDF is unchanged.

use krilla::text::{GlyphId, KrillaGlyph};
use rustybuzz::{Direction, Face, UnicodeBuffer};

/// Shape `text` with `face`, in the direction rustybuzz guesses from the text
/// itself (Krilla's `TextDirection::Auto`). Advances and offsets come out in
/// units of em, as `KrillaGlyph` expects.
pub(super) fn shape(face: &Face, units_per_em: f32, text: &str) -> Vec<KrillaGlyph> {
    let mut buffer = UnicodeBuffer::new();
    buffer.push_str(text);
    buffer.guess_segment_properties();
    let dir = buffer.direction();

    let output = rustybuzz::shape(face, &[], buffer);
    let positions = output.glyph_positions();
    let infos = output.glyph_infos();

    let mut glyphs = Vec::with_capacity(output.len());
    for i in 0..output.len() {
        let pos = positions[i];
        let start = infos[i].cluster as usize;

        // The glyph's text range ends where the next cluster starts — the next
        // glyph in visual order for LTR, the previous one for RTL.
        let ltr = dir == Direction::LeftToRight || dir == Direction::TopToBottom;
        let next_cluster = if ltr {
            infos[i + 1..].iter().find(|info| info.cluster != infos[i].cluster)
        } else {
            infos[..i].iter().rev().find(|info| info.cluster != infos[i].cluster)
        };
        let end = next_cluster.map_or(text.len(), |info| info.cluster as usize);

        glyphs.push(KrillaGlyph::new(
            GlyphId::new(infos[i].glyph_id),
            pos.x_advance as f32 / units_per_em,
            pos.x_offset as f32 / units_per_em,
            pos.y_offset as f32 / units_per_em,
            pos.y_advance as f32 / units_per_em,
            start..end,
            None,
        ));
    }
    glyphs
}
