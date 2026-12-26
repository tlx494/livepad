//! The page on its way to the pop out and back. `flight.rs` has the rules,
//! `mac_flight.rs` draws; this asks both pages for what they show and keeps
//! the time. The overlay stays the owner of "is it popped out": the way out
//! opens it at once, unseen, and the way back closes it on arrival, so no
//! line is ever without a page to land on.
//!
//! Windows has no such picture yet: there the overlay comes and goes at once.

use super::{Shell, MAC, MAIN, OVERLAY};
use crate::flight::{self, Flight, Next, Picture, Route, Way};
use crate::geometry::{inside, rect, Rect};
use crate::overlay::{OverlayWin, PopOut, EDGE};
use crate::shell::Msg;
use crate::windows::{self, on_main};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// for a page to hand over its picture; later than this nobody would call it an answer to his press
const ASK: Duration = Duration::from_millis(250);
/// for the overlay's page to load and draw, after the picture has landed
const DRAW: Duration = Duration::from_millis(2500);
/// for the main page to draw itself again
const SETTLE: Duration = Duration::from_millis(600);
/// the picture off the real page
const OFF_S: f64 = 0.09;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Stage {
    Asking,
    Flying,
    /// landed, the overlay has not drawn yet
    Waiting,
    /// the overlay is closed, the main page draws
    Home,
    Revealing,
    Fading,
}

pub(super) struct Trip {
    id: u64,
    stage: Stage,
    flight: Flight,
    pop: Option<PopOut>,
    /// what the pages answered, once they have
    picture: Option<Option<Picture>>,
    place: Option<Option<Rect>>,
    /// the main window is there to be seen, on this Space and on the same display
    main_shows: bool,
    still: bool,
    route: Option<Route>,
    since: Instant,
}

/// What a page said: (trip, its picture) or (trip, the page's place).
pub enum Said {
    Picture(u64, Option<Picture>),
    Place(u64, Option<Rect>),
}

#[cfg(target_os = "macos")]
use crate::mac_flight as sky;
#[cfg(not(target_os = "macos"))]
mod sky {
    use super::Rect;
    use crate::flight::Pose;
    pub fn launch(_: &str, _: &Pose, _: &Pose, _: Rect, _: f64) -> bool {
        false
    }
    pub fn turn(_: &Pose, _: f64) {}
    pub fn fade(_: f64) {}
    pub fn clear() {}
}

impl Shell {
    /// The page, a shortcut or a menu wants it popped out. False when it is already.
    pub(super) fn go_out(&mut self, o: PopOut) -> bool {
        if self.overlay.deps.chosen.is_none() || o.session_id.is_empty() {
            return false;
        }
        if self.trip.is_some() && !self.finish_trip() {
            return false;
        }
        if self.overlay.window().is_some() {
            return false;
        }
        if self.sh.overlay_closing.load(Ordering::SeqCst) > 0 {
            // the last one is still going away; this one opens as soon as it has
            self.remake_overlay = Some(o);
            return true;
        }
        if !MAC {
            return self.open(o);
        }
        self.begin(Way::Out, Some(o), Some(None));
        self.ask_picture(MAIN);
        true
    }

    /// The overlay at once, with nothing under way.
    pub(super) fn open(&mut self, o: PopOut) -> bool {
        let ok = self.overlay.pop_out(&o);
        if ok {
            self.last_pop = Some(o);
        }
        ok
    }

    pub(super) fn go_in(&mut self) {
        if self.trip.is_some() && !self.finish_trip() {
            return self.turn(Some(Way::In));
        }
        if self.overlay.window().is_none() {
            return;
        }
        // hidden by him, or no main window to go to: nothing to watch
        if !MAC || self.overlay.hidden() || self.window(MAIN).is_none() {
            return self.overlay.pop_in();
        }
        self.begin(Way::In, None, None);
        self.ask_picture(OVERLAY);
        self.ask_place();
    }

