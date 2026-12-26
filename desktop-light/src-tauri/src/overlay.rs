//! The overlay window's rules (review 3, decisions 7 to 11): one at a time,
//! click-through as a toggle with three ways back (the global shortcut, the
//! tray or menu-bar item, the handle the page draws), opacity, size locked to
//! the page's shape, snap to work-area edges, bounds and opacity per display.
//! The real window comes in through `OverlayWin`, so this tests with a fake.

use crate::geometry::{
    clamp_into, fit_framed, over_handle, restore_bounds, snap_to_edges, test_bounds, Rect, Size,
    MIN_LONG_SIDE, SNAP_PX, TEST_MAX,
};
use crate::settings::{clamp_opacity, SavedOverlay};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PopOut {
    pub session_id: String,
    #[serde(default)]
    pub page_id: String,
    #[serde(default)]
    pub aspect: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostState {
    pub popped_out: bool,
    pub click_through: bool,
    pub window_opacity: f64,
}

/// What the overlay's page looks like, for the glass round it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
pub struct Look {
    pub dark: bool,
    /// something under the page shows through it, so there must be no glass there
    pub clear: bool,
}

/// Logical pixels; `id` is the display's name and size.
#[derive(Clone, Debug, PartialEq)]
pub struct Display {
    pub id: String,
    pub work: Rect,
    pub bounds: Rect,
    pub scale: f64,
}

/// What the rules need of a window. All bounds in logical pixels.
pub trait OverlayWin {
    /// true: clicks go to whatever is under the window
    fn set_ignore_input(&mut self, ignore: bool);
    fn bounds(&self) -> Rect;
    fn set_bounds(&mut self, b: Rect);
    /// on screen, above the rest, without taking the keyboard
    fn show_inactive(&mut self);
    fn hide(&mut self);
    fn is_visible(&self) -> bool;
    fn close(&mut self);
}

pub trait Deps {
    type Win: OverlayWin;
    /// makes the window (hidden) at these bounds; None when the system refuses
    fn create(&mut self, bounds: Rect, o: &PopOut, state: HostState) -> Option<Self::Win>;
    /// the display a rectangle is mostly on
    fn display_for(&self, b: Rect) -> Display;
    /// the display a new overlay opens on (the main window's)
    fn anchor_display(&self) -> Display;
    fn primary_display(&self) -> Display;
    fn saved(&self, display: &str) -> Option<SavedOverlay>;
    fn save(&mut self, display: &str, v: SavedOverlay);
    /// both pages and the menus hear it
    fn state_changed(&mut self, s: HostState);
    /// after pop in: bring the main window forward
    fn popped_in(&mut self);
}

/// Does the window let clicks through: click-through on, unless the pointer is over the handle.
pub fn effective_ignore(click_through: bool, over_handle: bool) -> bool {
    click_through && !over_handle
}

/// px of slack around the handle
const HANDLE_MARGIN: f64 = 4.0;
/// the edge round the page, in logical px: the system's glass, or plain (docs/desktop-light.md)
pub const EDGE: f64 = 12.0;

pub struct Overlay<D: Deps> {
    pub deps: D,
    /// a test instance: small, bottom-right of the main display, nothing remembered
    test: bool,
    pub test_size: Size,
    win: Option<D::Win>,
    aspect: f64,
    click_through: bool,
    over_handle: bool,
    handles: Vec<Rect>,
    opacity: f64,
}

impl<D: Deps> Overlay<D> {
    pub fn new(deps: D, test: bool) -> Self {
        Overlay {
            deps,
            test,
            test_size: TEST_MAX,
            win: None,
            aspect: 1.0,
            click_through: false,
            over_handle: false,
            handles: vec![],
            opacity: 1.0,
        }
    }

    pub fn window(&self) -> Option<&D::Win> {
        self.win.as_ref()
    }

    pub fn window_mut(&mut self) -> Option<&mut D::Win> {
        self.win.as_mut()
    }

    /// The corner of the screen a shown test instance keeps to.
    pub fn test_area(&self) -> Rect {
        test_bounds(TEST_MAX, self.deps.primary_display().work, None, 0.0)
    }

    pub fn state(&self) -> HostState {
        HostState {
            popped_out: self.win.is_some(),
            click_through: self.click_through,
            window_opacity: self.opacity,
        }
    }

    pub(crate) fn emit(&mut self) {
        let s = self.state();
        self.deps.state_changed(s);
    }

    fn aspect_of(o: &PopOut) -> f64 {
        if o.aspect.is_finite() && o.aspect > 0.0 {
            o.aspect
        } else {
            1.0
        }
    }

    /// Where the overlay will open for `o`.
    pub fn plan(&self, o: &PopOut) -> Rect {
        let aspect = Self::aspect_of(o);
        if self.test {
            test_bounds(
                self.test_size,
                self.deps.primary_display().work,
                Some(aspect),
                EDGE,
            )
        } else {
            let d = self.deps.anchor_display();
            let saved = self.deps.saved(&d.id);
            restore_bounds(saved.map(|s| s.bounds), aspect, d.work, EDGE)
        }
    }

    /// false when an overlay is already open: no second pop-out.
    pub fn pop_out(&mut self, o: &PopOut) -> bool {
        if self.win.is_some() {
            return false;
        }
        let bounds = self.plan(o);
        self.opacity = if self.test {
            1.0
        } else {
            let d = self.deps.anchor_display();
            clamp_opacity(self.deps.saved(&d.id).map_or(1.0, |s| s.opacity))
        };
        self.aspect = Self::aspect_of(o);
        self.reset_click_through();
        let state = HostState {
            popped_out: true,
            ..self.state()
        };
        let Some(mut win) = self.deps.create(bounds, o, state) else {
            return false;
        };
        win.set_ignore_input(false);
        win.show_inactive();
        self.win = Some(win);
        self.emit();
        true
    }

    /// Closes the overlay and brings the main window forward.
    pub fn pop_in(&mut self) {
        self.shut();
        self.deps.popped_in();
    }

    /// Closes the overlay and nothing else: to make it again, or to quit.
    pub fn shut(&mut self) {
        self.remember();
        if let Some(mut w) = self.win.take() {
            w.close();
            self.reset_click_through();
            self.emit();
        }
    }

    /// The system closed the window.
    pub fn closed(&mut self) {
        if self.win.take().is_some() {
            self.reset_click_through();
            self.emit();
        }
    }

    fn reset_click_through(&mut self) {
        self.click_through = false;
        self.over_handle = false;
        self.handles.clear();
    }

    pub fn set_click_through(&mut self, on: bool) {
        self.click_through = on && self.win.is_some();
        if !on {
            self.over_handle = false;
        }
        self.apply_ignore();
        self.emit();
    }

    pub fn toggle_click_through(&mut self) {
        if self.win.is_some() {
            self.set_click_through(!self.click_through);
        }
    }

    /// Where the page's handle is now (CSS px in the window).
    pub fn set_handles(&mut self, rects: Vec<Rect>) {
        self.handles = rects;
    }

    /// The pointer has to be watched: click-through is on and the overlay is up.
    pub fn watching(&self) -> bool {
        self.click_through && self.win.as_ref().is_some_and(OverlayWin::is_visible)
    }

    /// Where the pointer is now; clicks come back while it is over the handle.
    pub fn pointer_at(&mut self, p: (f64, f64)) {
        let Some(w) = &self.win else { return };
        let over = over_handle(p, w.bounds(), &self.handles, HANDLE_MARGIN);
        if self.click_through && over != self.over_handle {
            self.over_handle = over;
            self.apply_ignore();
        }
    }

    #[cfg(any(feature = "e2e", test))]
    pub fn pointer_over_handle(&self) -> bool {
        self.over_handle
    }

    pub(crate) fn apply_ignore(&mut self) {
        let ignore = effective_ignore(self.click_through, self.over_handle);
        if let Some(w) = &mut self.win {
            w.set_ignore_input(ignore);
        }
    }

    pub fn set_opacity(&mut self, v: f64) {
        self.opacity = clamp_opacity(v);
        self.remember();
        self.emit();
    }

    /// Where the page is on the screen, inside the edge.
    #[cfg(test)]
    pub fn page(&self) -> Option<Rect> {
        self.win
            .as_ref()
            .map(|w| crate::geometry::inside(w.bounds(), EDGE))
    }

    /// The page's size in CSS px, from its grip or presets; the shape stays the page's, the top-left corner stays put.
    pub fn set_size(&mut self, req: Size) -> Option<Rect> {
        let b = self.win.as_ref()?.bounds();
        let d = self.deps.display_for(b);
        let s = fit_framed(
            Size {
                width: req.width + 2.0 * EDGE,
                height: req.height + 2.0 * EDGE,
            },
            self.aspect,
            if self.test { TEST_MAX } else { d.work.size() },
            MIN_LONG_SIDE,
            EDGE,
        );
        let next = clamp_into(
            Rect {
                width: s.width,
                height: s.height,
                ..b
            },
            d.work,
        );
        self.win.as_mut()?.set_bounds(next);
        self.remember_at(next);
        Some(next)
    }

    /// End of a move: snap to the work-area edges, remember.
    pub fn moved(&mut self) -> Option<Rect> {
        let b = self.win.as_ref()?.bounds();
        let snapped = snap_to_edges(b, self.deps.display_for(b).work, SNAP_PX);
        if snapped != b {
            self.win.as_mut()?.set_bounds(snapped);
        }
        self.remember_at(snapped);
        Some(snapped)
    }

    pub fn toggle_hidden(&mut self) {
        let Some(w) = &mut self.win else { return };
        if w.is_visible() {
            w.hide();
        } else {
            w.show_inactive();
        }
    }

    pub fn hidden(&self) -> bool {
        self.win.as_ref().is_some_and(|w| !w.is_visible())
    }

    fn remember(&mut self) {
        if let Some(b) = self.win.as_ref().map(OverlayWin::bounds) {
            self.remember_at(b);
        }
    }

    fn remember_at(&mut self, bounds: Rect) {
        if !self.test {
            let id = self.deps.display_for(bounds).id;
            self.deps.save(
                &id,
                SavedOverlay {
                    bounds,
                    opacity: self.opacity,
                },
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::{rect, size, to_logical, to_physical};
    use std::cell::RefCell;
    use std::collections::BTreeMap;
    use std::rc::Rc;

    /// A window that, like the system's, only knows whole physical pixels.
    #[derive(Default)]
    struct Fake {
        physical: Rect,
        scale: f64,
        ignore: Vec<bool>,
        visible: bool,
        destroyed: bool,
    }
    #[derive(Clone)]
    struct FakeWin(Rc<RefCell<Fake>>);
    impl OverlayWin for FakeWin {
        fn set_ignore_input(&mut self, i: bool) {
            self.0.borrow_mut().ignore.push(i);
        }
        fn bounds(&self) -> Rect {
            let w = self.0.borrow();
            to_logical(w.physical, w.scale)
        }
        fn set_bounds(&mut self, b: Rect) {
            let mut w = self.0.borrow_mut();
            w.physical = to_physical(b, w.scale);
        }
        fn show_inactive(&mut self) {
            self.0.borrow_mut().visible = true;
        }
        fn hide(&mut self) {
            self.0.borrow_mut().visible = false;
        }
        fn is_visible(&self) -> bool {
            self.0.borrow().visible
        }
        fn close(&mut self) {
            self.0.borrow_mut().destroyed = true;
        }
    }

    struct FakeDeps {
        scale: f64,
        wins: Vec<FakeWin>,
        sessions: Vec<String>,
        saved: BTreeMap<String, SavedOverlay>,
        states: Vec<HostState>,
        popped_in: u32,
    }
    impl FakeDeps {
        fn display(&self) -> Display {
            Display {
                id: "Built-in 1440x900".into(),
                work: rect(0.0, 25.0, 1440.0, 875.0),
                bounds: rect(0.0, 0.0, 1440.0, 900.0),
                scale: self.scale,
            }
        }
    }
    impl Deps for FakeDeps {
        type Win = FakeWin;
        fn create(&mut self, bounds: Rect, o: &PopOut, _: HostState) -> Option<FakeWin> {
            let w = FakeWin(Rc::new(RefCell::new(Fake {
                physical: to_physical(bounds, self.scale),
                scale: self.scale,
                ..Default::default()
            })));
            self.wins.push(w.clone());
            self.sessions.push(o.session_id.clone());
            Some(w)
        }
        fn display_for(&self, _: Rect) -> Display {
            self.display()
        }
        fn anchor_display(&self) -> Display {
            self.display()
        }
        fn primary_display(&self) -> Display {
            self.display()
        }
        fn saved(&self, d: &str) -> Option<SavedOverlay> {
            self.saved.get(d).copied()
        }
        fn save(&mut self, d: &str, v: SavedOverlay) {
            self.saved.insert(d.into(), v);
        }
        fn state_changed(&mut self, s: HostState) {
            self.states.push(s);
        }
        fn popped_in(&mut self) {
            self.popped_in += 1;
        }
    }

    fn setup_at(scale: f64, test: bool) -> Overlay<FakeDeps> {
        Overlay::new(
            FakeDeps {
                scale,
                wins: vec![],
                sessions: vec![],
                saved: BTreeMap::new(),
                states: vec![],
                popped_in: 0,
            },
            test,
        )
    }
    fn setup() -> Overlay<FakeDeps> {
        setup_at(2.0, false)
    }
    fn pop() -> PopOut {
        PopOut {
            session_id: "s_1".into(),
            page_id: "p_1".into(),
            aspect: 4.0 / 3.0,
        }
    }
    fn popped() -> Overlay<FakeDeps> {
        let mut c = setup();
        assert!(c.pop_out(&pop()));
        c
    }
    impl Overlay<FakeDeps> {
        fn ignoring(&self) -> bool {
            self.deps
                .wins
                .last()
                .unwrap()
                .0
                .borrow()
                .ignore
                .last()
                .copied()
                .unwrap_or(false)
        }
        fn at(&self, i: usize) -> Rect {
            self.deps.wins[i].bounds()
        }
        /// the pointer, given in the window's own CSS px
        fn pointer_in_window(&mut self, x: f64, y: f64) {
            let b = self.at(self.deps.wins.len() - 1);
            self.pointer_at((b.x + x, b.y + y));
        }
        fn saved_here(&self) -> SavedOverlay {
            self.deps.saved["Built-in 1440x900"]
        }
    }
    const OPEN: HostState = HostState {
        popped_out: true,
        click_through: false,
        window_opacity: 1.0,
    };
    const SHUT: HostState = HostState {
        popped_out: false,
        ..OPEN
    };
    const HANDLE: Rect = rect(150.0, 8.0, 180.0, 32.0);

    mod pop_out_and_pop_in {
        use super::*;
        #[test]
        fn opens_one_overlay_at_the_pages_shape_shown_without_focus() {
            let c = popped();
            assert_eq!(c.deps.wins.len(), 1);
            assert_eq!(c.deps.sessions, ["s_1"]);
            assert!(c.deps.wins[0].is_visible());
            let b = c.page().unwrap();
            assert!((b.width / b.height - 4.0 / 3.0).abs() < 0.01);
            assert_eq!(
                b.width, 480.0,
                "the page is as large as before, the edge comes on top"
            );
            assert_eq!(c.at(0).width, 480.0 + 2.0 * EDGE);
            assert_eq!(c.state(), OPEN);
            assert_eq!(c.deps.states.last(), Some(&OPEN));
        }
        #[test]
        fn refuses_a_second_pop_out_while_one_is_open() {
            let mut c = popped();
            assert!(!c.pop_out(&pop()));
            assert_eq!(c.deps.wins.len(), 1);
        }
        #[test]
        fn pop_in_closes_the_overlay_and_brings_the_main_window_forward() {
            let mut c = popped();
            c.pop_in();
            assert!(c.deps.wins[0].0.borrow().destroyed);
            assert_eq!(c.deps.popped_in, 1);
            assert_eq!(c.state(), SHUT);
            assert_eq!(c.deps.states.last(), Some(&SHUT));
            assert!(c.pop_out(&pop()));
        }
        #[test]
        fn shut_closes_it_and_leaves_the_main_window_alone() {
            let mut c = popped();
            c.shut();
            assert_eq!((c.deps.popped_in, c.state()), (0, SHUT));
            assert!(c.deps.wins[0].0.borrow().destroyed);
        }
        #[test]
        fn a_window_closed_by_the_system_resets_the_state() {
            let mut c = popped();
            c.set_click_through(true);
            c.closed();
            assert_eq!(c.state(), SHUT);
            let n = c.deps.states.len();
            c.closed();
            assert_eq!(c.deps.states.len(), n, "said once");
        }
        #[test]
        fn a_test_instance_opens_at_most_480_by_360_bottom_right_and_remembers_nothing() {
            let mut c = setup_at(2.0, true);
            c.pop_out(&PopOut {
                aspect: 3.0 / 4.0,
                ..pop()
            });
            let b = c.at(0);
            assert!(b.width <= 480.0 && b.height <= 360.0);
            assert_eq!((b.right(), b.bottom()), (1440.0, 900.0));
            c.set_opacity(0.5);
            c.moved();
            assert!(c.deps.saved.is_empty());
        }
    }

    mod click_through_and_the_ways_back {
        use super::*;
        #[test]
        fn effective_ignore_on_unless_the_pointer_is_over_the_handle() {
            assert!(!effective_ignore(false, false));
            assert!(effective_ignore(true, false));
            assert!(!effective_ignore(true, true));
            assert!(!effective_ignore(false, true));
        }
        #[test]
        fn on_the_pointer_is_watched_and_only_then() {
            let mut c = popped();
            assert!(!c.watching());
            c.set_click_through(true);
            assert!(c.ignoring() && c.watching());
            assert!(c.state().click_through);
            c.toggle_hidden();
            assert!(!c.watching(), "hidden: nothing to watch");
            c.toggle_hidden();
            assert!(c.watching());
            c.set_click_through(false);
            assert!(!c.watching());
        }
        #[test]
        fn the_handle_clicks_come_back_while_the_pointer_is_over_it_click_through_stays_on() {
            let mut c = popped();
            c.set_click_through(true);
            c.set_handles(vec![HANDLE]);
            c.pointer_in_window(200.0, 20.0);
            assert!(!c.ignoring() && c.pointer_over_handle());
            assert!(c.state().click_through);
            c.pointer_in_window(200.0, 200.0);
            assert!(c.ignoring() && !c.pointer_over_handle());
        }
        #[test]
        fn the_ignore_flag_is_set_only_when_the_answer_changes() {
            let mut c = popped();
            c.set_click_through(true);
            c.set_handles(vec![HANDLE]);
            let n = |c: &Overlay<FakeDeps>| c.deps.wins[0].0.borrow().ignore.len();
            let before = n(&c);
            for _ in 0..30 {
                c.pointer_in_window(200.0, 200.0);
            }
            assert_eq!(n(&c), before);
            for _ in 0..30 {
                c.pointer_in_window(200.0, 20.0);
            }
            assert_eq!(n(&c), before + 1);
        }
        #[test]
        fn the_handle_clicked_click_through_off() {
            let mut c = popped();
            c.set_click_through(true);
            c.set_handles(vec![HANDLE]);
            c.pointer_in_window(200.0, 20.0);
            c.set_click_through(false);
            c.pointer_in_window(200.0, 200.0);
            assert!(!c.ignoring());
        }
        #[test]
        fn the_shortcut_and_the_tray_toggle_it_without_the_overlay() {
            let mut c = setup();
            c.toggle_click_through(); // nothing popped out: nothing happens
            assert!(!c.state().click_through);
            c.pop_out(&pop());
            c.toggle_click_through();
            assert!(c.ignoring());
            c.toggle_click_through();
            assert!(!c.ignoring());
        }
        #[test]
        fn hide_and_show_by_the_shortcut() {
            let mut c = popped();
            c.toggle_hidden();
            assert!(c.hidden());
            c.toggle_hidden();
            assert!(!c.hidden());
        }
    }

    mod opacity_size_snap_memory_per_display {
        use super::*;
        #[test]
        fn opacity_is_20_to_100_percent_and_remembered_for_the_display() {
            let mut c = popped();
            c.set_opacity(0.05);
            assert_eq!(c.state().window_opacity, 0.2);
            c.set_opacity(0.6);
            assert_eq!(c.saved_here().opacity, 0.6);
            c.pop_in();
            c.pop_out(&pop());
            assert_eq!(c.state().window_opacity, 0.6);
        }
        #[test]
        fn set_size_keeps_the_pages_shape_and_a_240_px_long_side() {
            for scale in [1.0, 1.5, 2.0] {
                let mut c = setup_at(scale, false);
                c.pop_out(&pop());
                c.set_size(size(900.0, 200.0)).unwrap();
                let r = c.page().unwrap();
                assert!((r.width / r.height - 4.0 / 3.0).abs() < 0.01);
                c.set_size(size(10.0, 10.0)).unwrap();
                assert_eq!(
                    c.page().unwrap().size(),
                    size(240.0, 180.0),
                    "scale {scale}"
                );
                assert_eq!(c.set_size(size(400.0, 300.0)).unwrap().width, 424.0);
            }
        }
        #[test]
        fn snaps_to_an_edge_within_24_px_at_the_end_of_a_move_and_remembers_it() {
            for scale in [1.0, 1.5, 2.0] {
                let mut c = setup_at(scale, false);
                c.pop_out(&pop());
                c.deps.wins[0].set_bounds(rect(16.0, 40.0, 504.0, 384.0));
                assert_eq!(
                    c.moved(),
                    Some(rect(0.0, 25.0, c.at(0).width, c.at(0).height))
                );
                assert!(
                    c.at(0).x == 0.0 && (c.at(0).y - 25.0).abs() <= 0.5,
                    "scale {scale}: {:?}",
                    c.at(0)
                );
                assert_eq!(
                    (c.saved_here().bounds.x, c.saved_here().bounds.y),
                    (0.0, 25.0)
                );
                c.pop_in();
                c.pop_out(&pop());
                let b = c.at(1);
                assert!(
                    b.x == 0.0 && (b.y - 25.0).abs() <= 0.5,
                    "scale {scale}: {b:?}"
                );
                assert_eq!(b.size(), size(504.0, 384.0));
            }
        }
        #[test]
        fn a_move_that_ends_away_from_the_edges_is_only_remembered() {
            let mut c = popped();
            let b = rect(300.0, 300.0, 480.0, 360.0);
            c.deps.wins[0].set_bounds(b);
            assert_eq!(c.moved(), Some(b));
            assert_eq!(c.saved_here().bounds, b);
        }
    }
}
