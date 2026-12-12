//! Text shaping, cached by word.
//!
//! Krilla's `Surface::draw_text()` shapes through its internal `naive_shape()`,
//! which parses the font on every call. We shape here instead, with the same
//! logic, and hand the glyphs to `Surface::draw_glyphs()`.
//!
//! Shaping is the most expensive part of drawing a page, and real text repeats
//! the same few words constantly. So plain Latin lines are shaped word by word
//! through a per-font cache. Kerning across a space can't be cached with either
//! word, so each pair of glyphs that meet across a space caches its own
//! adjustment, and the result is the same as shaping the whole line. The pair
//! is the glyphs the words really end and begin with, not their characters: a
//! word starting with "fi" begins with a ligature. Anything else (other
//! scripts, right-to-left text, repeated spaces) is shaped as a whole line.
//!
//! A miss costs more than whole-line shaping, so text that never repeats (IDs,
//! hashes) would pay for nothing. The cache watches its hit rate and steps aside
//! for a while when it isn't helping.
//!
//! Layout measures through the same cache (`ShapeCache::measure` for words,
//! `ShapeCache::gap` for the spaces between them), so a line is as wide when
//! measured as when drawn, and measuring warms the cache for drawing.

use krilla::text::{GlyphId, KrillaGlyph};
use rustybuzz::{Direction, Face, UnicodeBuffer, script};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

/// Cached words per font. Past this the cache starts over: a miss only costs a
/// reshape, and this keeps a long-running server's memory bounded.
const MAX_WORDS: usize = 32_768;

/// Longer strings are rarely repeated words, so they aren't worth keeping.
const MAX_WORD_BYTES: usize = 40;

/// Word lookups between two looks at the hit rate.
const SAMPLE_WORDS: u32 = 4096;

/// Below this share of hits, the word path is slower than whole lines.
const MIN_HIT_RATE: f32 = 0.3;

/// Lines shaped whole before trying the cache again.
const BYPASS_LINES: u32 = 1024;

/// Cached junctions per font. Past this the cache starts over, like words.
const MAX_JUNCTIONS: usize = 65_536;

/// What `Measured` reports as the edge of a text that shaped to no glyphs.
const NO_GLYPH: f32 = -1.0;

/// Combining marks and every script needing contextual shaping start here.
const FIRST_COMPLEX_CHAR: char = '\u{0300}';

/// A shaped glyph, with advances and offsets in ems and its text range relative
/// to the string that was shaped.
#[derive(Clone, Copy)]
struct Glyph {
    id: u32,
    x_advance: f32,
    x_offset: f32,
    y_offset: f32,
    y_advance: f32,
    start: u32,
    end: u32,
}

/// What a space between two glyphs changes.
#[derive(Clone, Copy)]
struct Junction {
    /// Added to the advance of the glyph before the space.
    left_kerning: f32,
    space: Glyph,
}

/// A text as layout needs it: its width in ems, and the glyphs it begins and
/// ends with, which decide the width of a space next to it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Measured {
    pub width: f32,
    /// Glyph ids, or `NO_GLYPH`. A glyph id fits an `f32` exactly.
    pub first: f32,
    pub last: f32,
}

/// Shaped words and junctions of one font. Junctions are keyed by the ids of
/// the two glyphs around the space. One that can't be cached is remembered as
/// `None`, so it isn't shaped again on every line.
#[derive(Default)]
pub struct ShapeCache {
    words: RefCell<HashMap<Box<str>, Rc<[Glyph]>>>,
    junctions: RefCell<HashMap<(u32, u32), Option<Junction>>>,
    lookups: Cell<u32>,
    hits: Cell<u32>,
    bypass: Cell<u32>,
}

// ─── Shaping ─────────────────────────────────────────────────────────────────

