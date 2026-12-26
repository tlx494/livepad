//! Window maths for the overlay: snapping to work-area edges, aspect-locked
//! sizing, where a new overlay goes, what part of a display's frame to keep.
//! Pure, and all in logical pixels; `to_logical` and `to_physical` are the one
//! place where the system's physical pixels come in (windows.rs).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

pub const fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
    Rect {
        x,
        y,
        width,
        height,
    }
}
pub const fn size(width: f64, height: f64) -> Size {
    Size { width, height }
}

impl Rect {
    pub fn size(self) -> Size {
        size(self.width, self.height)
    }
    pub fn right(self) -> f64 {
        self.x + self.width
    }
    pub fn bottom(self) -> f64 {
        self.y + self.height
    }
    fn at(x: f64, y: f64, s: Size) -> Rect {
        rect(x, y, s.width, s.height)
    }
}

pub const SNAP_PX: f64 = 24.0;
pub const MIN_LONG_SIDE: f64 = 240.0;
pub const DEFAULT_LONG_SIDE: f64 = 480.0;
/// test windows on a screen in use: at most this size, bottom-right corner (common.md, Round 3)
pub const TEST_MAX: Size = size(480.0, 360.0);

/// JavaScript's Math.round, so both shells land on the same pixel.
fn round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// On the end of a move: an edge within `px` of a work-area edge moves onto it.
pub fn snap_to_edges(b: Rect, work: Rect, px: f64) -> Rect {
    let snap = |at: f64, len: f64, lo: f64, hi: f64| {
        if (at - lo).abs() <= px {
            lo
        } else if (at + len - hi).abs() <= px {
            hi - len
        } else {
            at
        }
    };
    Rect {
        x: snap(b.x, b.width, work.x, work.right()),
        y: snap(b.y, b.height, work.y, work.bottom()),
        ..b
    }
}

fn good_aspect(a: f64) -> f64 {
    if a.is_finite() && a > 0.0 {
        a
    } else {
        1.0
    }
}

/// The size closest to the request that keeps `aspect` (width / height): the
/// request projected onto the aspect line, so a corner drag in any direction
/// grows or shrinks smoothly. The long side is at least `min_long` and the
/// window fits inside `max`.
pub fn fit_aspect(req: Size, aspect: f64, max: Size, min_long: f64) -> Size {
    let a = good_aspect(aspect);
    let clean = |v: f64| if v.is_finite() { v.max(0.0) } else { 0.0 };
    // scale s with size (a*s, s): least squares onto the request
    let h = (clean(req.width) * a + clean(req.height)) / (a * a + 1.0);
    let min_h = if a >= 1.0 { min_long / a } else { min_long };
    let max_h = max.height.min(max.width / a);
    let h = h.max(min_h).min(max_h);
    size(round(h * a), round(h))
}

/// `fit_aspect` for a window with an edge of `edge` on every side: the page
/// inside it keeps `aspect`. `req` and `max` are the window's.
pub fn fit_framed(req: Size, aspect: f64, max: Size, min_long: f64, edge: f64) -> Size {
    let e = 2.0 * edge;
    let s = fit_aspect(
        size(req.width - e, req.height - e),
        aspect,
        size(max.width - e, max.height - e),
        min_long,
    );
    size(s.width + e, s.height + e)
}

/// The page inside the window's edge.
pub fn inside(b: Rect, edge: f64) -> Rect {
    rect(
        b.x + edge,
        b.y + edge,
        (b.width - 2.0 * edge).max(0.0),
        (b.height - 2.0 * edge).max(0.0),
    )
}

/// Keep a rectangle inside the work area (moved, not resized, unless it is bigger).
pub fn clamp_into(b: Rect, work: Rect) -> Rect {
    let width = b.width.min(work.width);
    let height = b.height.min(work.height);
    let x = b.x.max(work.x).min(work.right() - width);
    let y = b.y.max(work.y).min(work.bottom() - height);
    rect(x, y, width, height)
}