    /// The shortcut, a menu or the tray: the other way from where it is or is going. False when nothing is under way.
    pub(super) fn turn_round(&mut self) -> bool {
        if self.trip.is_none() || self.finish_trip() {
            return false;
        }
        self.turn(None);
        true
    }

    fn begin(&mut self, way: Way, pop: Option<PopOut>, place: Option<Option<Rect>>) {
        let (main_shows, still) = self.scene(way);
        self.trips += 1;
        self.trip = Some(Trip {
            id: self.trips,
            stage: Stage::Asking,
            flight: Flight::new(way),
            pop,
            picture: None,
            place,
            main_shows,
            still,
            route: None,
            since: Instant::now(),
        });
        self.due.trip = Some(Instant::now() + ASK);
    }

    /// Can he see the main window, and does he want things to move?
    fn scene(&self, way: Way) -> (bool, bool) {
        if self.sh.env.hidden {
            return (true, false);
        }
        #[cfg(target_os = "macos")]
        {
            let same = way == Way::Out
                || self.overlay.deps.on(MAIN).map(|d| d.id)
                    == self.overlay.deps.on(OVERLAY).map(|d| d.id);
            let Some(w) = self.window(MAIN) else {
                return (false, false);
            };
            // on the way in it comes forward, so what covers it does not matter
            let covered_counts = way == Way::Out;
            let (shows, still) = on_main(&self.sh.app, move |_| {
                (
                    crate::mac::shows(&w, covered_counts),
                    crate::mac::reduce_motion(),
                )
            })
            .unwrap_or_default();
            (shows && same, still)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = way;
            (false, false)
        }
    }

    fn ask_picture(&self, label: &'static str) {
        let (Some(w), id, sh) = (self.window(label), self.trips, self.sh.clone()) else {
            return;
        };
        let _ = w.eval_with_callback(
            "(()=>{const s=window.__livepadSeam;return s?s.picture(true):null})()",
            move |a| {
                sh.send(Msg::Said(Said::Picture(
                    id,
                    serde_json::from_str(&a).unwrap_or(None),
                )))
            },
        );
    }

    fn ask_place(&self) {
        let (Some(w), id, sh) = (self.window(MAIN), self.trips, self.sh.clone()) else {
            return;
        };
        let _ = w.eval_with_callback(
            "(()=>{const s=window.__livepadSeam;return s?s.place():null})()",
            move |a| {
                sh.send(Msg::Said(Said::Place(
                    id,
                    serde_json::from_str(&a).unwrap_or(None),
                )))
            },
        );
    }

    pub(super) fn said(&mut self, s: Said) {
        let Some(t) = self.trip.as_mut().filter(|t| t.stage == Stage::Asking) else {
            return;
        };
        match s {
            Said::Picture(id, p) if id == t.id => t.picture = Some(p),
            Said::Place(id, p) if id == t.id => t.place = Some(p),
            _ => return,
        }
        if t.picture.is_some() && t.place.is_some() {
            self.take_off();
        }
    }

    fn secs(&self, s: f64) -> Duration {
        Duration::from_secs_f64(s * self.slow)
    }

    /// A rectangle of the main window's page, on the screen.
    fn in_main(&self, r: Rect) -> Option<Rect> {
        let o = windows::page_origin(&self.window(MAIN)?)?;
        let z = self.zoom;
        Some(rect(
            o.0 + r.x * z,
            o.1 + r.y * z,
            r.width * z,
            r.height * z,
        ))
    }