/// Run rustybuzz. `latin` fixes the segment's script instead of guessing it, so
/// a word of digits shapes as it would inside a Latin line.
fn shape_string(face: &Face, units_per_em: f32, text: &str, latin: bool) -> Vec<Glyph> {
    let mut buffer = UnicodeBuffer::new();
    buffer.push_str(text);
    if latin {
        buffer.set_script(script::LATIN);
        buffer.set_direction(Direction::LeftToRight);
    }
    buffer.guess_segment_properties();
    let direction = buffer.direction();
    let ltr = direction == Direction::LeftToRight || direction == Direction::TopToBottom;

    let output = rustybuzz::shape(face, &[], buffer);
    let positions = output.glyph_positions();
    let infos = output.glyph_infos();

    let mut glyphs = Vec::with_capacity(output.len());
    for (i, (info, position)) in infos.iter().zip(positions).enumerate() {
        // The glyph's text range ends where the next cluster starts: the next
        // glyph in visual order for LTR, the previous one for RTL.
        let other = |candidate: &&rustybuzz::GlyphInfo| candidate.cluster != info.cluster;
        let next_cluster = if ltr {
            infos.iter().skip(i + 1).find(other)
        } else {
            infos.iter().take(i).rev().find(other)
        };

        glyphs.push(Glyph {
            id: info.glyph_id,
            x_advance: position.x_advance as f32 / units_per_em,
            x_offset: position.x_offset as f32 / units_per_em,
            y_offset: position.y_offset as f32 / units_per_em,
            y_advance: position.y_advance as f32 / units_per_em,
            start: info.cluster,
            end: next_cluster.map_or(text.len() as u32, |next| next.cluster),
        });
    }
    glyphs
}

/// Characters whose shaping never depends on what surrounds the word.
fn is_simple(character: char) -> bool {
    character < FIRST_COMPLEX_CHAR && !character.is_control()
}

/// Whether `text` is shaped as Latin whatever it sits in. Digits and
/// punctuation have no script of their own, so on its own "1,234.56" would be
/// shaped under the font's default script, and inside a sentence under Latin.
/// A font may kern the two differently, and layout measures a word without
/// knowing its line. Fixing the script for all such text keeps both equal.
fn is_latin(text: &str) -> bool {
    text.chars().all(is_simple)
}

/// Whether a line can be shaped word by word: Latin text, single spaces.
fn is_cacheable(text: &str) -> bool {
    let mut has_letter = false;
    let mut after_space = true;
    for character in text.chars() {
        if !is_simple(character) {
            return false;
        }
        if character == ' ' && after_space {
            return false;
        }
        after_space = character == ' ';
        has_letter |= character.is_alphabetic();
    }
    has_letter && !after_space
}

impl ShapeCache {
    /// Record a lookup, and at the end of each sample decide whether to bypass.
    fn record(&self, hit: bool) {
        self.lookups.set(self.lookups.get() + 1);
        self.hits.set(self.hits.get() + u32::from(hit));
        if self.lookups.get() >= SAMPLE_WORDS {
            if (self.hits.get() as f32) < SAMPLE_WORDS as f32 * MIN_HIT_RATE {
                self.bypass.set(BYPASS_LINES);
            }
            self.lookups.set(0);
            self.hits.set(0);
        }
    }

    /// Whether this line should try the cache.
    fn is_useful(&self) -> bool {
        let bypass = self.bypass.get();
        self.bypass.set(bypass.saturating_sub(1));
        bypass == 0
    }

    /// A word for drawing, counted toward the hit rate.
    fn word(&self, face: &Face, units_per_em: f32, word: &str) -> Rc<[Glyph]> {
        let (glyphs, hit) = self.lookup(face, units_per_em, word);
        self.record(hit);
        glyphs
    }

    /// A word from the cache, shaped and stored on a miss, and whether it was
    /// a hit.
    fn lookup(&self, face: &Face, units_per_em: f32, word: &str) -> (Rc<[Glyph]>, bool) {
        if let Some(glyphs) = self.words.borrow().get(word) {
            return (glyphs.clone(), true);
        }
        let glyphs: Rc<[Glyph]> = shape_string(face, units_per_em, word, true).into();
        if word.len() <= MAX_WORD_BYTES {
            let mut words = self.words.borrow_mut();
            if words.len() >= MAX_WORDS {
                words.clear();
            }
            words.insert(word.into(), glyphs.clone());
        }
        (glyphs, false)
    }

