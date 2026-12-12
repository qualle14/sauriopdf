//! Paths for shapes Krilla has no primitive for: rounded rectangles and
//! circles. Pure geometry, no drawing.

use crate::error::{PdfError, Result};
use krilla::geom::{Path, PathBuilder};

/// Control-point offset, as a fraction of the radius, of the cubic Bézier that
/// best approximates a quarter circle.
const KAPPA: f32 = 0.551_915_02;

/// A rectangle, with its corners rounded by `radius` when it's positive. The
/// radius is clamped to half the shorter side.
pub(crate) fn rect_path(x: f32, y: f32, w: f32, h: f32, radius: f32) -> Result<Path> {
    let mut pb = PathBuilder::new();
    if radius <= 0.0 {
        pb.move_to(x, y);
        pb.line_to(x + w, y);
        pb.line_to(x + w, y + h);
        pb.line_to(x, y + h);
    } else {
        let r = radius.min(w / 2.0).min(h / 2.0);
        let k = r * KAPPA;
        pb.move_to(x + r, y);
        pb.line_to(x + w - r, y);
        pb.cubic_to(x + w - r + k, y, x + w, y + r - k, x + w, y + r);
        pb.line_to(x + w, y + h - r);
        pb.cubic_to(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h);
        pb.line_to(x + r, y + h);
        pb.cubic_to(x + r - k, y + h, x, y + h - r + k, x, y + h - r);
        pb.line_to(x, y + r);
        pb.cubic_to(x, y + r - k, x + r - k, y, x + r, y);
    }
    pb.close();
    pb.finish().ok_or_else(|| invalid("rectangle"))
}

/// A circle, as four cubic Bézier arcs.
pub(crate) fn circle_path(cx: f32, cy: f32, r: f32) -> Result<Path> {
    let k = r * KAPPA;
    let mut pb = PathBuilder::new();
    pb.move_to(cx + r, cy);
    pb.cubic_to(cx + r, cy + k, cx + k, cy + r, cx, cy + r);
    pb.cubic_to(cx - k, cy + r, cx - r, cy + k, cx - r, cy);
    pb.cubic_to(cx - r, cy - k, cx - k, cy - r, cx, cy - r);
    pb.cubic_to(cx + k, cy - r, cx + r, cy - k, cx + r, cy);
    pb.close();
    pb.finish().ok_or_else(|| invalid("circle"))
}

/// A path through `points`, or `None` with fewer than two: a single point
/// draws nothing.
pub(crate) fn polyline_path(points: &[[f32; 2]], closed: bool) -> Result<Option<Path>> {
    let Some(([x, y], rest @ [_, ..])) = points.split_first() else { return Ok(None) };
    let mut pb = PathBuilder::new();
    pb.move_to(*x, *y);
    for [x, y] in rest {
        pb.line_to(*x, *y);
    }
    if closed {
        pb.close();
    }
    pb.finish().map(Some).ok_or_else(|| invalid("path"))
}

/// A straight segment.
pub(crate) fn line_path(x1: f32, y1: f32, x2: f32, y2: f32) -> Result<Path> {
    let mut pb = PathBuilder::new();
    pb.move_to(x1, y1);
    pb.line_to(x2, y2);
    pb.finish().ok_or_else(|| invalid("line"))
}

const fn invalid(shape: &'static str) -> PdfError {
    PdfError::Geometry(shape)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fewer_than_two_points_draw_nothing() {
        assert!(polyline_path(&[], false).unwrap().is_none());
        assert!(polyline_path(&[[1.0, 2.0]], false).unwrap().is_none());
        assert!(polyline_path(&[[1.0, 2.0]], true).unwrap().is_none());
        assert!(polyline_path(&[[0.0, 0.0], [5.0, 5.0]], false).unwrap().is_some());
    }
}