/// A new overlay: long side DEFAULT_LONG_SIDE at the page's aspect, bottom-right with a margin.
pub fn default_overlay_bounds(aspect: f64, work: Rect, edge: f64) -> Rect {
    let a = good_aspect(aspect);
    let m = SNAP_PX;
    let want = if a >= 1.0 {
        size(DEFAULT_LONG_SIDE, DEFAULT_LONG_SIDE / a)
    } else {
        size(DEFAULT_LONG_SIDE * a, DEFAULT_LONG_SIDE)
    };
    let s = fit_framed(
        size(want.width + 2.0 * edge, want.height + 2.0 * edge),
        a,
        size(work.width - 2.0 * m, work.height - 2.0 * m),
        MIN_LONG_SIDE,
        edge,
    );
    Rect::at(work.right() - s.width - m, work.bottom() - s.height - m, s)
}

/// A test instance's window: no bigger than TEST_MAX, in the bottom-right corner of the work area.
pub fn test_bounds(want: Size, work: Rect, aspect: Option<f64>, edge: f64) -> Rect {
    let mut s = size(
        want.width.min(TEST_MAX.width),
        want.height.min(TEST_MAX.height),
    );
    if let Some(a) = aspect {
        s = fit_framed(s, a, TEST_MAX, 0.0, edge);
    }
    Rect::at(work.right() - s.width, work.bottom() - s.height, s)
}

/// The saved bounds for a display, re-fitted to the page's aspect and kept inside the work area.
pub fn restore_bounds(saved: Option<Rect>, aspect: f64, work: Rect, edge: f64) -> Rect {
    let Some(b) = saved else {
        return default_overlay_bounds(aspect, work, edge);
    };
    clamp_into(
        Rect::at(
            b.x,
            b.y,
            fit_framed(b.size(), aspect, work.size(), MIN_LONG_SIDE, edge),
        ),
        work,
    )
}

/// A rectangle in the overlay's CSS px to physical pixels of its display's frame.
pub fn crop_rect(r: Rect, win: Rect, display: Rect, scale: f64, frame: Size) -> Rect {
    let px = |v: f64, max: f64| round(v * scale).max(0.0).min(max);
    let (ox, oy) = (win.x - display.x, win.y - display.y);
    let (x, y) = (px(ox + r.x, frame.width), px(oy + r.y, frame.height));
    let (x2, y2) = (
        px(ox + r.right(), frame.width),
        px(oy + r.bottom(), frame.height),
    );
    rect(x, y, (x2 - x).max(0.0), (y2 - y).max(0.0))
}

/// Is the pointer over one of the page's clickable rectangles (CSS px in the
/// window), give or take `margin`? The shell asks this while click-through is on.
pub fn over_handle(pointer: (f64, f64), win: Rect, handles: &[Rect], margin: f64) -> bool {
    let (x, y) = (pointer.0 - win.x, pointer.1 - win.y);
    handles.iter().any(|h| {
        h.width > 0.0
            && h.height > 0.0
            && x >= h.x - margin
            && x <= h.right() + margin
            && y >= h.y - margin
            && y <= h.bottom() + margin
    })
}

pub fn contains(r: Rect, p: (f64, f64)) -> bool {
    p.0 >= r.x && p.0 < r.right() && p.1 >= r.y && p.1 < r.bottom()
}

#[cfg(any(windows, test))]
pub fn to_logical(physical: Rect, scale: f64) -> Rect {
    rect(
        physical.x / scale,
        physical.y / scale,
        physical.width / scale,
        physical.height / scale,
    )
}