    /// What the space between two words does, given the glyph `left_word`
    /// ends with and the one `right_word` begins with (both as shaped inside
    /// their words, with text ranges relative to them).
    fn junction(
        &self,
        face: &Face,
        units_per_em: f32,
        (left_word, left): (&str, &Glyph),
        (right_word, right): (&str, &Glyph),
    ) -> Option<Junction> {
        let key = (left.id, right.id);
        if let Some(junction) = self.junctions.borrow().get(&key) {
            return *junction;
        }
        // The text each edge glyph stands for: one character, or several for
        // a ligature.
        let junction = cluster(left_word, left)
            .zip(cluster(right_word, right))
            .and_then(|(before, after)| measure_junction(face, units_per_em, before, after, key));

        let mut junctions = self.junctions.borrow_mut();
        if junctions.len() >= MAX_JUNCTIONS {
            junctions.clear();
        }
        junctions.insert(key, junction);
        junction
    }

    /// Shape a cacheable line word by word. `None` when a junction is too
    /// unusual to cache, which sends the line down the whole-line path.
    fn line(&self, face: &Face, units_per_em: f32, text: &str) -> Option<Vec<Glyph>> {
        let mut glyphs: Vec<Glyph> = Vec::with_capacity(text.len());
        let mut offset = 0u32;
        // The word before, and the glyph it ends with.
        let mut previous: Option<(&str, Glyph)> = None;

        for word in text.split(' ') {
            let shaped = self.word(face, units_per_em, word);
            if let Some((left_word, left)) = previous {
                let junction =
                    self.junction(face, units_per_em, (left_word, &left), (word, shaped.first()?))?;
                glyphs.last_mut()?.x_advance += junction.left_kerning;
                glyphs.push(Glyph { start: offset - 1, end: offset, ..junction.space });
            }
            for glyph in shaped.iter() {
                glyphs.push(Glyph {
                    start: glyph.start + offset,
                    end: glyph.end + offset,
                    ..*glyph
                });
            }
            offset += word.len() as u32 + 1;
            previous = Some((word, *shaped.last()?));
        }
        Some(glyphs)
    }

    /// `text` shaped exactly as drawing it on its own shapes it: kerning and
    /// ligatures included. Plain words go through the word cache without
    /// counting toward its hit rate: layout measures each word once, and
    /// drawing then finds it there.
    fn glyphs(&self, face: &Face, units_per_em: f32, text: &str) -> Rc<[Glyph]> {
        if is_plain_word(text) {
            self.lookup(face, units_per_em, text).0
        } else {
            shape_string(face, units_per_em, text, is_latin(text)).into()
        }
    }

    /// The width of `text` in ems and the glyphs at its two ends.
    pub(crate) fn measure(&self, face: &Face, units_per_em: f32, text: &str) -> Measured {
        let glyphs = self.glyphs(face, units_per_em, text);
        // In reading order, whichever way the glyphs were laid out.
        let edge = |glyph: Option<&Glyph>| glyph.map_or(NO_GLYPH, |glyph| glyph.id as f32);
        Measured {
            width: advance(&glyphs),
            first: edge(glyphs.iter().min_by_key(|glyph| glyph.start)),
            last: edge(glyphs.iter().max_by_key(|glyph| glyph.start)),
        }
    }

    /// The width of `text` in ems.
    #[cfg(test)]
    fn width(&self, face: &Face, units_per_em: f32, text: &str) -> f32 {
        self.measure(face, units_per_em, text).width
    }

    /// The width in ems of the space between `left` and `right` when the two
    /// are drawn in one string: the space itself, plus whatever kerning it
    /// gets from the glyphs on either side. Between plain words this is the
    /// same junction drawing uses. Otherwise the pair is shaped together and
    /// the gap is what the two words alone don't account for.
    pub(crate) fn gap(&self, face: &Face, units_per_em: f32, left: &str, right: &str) -> f32 {
        if is_plain_word(left) && is_plain_word(right) {
            let before = self.lookup(face, units_per_em, left).0;
            let after = self.lookup(face, units_per_em, right).0;
            if let (Some(last), Some(first)) = (before.last(), after.first())
                && let Some(junction) =
                    self.junction(face, units_per_em, (left, last), (right, first))
            {
                return junction.left_kerning + junction.space.x_advance;
            }
        }
        let pair = format!("{left} {right}");
        advance(&shape_string(face, units_per_em, &pair, is_latin(&pair)))
            - advance(&self.glyphs(face, units_per_em, left))
            - advance(&self.glyphs(face, units_per_em, right))
    }
}

