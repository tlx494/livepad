//! The way between the page's place in the main window and the pop out: where
//! the picture of the page starts and ends, and who has to be ready before it
//! gives way to the real thing. Pure; `mac_flight.rs` draws it.

use crate::geometry::{rect, Rect};
use serde::Deserialize;

/// docs/design-native.md, Motion: one curve, and a way that is short enough to be pressed again
pub const TRAVEL_S: f64 = 0.35;
pub const FADE_S: f64 = 0.15;
/// the real window comes through under the picture
pub const HAND_OVER_S: f64 = 0.12;
/// the corner of the page inside the overlay's edge (`--ov-inner` in web/src/overlay.css)
pub const PAGE_RADIUS: f64 = 10.0;
/// round the picture
pub const SHADOW_ROOM: f64 = 48.0;

/// What a window's page answers (web/src/host/host.ts, `PagePicture`).
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Picture {
    pub rect: Rect,
    pub part: Rect,
    /// a data: address
    pub image: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    Out,
    In,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    pub rect: Rect,
    pub radius: f64,
    pub opacity: f64,
}

/// The two ends, on the screen in logical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Route {
    pub main: Pose,
    pub overlay: Pose,
    pub secs: f64,
}

/// What the picture shows of a page that lies at `page`.
pub fn part_of(page: Rect, part: Rect) -> Rect {
    rect(
        page.x + part.x * page.width,
        page.y + part.y * page.height,
        part.width * page.width,
        part.height * page.height,
    )
}

/// `main`: the page's place in the main window, when that can be seen. Without
/// it the picture comes and goes where the overlay is; with `still` (Reduce
/// Motion) it only fades.
pub fn route(main: Option<Rect>, overlay_page: Rect, part: Rect, still: bool) -> Route {
    let there = part_of(overlay_page, part);
    let whole = part.width > 0.999 && part.height > 0.999;
    let overlay = Pose {
        rect: there,
        radius: if whole { PAGE_RADIUS } else { 0.0 },
        opacity: 1.0,
    };
    let main = match main {
        Some(page) if !still => Pose {
            rect: part_of(page, part),
            radius: 0.0,
            opacity: 1.0,
        },
        _ => {
            let k = if still { 0.0 } else { 0.05 };
            Pose {
                rect: rect(
                    there.x + there.width * k,
                    there.y + there.height * k,
                    there.width * (1.0 - 2.0 * k),
                    there.height * (1.0 - 2.0 * k),
                ),
                opacity: 0.0,
                ..overlay
            }
        }
    };
    Route {
        main,
        overlay,
        secs: if still { FADE_S } else { TRAVEL_S },
    }
}

impl Route {
    /// first and last pose of a whole way
    pub fn ends(&self, way: Way) -> (Pose, Pose) {
        match way {
            Way::Out => (self.main, self.overlay),
            Way::In => (self.overlay, self.main),
        }
    }
    /// turned round after `gone` seconds: as long back as it was out, but never a jump
    pub fn back_s(&self, gone: f64) -> f64 {
        gone.clamp(self.secs * 0.4, self.secs)
    }
}

/// The window the picture moves in: both ends and room for its shadow. `clip`: a test window's share of the screen.
pub fn area(a: Rect, b: Rect, clip: Option<Rect>) -> Rect {
    let (l, t) = (a.x.min(b.x) - SHADOW_ROOM, a.y.min(b.y) - SHADOW_ROOM);
    let r = (a.x + a.width).max(b.x + b.width) + SHADOW_ROOM;
    let m = (a.y + a.height).max(b.y + b.height) + SHADOW_ROOM;
    let (l, t, r, m) = match clip {
        None => (l, t, r, m),
        Some(c) => (
            l.max(c.x),
            t.max(c.y),
            r.min(c.x + c.width),
            m.min(c.y + c.height),
        ),
    };
    rect(l, t, (r - l).max(1.0), (m - t).max(1.0))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    Wait,
    /// back in the main window: close the overlay, and the main page draws itself
    Home,
    /// what is under the picture is drawn: take the picture away
    Done(Way),
}

#[derive(Clone, Copy, Debug)]
pub struct Flight {
    way: Way,
    landed: bool,
    overlay_drawn: bool,
}