/// Whole physical pixels, so a window lands where it was put.
#[cfg(any(windows, test))]
pub fn to_physical(logical: Rect, scale: f64) -> Rect {
    rect(
        round(logical.x * scale),
        round(logical.y * scale),
        round(logical.width * scale),
        round(logical.height * scale),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: Rect = rect(0.0, 25.0, 1440.0, 875.0);
    const MAX: Size = size(1440.0, 875.0);

    #[test]
    fn an_edge_goes_round_the_page_and_the_page_keeps_its_shape() {
        let s = fit_framed(size(424.0, 324.0), 4.0 / 3.0, MAX, MIN_LONG_SIDE, 12.0);
        assert_eq!(s, size(424.0, 324.0));
        // as large as the screen: the edge has to fit too
        let big = fit_framed(size(9000.0, 9000.0), 1.0, MAX, MIN_LONG_SIDE, 12.0);
        assert_eq!(big, size(875.0, 875.0));
        assert_eq!(
            inside(rect(10.0, 20.0, 424.0, 324.0), 12.0),
            rect(22.0, 32.0, 400.0, 300.0)
        );
        let t = test_bounds(TEST_MAX, WORK, Some(4.0 / 3.0), 12.0);
        assert!(t.width <= 480.0 && t.height <= 360.0);
    }

    mod snap_to_edges {
        use super::*;
        fn snap(b: Rect, w: Rect) -> Rect {
            super::super::snap_to_edges(b, w, SNAP_PX)
        }
        #[test]
        fn moves_to_the_left_and_top_edges_within_24_px() {
            assert_eq!(
                snap(rect(20.0, 40.0, 300.0, 200.0), WORK),
                rect(0.0, 25.0, 300.0, 200.0)
            );
        }
        #[test]
        fn moves_to_the_right_and_bottom_edges_within_24_px() {
            assert_eq!(
                snap(
                    rect(1440.0 - 300.0 - 24.0, 900.0 - 200.0 - 10.0, 300.0, 200.0),
                    WORK
                ),
                rect(1140.0, 700.0, 300.0, 200.0)
            );
        }
        #[test]
        fn leaves_a_window_further_than_24_px_alone() {
            let b = rect(25.0, 50.0, 300.0, 200.0);
            assert_eq!(snap(b, WORK), b);
        }
        #[test]
        fn snaps_from_outside_the_work_area_too() {
            assert_eq!(snap(rect(-10.0, 30.0, 300.0, 200.0), WORK).x, 0.0);
        }
        #[test]
        fn works_on_a_second_display_with_an_offset() {
            assert_eq!(
                snap(
                    rect(1450.0, -190.0, 400.0, 300.0),
                    rect(1440.0, -200.0, 1920.0, 1080.0)
                ),
                rect(1440.0, -200.0, 400.0, 300.0)
            );
        }
    }

    mod fit_aspect {
        use super::*;
        fn fit(w: f64, h: f64, a: f64) -> Size {
            super::super::fit_aspect(size(w, h), a, MAX, MIN_LONG_SIDE)
        }
        #[test]
        fn keeps_the_aspect_for_any_request() {
            for (w, h) in [(600.0, 300.0), (300.0, 600.0), (500.0, 500.0)] {
                let r = fit(w, h, 4.0 / 3.0);
                assert!((r.width / r.height - 4.0 / 3.0).abs() < 0.01, "{r:?}");
            }
        }
        #[test]
        fn gives_the_request_back_when_it_already_has_the_aspect() {
            assert_eq!(fit(800.0, 600.0, 4.0 / 3.0), size(800.0, 600.0));
        }
        #[test]
        fn holds_a_long_side_of_at_least_240_px() {
            assert_eq!(fit(10.0, 10.0, 4.0 / 3.0), size(240.0, 180.0));
            assert_eq!(fit(10.0, 10.0, 3.0 / 4.0), size(180.0, 240.0));
        }
        #[test]
        fn fits_inside_the_work_area() {
            let r = fit(5000.0, 5000.0, 4.0 / 3.0);
            assert!(r.width <= 1440.0);
            assert_eq!(r.height, 875.0);
        }
        #[test]
        fn treats_a_bad_aspect_as_square() {
            assert_eq!(fit(400.0, 400.0, 0.0), size(400.0, 400.0));
            assert_eq!(fit(400.0, 400.0, f64::NAN), size(400.0, 400.0));
        }
    }

    mod placement {
        use super::*;
        #[test]
        fn puts_a_new_overlay_bottom_right_with_a_margin_long_side_480() {
            assert_eq!(
                default_overlay_bounds(4.0 / 3.0, WORK, 0.0),
                rect(1440.0 - 480.0 - 24.0, 900.0 - 360.0 - 24.0, 480.0, 360.0)
            );
        }
        #[test]
        fn re_fits_saved_bounds_to_the_pages_aspect_and_keeps_them_on_screen() {
            let b = restore_bounds(Some(rect(1300.0, 800.0, 400.0, 300.0)), 1.0, WORK, 0.0);
            assert_eq!(b.width, b.height);
            assert!(b.right() <= 1440.0 && b.bottom() <= 900.0, "{b:?}");
        }
        #[test]
        fn clamp_into_moves_a_window_back_inside() {
            assert_eq!(
                clamp_into(rect(-50.0, 2000.0, 100.0, 100.0), WORK),
                rect(0.0, 800.0, 100.0, 100.0)
            );
        }
        #[test]
        fn a_test_window_is_at_most_480_by_360_in_the_bottom_right_corner() {
            assert_eq!(
                test_bounds(size(1200.0, 820.0), WORK, None, 0.0),
                rect(960.0, 540.0, 480.0, 360.0)
            );
            let portrait = test_bounds(size(480.0, 360.0), WORK, Some(3.0 / 4.0), 0.0);
            assert!(portrait.width <= 480.0 && portrait.height <= 360.0);
            assert_eq!((portrait.right(), portrait.bottom()), (1440.0, 900.0));
        }
    }

    mod crop_rect {
        use super::*;
        #[test]
        fn maps_a_rect_in_the_overlay_to_physical_pixels_of_the_display_frame() {
            let r = super::super::crop_rect(
                rect(10.0, 20.0, 100.0, 50.0),
                rect(200.0, 100.0, 480.0, 360.0),
                rect(0.0, 0.0, 1440.0, 900.0),
                2.0,
                size(2880.0, 1800.0),
            );
            assert_eq!(r, rect(420.0, 240.0, 200.0, 100.0));
        }
        #[test]
        fn uses_display_relative_coordinates_on_a_second_display() {
            let r = super::super::crop_rect(
                rect(0.0, 0.0, 100.0, 100.0),
                rect(1540.0, 100.0, 480.0, 360.0),
                rect(1440.0, 0.0, 1920.0, 1080.0),
                1.5,
                size(2880.0, 1620.0),
            );
            assert_eq!(r, rect(150.0, 150.0, 150.0, 150.0));
        }
        #[test]
        fn clips_to_the_frame() {
            let r = super::super::crop_rect(
                rect(0.0, 0.0, 400.0, 400.0),
                rect(1300.0, 800.0, 480.0, 360.0),
                rect(0.0, 0.0, 1440.0, 900.0),
                1.0,
                size(1440.0, 900.0),
            );
            assert_eq!(r, rect(1300.0, 800.0, 140.0, 100.0));
        }
    }

    /// Tauri reports physical pixels; the same window must come out the same at any scale.
    mod scales {
        use super::*;
        const SCALES: [f64; 3] = [1.0, 1.5, 2.0];
        #[test]
        fn snap_is_24_logical_px_at_every_scale() {
            for s in SCALES {
                let work = to_logical(to_physical(WORK, s), s);
                let near = to_logical(to_physical(rect(20.0, 40.0, 300.0, 200.0), s), s);
                let far = to_logical(to_physical(rect(26.0, 60.0, 300.0, 200.0), s), s);
                assert_eq!(
                    snap_to_edges(near, work, SNAP_PX),
                    rect(0.0, 25.0, 300.0, 200.0).tidy(s),
                    "scale {s}"
                );
                assert_eq!(snap_to_edges(far, work, SNAP_PX), far, "scale {s}");
            }
        }
        #[test]
        fn size_comes_out_the_same_at_every_scale() {
            for s in SCALES {
                let max = to_logical(to_physical(WORK, s), s).size();
                let r = fit_aspect(size(900.0, 200.0), 4.0 / 3.0, max, MIN_LONG_SIDE);
                let p = to_physical(rect(0.0, 0.0, r.width, r.height), s);
                assert_eq!(
                    (p.width, p.height),
                    (round(r.width * s), round(r.height * s))
                );
                assert!((p.width / p.height - 4.0 / 3.0).abs() < 0.01, "scale {s}");
            }
        }
        #[test]
        fn crop_lands_on_the_windows_own_pixels_at_every_scale() {
            let display = rect(0.0, 0.0, 1440.0, 900.0);
            let win = rect(960.0, 540.0, 480.0, 360.0);
            for s in SCALES {
                let frame = size(1440.0 * s, 900.0 * s);
                let from_physical = to_logical(to_physical(win, s), s);
                let c = super::super::crop_rect(
                    rect(0.0, 0.0, 480.0, 360.0),
                    from_physical,
                    display,
                    s,
                    frame,
                );
                assert_eq!(c, to_physical(win, s), "scale {s}");
            }
        }
        #[test]
        fn a_window_put_somewhere_reads_back_within_a_pixel() {
            for s in SCALES {
                let b = rect(333.0, 217.0, 481.0, 361.0);
                let back = to_logical(to_physical(b, s), s);
                for (a, c) in [
                    (b.x, back.x),
                    (b.y, back.y),
                    (b.width, back.width),
                    (b.height, back.height),
                ] {
                    assert!((a - c).abs() <= 0.5, "scale {s}: {a} {c}");
                }
            }
        }
        impl Rect {
            /// what whole physical pixels leave of a logical rectangle
            fn tidy(self, s: f64) -> Rect {
                let t = to_logical(to_physical(self, s), s);
                // the far edge is the work area's, rounded as a position
                Rect {
                    x: to_logical(to_physical(WORK, s), s).x,
                    y: to_logical(to_physical(WORK, s), s).y,
                    ..t
                }
            }
        }
    }

    mod handle {
        use super::*;
        const WIN: Rect = rect(960.0, 540.0, 480.0, 360.0);
        const H: [Rect; 1] = [rect(100.0, 10.0, 200.0, 30.0)];
        #[test]
        fn inside_the_handle_and_its_4_px_margin() {
            assert!(over_handle((1100.0, 560.0), WIN, &H, 4.0));
            assert!(over_handle((1056.5, 546.5), WIN, &H, 4.0));
            assert!(over_handle((1264.0, 584.0), WIN, &H, 4.0));
        }
        #[test]
        fn outside_it_clicks_pass() {
            assert!(!over_handle((1055.0, 560.0), WIN, &H, 4.0));
            assert!(!over_handle((1100.0, 585.0), WIN, &H, 4.0));
            assert!(!over_handle((100.0, 10.0), WIN, &H, 4.0));
        }
        #[test]
        fn no_rectangle_or_an_empty_one_never_hits() {
            assert!(!over_handle((1100.0, 560.0), WIN, &[], 4.0));
            assert!(!over_handle(
                (960.0, 540.0),
                WIN,
                &[rect(0.0, 0.0, 0.0, 0.0)],
                4.0
            ));
        }
        #[test]
        fn follows_the_window() {
            let moved = rect(0.0, 25.0, 480.0, 360.0);
            assert!(over_handle((150.0, 45.0), moved, &H, 4.0));
        }
    }
}