fn advance(glyphs: &[Glyph]) -> f32 {
    glyphs.iter().map(|glyph| glyph.x_advance).sum()
}

/// A single word the cache can hold: Latin, with no space in it.
fn is_plain_word(text: &str) -> bool {
    !text.is_empty() && !text.contains(' ') && is_latin(text)
}

/// The part of `word` that `glyph` stands for.
fn cluster<'a>(word: &'a str, glyph: &Glyph) -> Option<&'a str> {
    word.get(glyph.start as usize..glyph.end as usize)
}

/// What a space between the texts `left` and `right` changes, where each is
/// the text behind one glyph at a word's edge and `ids` are those glyphs.
/// `None` when the three don't shape as one glyph each, when either text
/// shaped alone isn't the glyph the word really has there (it depends on the
/// rest of the word), or when a neighbor's glyph changes next to a space (a
/// contextual alternate, say): those lines are shaped whole.
fn measure_junction(
    face: &Face,
    units_per_em: f32,
    left: &str,
    right: &str,
    ids: (u32, u32),
) -> Option<Junction> {
    let alone = |text: &str| shape_string(face, units_per_em, text, true);
    let shaped = shape_string(face, units_per_em, &format!("{left} {right}"), true);
    let (left_alone, right_alone) = (alone(left), alone(right));
    let [first, space, last] = shaped.as_slice() else { return None };
    let [first_alone] = left_alone.as_slice() else { return None };
    let [last_alone] = right_alone.as_slice() else { return None };
    if (first_alone.id, last_alone.id) != ids {
        return None;
    }

    let last_unchanged = last.id == last_alone.id
        && last.x_advance == last_alone.x_advance
        && last.x_offset == last_alone.x_offset
        && last.y_offset == last_alone.y_offset;
    (first.id == first_alone.id && last_unchanged).then_some(Junction {
        left_kerning: first.x_advance - first_alone.x_advance,
        space: *space,
    })
}