    fn take_off(&mut self) {
        let Some(mut t) = self.trip.take() else {
            return;
        };
        let way = t.flight.way();
        let picture = t.picture.take().flatten();
        let place = t.place.take().flatten();
        let over = match way {
            Way::Out => t.pop.as_ref().map(|o| self.overlay.plan(o)),
            Way::In => self.overlay.window().map(OverlayWin::bounds),
        };
        let Some(over) = over else {
            return; // closed by the system meanwhile
        };
        let mut secs = flight::FADE_S;
        if let Some(p) = &picture {
            let main = match way {
                Way::Out => self.in_main(p.rect),
                Way::In => place.and_then(|r| self.in_main(r)),
            };
            let there = match way {
                Way::Out => inside(over, EDGE),
                // where it is in the overlay now: he may have zoomed into it
                Way::In => rect(
                    over.x + p.rect.x,
                    over.y + p.rect.y,
                    p.rect.width,
                    p.rect.height,
                ),
            };
            let r = flight::route(main.filter(|_| t.main_shows), there, p.part, t.still);
            let (from, to) = r.ends(way);
            secs = r.secs;
            let clip = (self.sh.env.test && !self.sh.env.hidden).then(|| self.overlay.test_area());
            let area = flight::area(r.main.rect, r.overlay.rect, clip);
            let (image, hidden, s) = (p.image.clone(), self.sh.env.hidden, secs * self.slow);
            let flies = hidden
                || on_main(&self.sh.app, move |_| {
                    sky::launch(&image, &from, &to, area, s)
                })
                .unwrap_or(false);
            t.route = flies.then_some(r);
        }
        t.since = Instant::now();
        match way {
            Way::Out => {
                // the main window says so as the page leaves it, not when the overlay is made
                self.overlay.deps.tell(
                    MAIN,
                    "state({poppedOut:true,clickThrough:false,windowOpacity:1})",
                );
                self.overlay.deps.veiled = true;
                let o = t.pop.take();
                let opened = o.is_some_and(|o| self.open(o));
                self.overlay.deps.veiled = false;
                if !opened {
                    self.sky_clear();
                    return self.overlay.emit();
                }
                // without a picture there is nothing to wait for but the page itself
                let landed = t.route.is_none();
                self.trip = Some(t);
                if landed {
                    self.landed();
                } else {
                    self.fly_for(secs);
                }
            }
            Way::In => {
                self.trip = Some(t);
                self.show_main();
                self.overlay_alpha(0.0, flight::HAND_OVER_S);
                if let Some(w) = self.overlay.window_mut() {
                    w.set_ignore_input(true);
                }
                self.fly_for(secs);
            }
        }
    }

    /// From the moment the picture began to move, not from now.
    fn fly_for(&mut self, secs: f64) {
        let d = self.secs(secs);
        if let Some(t) = &mut self.trip {
            t.stage = Stage::Flying;
            self.due.trip = Some(t.since + d);
        }
    }

    fn turn(&mut self, to: Option<Way>) {
        let slow = self.slow;
        let Some(t) = &mut self.trip else { return };
        if to == Some(t.flight.way()) {
            return; // on its way there
        }
        if t.stage == Stage::Asking {
            // nothing has moved yet
            self.trip = None;
            self.due.trip = None;
            return self.overlay.emit();
        }
        let Some(way) = t.flight.turn() else { return };
        let gone = t.since.elapsed().as_secs_f64() / slow;
        let (secs, pose) = match &t.route {
            Some(r) => (r.back_s(gone), Some(r.ends(way).1)),
            None => (flight::FADE_S, None),
        };
        t.since = Instant::now();
        if let (Some(p), false) = (pose, self.sh.env.hidden) {
            on_main(&self.sh.app, move |_| sky::turn(&p, secs * slow));
        }
        if way == Way::In {
            self.show_main();
        }
        self.fly_for(secs);
    }

    pub(super) fn trip_due(&mut self) {
        let Some(stage) = self.trip.as_ref().map(|t| t.stage) else {
            return;
        };
        match stage {
            Stage::Asking => self.take_off(),
            Stage::Flying => self.landed(),
            Stage::Waiting => {
                self.sh.log("the pop out's page has not drawn in time");
                self.reveal();
            }
            Stage::Home => self.take_off_picture(),
            Stage::Revealing => self.take_off_picture(),
            Stage::Fading => self.drop_trip(),
        }
    }