impl Flight {
    pub fn new(way: Way) -> Flight {
        Flight {
            way,
            landed: false,
            // a pop in starts from a page that is there
            overlay_drawn: way == Way::In,
        }
    }
    pub fn way(&self) -> Way {
        self.way
    }
    /// Pressed again. None once the overlay is closed: there is nothing to go back to.
    pub fn turn(&mut self) -> Option<Way> {
        if self.way == Way::In && self.landed {
            return None;
        }
        self.landed = false;
        self.way = match self.way {
            Way::Out => Way::In,
            Way::In => Way::Out,
        };
        Some(self.way)
    }
    pub fn land(&mut self) -> Next {
        self.landed = true;
        match self.way {
            Way::In => Next::Home,
            Way::Out if self.overlay_drawn => Next::Done(Way::Out),
            Way::Out => Next::Wait,
        }
    }
    pub fn overlay_drawn(&mut self) -> Next {
        self.overlay_drawn = true;
        if self.way == Way::Out && self.landed {
            Next::Done(Way::Out)
        } else {
            Next::Wait
        }
    }
    pub fn main_drawn(&self) -> Next {
        if self.way == Way::In && self.landed {
            Next::Done(Way::In)
        } else {
            Next::Wait
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHOLE: Rect = rect(0.0, 0.0, 1.0, 1.0);
    const MAIN: Rect = rect(100.0, 100.0, 600.0, 450.0);
    const OVER: Rect = rect(900.0, 500.0, 480.0, 360.0);

    #[test]
    fn it_lifts_off_the_page_and_lands_on_the_page() {
        let r = route(Some(MAIN), OVER, WHOLE, false);
        let (from, to) = r.ends(Way::Out);
        assert_eq!(
            (from.rect, from.radius, from.opacity),
            (MAIN, 0.0, 1.0),
            "exactly where the page is"
        );
        assert_eq!((to.rect, to.radius), (OVER, PAGE_RADIUS));
        assert_eq!(r.ends(Way::In), (to, from));
        assert_eq!(r.secs, TRAVEL_S);
    }
    #[test]
    fn a_page_he_has_zoomed_into_travels_as_the_part_that_shows() {
        let part = rect(0.25, 0.5, 0.5, 0.25);
        let r = route(Some(MAIN), OVER, part, false);
        assert_eq!(r.main.rect, rect(250.0, 325.0, 300.0, 112.5));
        assert_eq!(r.overlay.rect, rect(1020.0, 680.0, 240.0, 90.0));
        assert_eq!(r.overlay.radius, 0.0, "a piece of the page has no corners");
    }
    #[test]
    fn without_a_main_window_to_see_it_comes_up_in_place() {
        let r = route(None, OVER, WHOLE, false);
        assert_eq!((r.main.opacity, r.overlay.opacity), (0.0, 1.0));
        assert!((r.main.rect.width - 432.0).abs() < 1e-9);
        let centre = |p: Rect| (p.x + p.width / 2.0, p.y + p.height / 2.0);
        assert_eq!(centre(r.main.rect), centre(r.overlay.rect));
    }
    #[test]
    fn the_window_it_moves_in_holds_both_ends_and_a_test_one_stays_small() {
        let a = area(MAIN, OVER, None);
        assert_eq!(a, rect(52.0, 52.0, 1376.0, 856.0));
        let clip = rect(1000.0, 600.0, 480.0, 360.0);
        assert_eq!(
            area(MAIN, OVER, Some(clip)),
            rect(1000.0, 600.0, 428.0, 308.0)
        );
    }
    #[test]
    fn reduce_motion_moves_nothing() {
        for main in [Some(MAIN), None] {
            let r = route(main, OVER, WHOLE, true);
            assert_eq!(r.main.rect, r.overlay.rect);
            assert_eq!((r.main.opacity, r.secs), (0.0, FADE_S));
        }
    }
    #[test]
    fn the_picture_stays_until_the_overlay_has_drawn() {
        let mut f = Flight::new(Way::Out);
        assert_eq!(f.land(), Next::Wait);
        assert_eq!(f.overlay_drawn(), Next::Done(Way::Out));
        let mut early = Flight::new(Way::Out);
        assert_eq!(early.overlay_drawn(), Next::Wait);
        assert_eq!(early.land(), Next::Done(Way::Out));
    }
    #[test]
    fn home_again_the_main_page_draws_before_the_picture_goes() {
        let mut f = Flight::new(Way::In);
        assert_eq!(f.main_drawn(), Next::Wait, "still on its way");
        assert_eq!(f.land(), Next::Home);
        assert_eq!(f.main_drawn(), Next::Done(Way::In));
    }
    #[test]
    fn pressed_again_it_turns_round_as_often_as_he_likes() {
        let mut f = Flight::new(Way::Out);
        assert_eq!(f.turn(), Some(Way::In));
        assert_eq!(f.turn(), Some(Way::Out));
        assert_eq!(f.overlay_drawn(), Next::Wait);
        assert_eq!(f.turn(), Some(Way::In));
        assert_eq!(f.land(), Next::Home);
        assert_eq!(f.turn(), None, "the overlay is closed by now");
        let mut back = Flight::new(Way::In);
        assert_eq!(back.turn(), Some(Way::Out));
        assert_eq!(back.land(), Next::Done(Way::Out), "it was drawn all along");
    }
    #[test]
    fn landed_but_not_drawn_it_can_still_turn_round() {
        let mut f = Flight::new(Way::Out);
        f.land();
        assert_eq!(f.turn(), Some(Way::In));
        assert_eq!(f.overlay_drawn(), Next::Wait);
    }
    #[test]
    fn the_way_back_is_as_long_as_the_way_out() {
        let r = route(Some(MAIN), OVER, WHOLE, false);
        assert_eq!(r.back_s(0.2), 0.2);
        assert_eq!(r.back_s(0.01), TRAVEL_S * 0.4);
        assert_eq!(r.back_s(9.0), TRAVEL_S);
    }
    #[test]
    fn the_pages_answer_is_read_as_it_is_sent() {
        let p: Picture = serde_json::from_str(r#"{"rect":{"x":1,"y":2,"width":3,"height":4},"part":{"x":0,"y":0,"width":1,"height":1},"image":"data:,"}"#).unwrap();
        assert_eq!((p.rect, p.part), (rect(1.0, 2.0, 3.0, 4.0), WHOLE));
        assert!(serde_json::from_str::<Option<Picture>>("null")
            .unwrap()
            .is_none());
    }
}