/// Shape `text`, in the direction rustybuzz guesses from the text itself
/// (Krilla's `TextDirection::Auto`). Advances and offsets are in ems, as
/// `KrillaGlyph` expects.
pub(crate) fn shape(
    face: &Face,
    units_per_em: f32,
    cache: &ShapeCache,
    text: &str,
) -> Vec<KrillaGlyph> {
    (is_cacheable(text) && cache.is_useful())
        .then(|| cache.line(face, units_per_em, text))
        .flatten()
        .unwrap_or_else(|| shape_string(face, units_per_em, text, is_latin(text)))
        .iter()
        .map(|glyph| {
            KrillaGlyph::new(
                GlyphId::new(glyph.id),
                glyph.x_advance,
                glyph.x_offset,
                glyph.y_offset,
                glyph.y_advance,
                glyph.start as usize..glyph.end as usize,
                None,
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SANS: &[u8] =
        include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationSans-Regular.ttf");
    const BOLD: &[u8] =
        include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationSans-Bold.ttf");
    const MONO: &[u8] =
        include_bytes!("../../fonts/liberation-fonts-ttf-2.1.5/LiberationMono-Regular.ttf");

    fn units(face: &Face) -> f32 {
        face.units_per_em() as f32
    }

    fn assert_matches_whole_line(face: &Face, cache: &ShapeCache, text: &str) {
        let upem = units(face);
        let whole = shape_string(face, upem, text, false);
        let cached = cache.line(face, upem, text).expect("line should be cacheable");
        assert_eq!(whole.len(), cached.len(), "{text}");
        for (a, b) in whole.iter().zip(&cached) {
            assert_eq!(a.id, b.id, "{text}");
            assert_eq!((a.start, a.end), (b.start, b.end), "{text}");
            assert!((a.x_advance - b.x_advance).abs() < 1e-6, "{text}: advance");
            assert!((a.x_offset - b.x_offset).abs() < 1e-6, "{text}: offset");
        }
    }

    #[test]
    fn word_by_word_equals_whole_line() {
        let lines = [
            "The quick brown fox jumps over the lazy dog.",
            "AV To. Y A P. T, V; W: \"Yes\" 'A' L T F A",
            "Total: $1,234.56 (19%) - 20 items at 3 for 5",
            "fi fl ffi office affluent fjord",
            "¿Cómo estás? Año, niño, señor. Über Straße, déjà vu.",
            "A. B, C; 1 2 3 x 4",
            "Hello 123 456 World",
        ];
        for font in [SANS, BOLD, MONO] {
            let face = Face::from_slice(font, 0).unwrap();
            let cache = ShapeCache::default();
            // Twice: the second pass runs entirely from the cache.
            for _ in 0..2 {
                for line in lines {
                    assert_matches_whole_line(&face, &cache, line);
                }
            }
        }
    }

    /// What layout computes for a line: each word on its own, plus the gap
    /// between each two neighbors.
    fn layout_width(face: &Face, cache: &ShapeCache, text: &str) -> f32 {
        let upem = units(face);
        let words: Vec<&str> = text.split(' ').collect();
        let gaps: f32 = words.windows(2).map(|pair| cache.gap(face, upem, pair[0], pair[1])).sum();
        words.iter().map(|word| cache.width(face, upem, word)).sum::<f32>() + gaps
    }

    #[test]
    fn a_junction_is_found_by_the_glyphs_at_the_words_edges() {
        let face = Face::from_slice(SANS, 0).unwrap();
        let cache = ShapeCache::default();
        let upem = units(&face);
        let glyph = |text: &str| shape_string(&face, upem, text, true)[0];
        let (a, v) = (glyph("A"), glyph("V"));

        // Whatever words they come from, the same two glyphs share a junction.
        let first = cache.junction(&face, upem, ("A", &a), ("V", &v)).unwrap();
        assert_eq!(cache.junctions.borrow().len(), 1);
        let again = cache.junction(&face, upem, ("A", &a), ("V", &v)).unwrap();
        assert_eq!(first.left_kerning, again.left_kerning);
        assert_eq!(cache.junctions.borrow().len(), 1);

        // A glyph that its own text doesn't shape to (here a made-up id, as a
        // contextual form inside a word would be) can't use the cached path.
        let odd = Glyph { id: a.id + 1, ..a };
        assert!(cache.junction(&face, upem, ("A", &odd), ("V", &v)).is_none());
    }

    #[test]
    fn a_gap_between_plain_words_is_the_junction_drawing_uses() {
        let face = Face::from_slice(SANS, 0).unwrap();
        let cache = ShapeCache::default();
        let upem = units(&face);
        let pair = cache.width(&face, upem, "TOY AVA");
        let parts = cache.width(&face, upem, "TOY") + cache.width(&face, upem, "AVA");
        assert!((cache.gap(&face, upem, "TOY", "AVA") - (pair - parts)).abs() < 1e-6);
        // Liberation kerns "Y" and "A" against a space: narrower than a plain one.
        assert!(cache.gap(&face, upem, "TOY", "AVA") < cache.width(&face, upem, " "));
    }

    #[test]
    fn measuring_reports_the_glyphs_at_both_ends() {
        let face = Face::from_slice(SANS, 0).unwrap();
        let cache = ShapeCache::default();
        let upem = units(&face);
        let id = |text: &str| shape_string(&face, upem, text, true)[0].id as f32;
        let word = cache.measure(&face, upem, "Tavern");
        assert_eq!((word.first, word.last), (id("T"), id("n")));
        let empty = cache.measure(&face, upem, "");
        assert_eq!((empty.width, empty.first, empty.last), (0.0, NO_GLYPH, NO_GLYPH));
    }

    #[test]
    fn measured_width_equals_drawn_width() {
        let lines = [
            "The quick brown fox jumps over the lazy dog.",
            "AVATAR WAVY TOWER: Yoyo, Tavern, LYNX, Wolf. To Va We Yo",
            "A TYPE OF WAY. A VALLEY A TOWN Y A T A V",
            "office affluent difficult fjord fifty flows",
            "Hello \u{05e9}\u{05dc}\u{05d5}\u{05dd} world",
            // No letters: not cacheable, so these are drawn as whole lines.
            "1,234.56 (19%) 2026-11-10",
            "$1,117.47",
            "11 17 71 74",
        ];
        for font in [SANS, BOLD, MONO] {
            let face = Face::from_slice(font, 0).unwrap();
            let cache = ShapeCache::default();
            for line in lines {
                let drawn: f32 =
                    shape(&face, units(&face), &cache, line).iter().map(|g| g.x_advance).sum();
                let measured = layout_width(&face, &cache, line);
                assert!(
                    (drawn - measured).abs() < 1e-4,
                    "{line}: drawn {drawn}, measured {measured}"
                );
            }
        }
    }

    #[test]
    fn kerning_makes_capitals_narrower_than_their_advances() {
        let face = Face::from_slice(SANS, 0).unwrap();
        let cache = ShapeCache::default();
        let upem = units(&face);
        let separate: f32 =
            "AVATAR".chars().map(|c| cache.width(&face, upem, &c.to_string())).sum();
        assert!(cache.width(&face, upem, "AVATAR") < separate - 0.1);
    }

    #[test]
    fn measuring_does_not_count_toward_the_hit_rate() {
        let face = Face::from_slice(SANS, 0).unwrap();
        let cache = ShapeCache::default();
        cache.width(&face, units(&face), "word");
        assert_eq!(cache.lookups.get(), 0);
        assert!(cache.words.borrow().contains_key("word"));
    }

    #[test]
    fn only_plain_latin_lines_are_cached() {
        assert!(is_cacheable("Hello world"));
        assert!(is_cacheable("Año 2026"));
        assert!(!is_cacheable("  indented code"));
        assert!(!is_cacheable("two  spaces"));
        assert!(!is_cacheable("trailing "));
        assert!(!is_cacheable("123 456"));
        assert!(!is_cacheable("שלום world"));
        assert!(!is_cacheable("مرحبا"));
        assert!(!is_cacheable("Привет"));
        assert!(!is_cacheable("e\u{0301}"));
        assert!(!is_cacheable("hi 😀"));
    }

    #[test]
    fn the_word_cache_stays_bounded() {
        let face = Face::from_slice(SANS, 0).unwrap();
        let cache = ShapeCache::default();
        let upem = units(&face);
        for index in 0..MAX_WORDS + 10 {
            cache.word(&face, upem, &format!("w{index}"));
        }
        assert!(cache.words.borrow().len() <= MAX_WORDS);
    }

    #[test]
    fn text_that_never_repeats_turns_the_cache_off_for_a_while() {
        let face = Face::from_slice(SANS, 0).unwrap();
        let cache = ShapeCache::default();
        let upem = units(&face);
        for index in 0..SAMPLE_WORDS {
            assert!(cache.is_useful() || index == 0);
            cache.word(&face, upem, &format!("u{index}"));
        }
        assert!(!cache.is_useful());
        cache.bypass.set(0);
        assert!(cache.is_useful());
    }

    #[test]
    fn repeated_text_keeps_the_cache_on() {
        let face = Face::from_slice(SANS, 0).unwrap();
        let cache = ShapeCache::default();
        let upem = units(&face);
        for index in 0..SAMPLE_WORDS * 3 {
            cache.word(&face, upem, &format!("w{}", index % 50));
        }
        assert!(cache.is_useful());
    }

    #[test]
    fn very_long_words_are_not_kept() {
        let face = Face::from_slice(SANS, 0).unwrap();
        let cache = ShapeCache::default();
        cache.word(&face, units(&face), &"x".repeat(MAX_WORD_BYTES + 1));
        assert!(cache.words.borrow().is_empty());
    }
}