    fn landed(&mut self) {
        let Some(t) = &mut self.trip else { return };
        match t.flight.land() {
            Next::Wait => {
                t.stage = Stage::Waiting;
                self.due.trip = Some(Instant::now() + DRAW);
            }
            Next::Done(_) => self.reveal(),
            Next::Home => {
                t.stage = Stage::Home;
                self.overlay.shut();
                self.overlay.deps.tell(MAIN, "settle()");
                self.due.trip = Some(Instant::now() + SETTLE);
            }
        }
    }

    /// A page says it has drawn what it shows.
    pub(super) fn drawn(&mut self, label: &str) {
        let Some(t) = &mut self.trip else { return };
        let next = if label == OVERLAY {
            t.flight.overlay_drawn()
        } else {
            t.flight.main_drawn()
        };
        match next {
            Next::Done(Way::Out) => self.reveal(),
            Next::Done(Way::In) => self.take_off_picture(),
            _ => {}
        }
    }

    /// The real window comes through under the picture, its edge first seen now.
    fn reveal(&mut self) {
        self.overlay_alpha(1.0, flight::HAND_OVER_S);
        self.overlay.apply_ignore();
        let d = self.secs(flight::HAND_OVER_S);
        if let Some(t) = &mut self.trip {
            t.stage = Stage::Revealing;
            self.due.trip = Some(Instant::now() + d);
        }
    }

    fn take_off_picture(&mut self) {
        let Some(t) = &mut self.trip else { return };
        t.stage = Stage::Fading;
        let s = OFF_S * self.slow;
        if !self.sh.env.hidden {
            on_main(&self.sh.app, move |_| sky::fade(s));
        }
        self.due.trip = Some(Instant::now() + Duration::from_secs_f64(s));
    }

    fn sky_clear(&self) {
        if !self.sh.env.hidden {
            on_main(&self.sh.app, |_| sky::clear());
        }
    }

    fn overlay_alpha(&self, to: f64, secs: f64) {
        let s = secs * self.slow;
        #[cfg(target_os = "macos")]
        if !self.sh.env.hidden && self.overlay.window().is_some() {
            on_main(&self.sh.app, move |a| {
                crate::mac::fade_overlay(a, OVERLAY, to, s)
            });
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (to, s);
    }

    /// All that is left is a fade: what he asked for has happened, so end it and let the next begin.
    /// False while the page is still on its way.
    fn finish_trip(&mut self) -> bool {
        let done = self
            .trip
            .as_ref()
            .is_some_and(|t| matches!(t.stage, Stage::Home | Stage::Revealing | Stage::Fading));
        if done {
            self.drop_trip();
        }
        done
    }

    /// Ends it where it is, with the overlay to be seen if there is one: quitting, another server, a window gone.
    pub(super) fn drop_trip(&mut self) {
        self.due.trip = None;
        if self.trip.take().is_some() {
            self.sky_clear();
            self.overlay_alpha(1.0, 0.0);
            self.overlay.apply_ignore();
        }
    }

    #[cfg(feature = "e2e")]
    pub(super) fn trip_now(&self) -> serde_json::Value {
        #[cfg(target_os = "macos")]
        let number = on_main(&self.sh.app, |_| sky::number()).unwrap_or(0);
        #[cfg(not(target_os = "macos"))]
        let number = 0;
        match &self.trip {
            None => serde_json::json!({ "stage": null, "window": number }),
            Some(t) => serde_json::json!({
                "stage": format!("{:?}", t.stage),
                "way": format!("{:?}", t.flight.way()),
                "mainShows": t.main_shows,
                "still": t.still,
                "main": t.route.map(|r| r.main.rect),
                "overlay": t.route.map(|r| r.overlay.rect),
                "window": number,
            }),
        }
    }
}
