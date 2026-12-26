//! The Mac's own calls: the overlay as a non-activating panel, WebKit's
//! near-60-frames preference, the web view's data store in a test instance.
//! Every private selector is checked with respondsToSelector first; a missing
//! one costs a line in the log, never a crash.

use crate::overlay::Look;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{msg_send, sel, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
    NSApplication, NSApplicationActivationPolicy, NSAutoresizingMaskOptions, NSView, NSWindow,
    NSWindowCollectionBehavior, NSWindowOcclusionState, NSWindowOrderingMode, NSWindowStyleMask,
};
use objc2_core_foundation::{CGAffineTransform, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGMutablePath, CGPath};
use objc2_foundation::{ns_string, NSArray, NSString};
use objc2_quartz_core::{kCAFillRuleEvenOdd, CAShapeLayer, CATransaction};
use objc2_web_kit::{WKWebViewConfiguration, WKWebsiteDataStore};
use std::cell::RefCell;
use tauri::{AppHandle, WebviewWindow, Wry};
use tauri_nspanel::{ManagerExt, WebviewWindowExt};

/// The macro brings its own imports, hence a module of its own.
mod panel {
    use tauri_nspanel::tauri_panel;

    tauri_panel! {
        panel!(OverlayPanel {
            config: {
                // the page needs the keyboard when he types in it; a click on a
                // non-activating panel makes it key without activating the app
                can_become_key_window: true,
                can_become_main_window: false,
                becomes_key_only_if_needed: true,
                hides_on_deactivate: false,
                is_floating_panel: true
            }
        })
    }
}
use panel::OverlayPanel;

/// NSScreenSaverWindowLevel: above floating windows and over fullscreen apps.
pub const OVERLAY_LEVEL: i64 = 1000;

thread_local! {
    /// One store in memory shared by a test instance's windows, so it never
    /// touches what the real app saved.
    static TEST_STORE: RefCell<Option<Retained<WKWebsiteDataStore>>> = const { RefCell::new(None) };
}

/// The configuration every web view starts from. Main thread only.
pub fn webview_configuration(
    high_refresh: bool,
    test: bool,
) -> Result<(Retained<WKWebViewConfiguration>, bool), String> {
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let cfg = unsafe { WKWebViewConfiguration::new(mtm) };
    if test {
        TEST_STORE.with(|s| {
            let mut s = s.borrow_mut();
            let store =
                s.get_or_insert_with(|| unsafe { WKWebsiteDataStore::nonPersistentDataStore(mtm) });
            unsafe { cfg.setWebsiteDataStore(store) };
        });
    }
    keep_hidden_pages_awake(&cfg);
    let flipped = high_refresh && disable_near_60fps(&cfg);
    Ok((cfg, flipped))
}

/// A page whose window is hidden or minimised keeps its timers, as in the
/// Electron app; WebKit would slow them to one a second.
fn keep_hidden_pages_awake(cfg: &WKWebViewConfiguration) {
    unsafe {
        let prefs = cfg.preferences();
        let can: Bool =
            msg_send![&*prefs, respondsToSelector: sel!(_setHiddenPageDOMTimerThrottlingEnabled:)];
        if can.as_bool() {
            let _: () = msg_send![&*prefs, _setHiddenPageDOMTimerThrottlingEnabled: false];
        }
    }
}

/// WebKit draws pages at about 60 frames a second unless its internal
/// `PreferPageRenderingUpdatesNear60FPSEnabled` is off before the web view
/// exists (docs/architecture-review-4.md, section 5). False when it is gone.
fn disable_near_60fps(cfg: &WKWebViewConfiguration) -> bool {
    unsafe {
        let prefs = cfg.preferences();
        let Some(cls) = AnyClass::get(c"WKPreferences") else {
            return false;
        };
        let has_list: Bool = msg_send![cls, respondsToSelector: sel!(_features)];
        let can_set: Bool = msg_send![&*prefs, respondsToSelector: sel!(_setEnabled:forFeature:)];
        if !has_list.as_bool() || !can_set.as_bool() {
            return false;
        }
        let feats: Option<Retained<NSArray<AnyObject>>> = msg_send![cls, _features];
        let Some(feats) = feats else { return false };
        for f in feats.iter() {
            let has_key: Bool = msg_send![&*f, respondsToSelector: sel!(key)];
            if !has_key.as_bool() {
                continue;
            }
            let key: Option<Retained<NSString>> = msg_send![&*f, key];
            if key.is_some_and(|k| {
                k.isEqualToString(ns_string!("PreferPageRenderingUpdatesNear60FPSEnabled"))
            }) {
                let _: () = msg_send![&*prefs, _setEnabled: false, forFeature: &*f];
                return true;
            }
        }
        false
    }
}

/// Turns the overlay's window into a panel that never activates the app. Main thread only.
pub fn make_overlay_panel(win: &WebviewWindow<Wry>) -> Result<(), String> {
    let panel = win
        .to_panel::<OverlayPanel<Wry>>()
        .map_err(|e| e.to_string())?;
    panel
        .add_style_mask(NSWindowStyleMask::NonactivatingPanel)
        .map_err(|e| e.to_string())?;
    panel.set_level(OVERLAY_LEVEL);
    panel.set_collection_behavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    panel.set_hides_on_deactivate(false);
    panel.set_transparent(true);
    panel.set_has_shadow(false);
    panel.set_released_when_closed(false);
    Ok(())
}

pub fn show_overlay(app: &AppHandle<Wry>, label: &str) {
    if let Ok(p) = app.get_webview_panel(label) {
        p.order_front_regardless();
    }
}

/// Back to the class Tauri made before the window closes (the plug-in's own order).
pub fn release_overlay_panel(app: &AppHandle<Wry>, label: &str) {
    if let Ok(p) = app.get_webview_panel(label) {
        // The glass listens to its window. It has to let go while the window still has the class it
        // listened to: left in place, it did so as the window went away, and AppKit aborted the app.
        if let Some(e) = EDGE.with(|e| e.borrow_mut().take()) {
            e.glass.removeFromSuperview();
            e.holder.removeFromSuperview();
        }
        p.hide();
        let _ = p.to_window();
    }
}

pub fn overlay_is_key(app: &AppHandle<Wry>, label: &str) -> bool {
    app.get_webview_panel(label)
        .map(|p| p.as_panel().isKeyWindow())
        .unwrap_or(false)
}

/// On screen without becoming key or activating the app. Main thread only.
pub fn show_inactive(win: &WebviewWindow<Wry>) {
    if let Some(w) = ns_window(win) {
        w.orderFrontRegardless();
    }
}

fn ns_window(win: &WebviewWindow<Wry>) -> Option<Retained<NSWindow>> {
    let p = win.ns_window().ok()?.cast::<NSWindow>();
    unsafe { Retained::retain(p) }
}

pub fn hide_overlay(app: &AppHandle<Wry>, label: &str) {
    if let Ok(p) = app.get_webview_panel(label) {
        p.hide();
    }
}

/// For the one way of capturing that needs the overlay gone for a moment.
pub fn set_overlay_alpha(app: &AppHandle<Wry>, label: &str, alpha: f64) {
    if let Ok(p) = app.get_webview_panel(label) {
        p.set_alpha_value(alpha);
    }
}

/// On the screen for the system, so its page draws, and nothing to see for him.
pub const UNSEEN: f64 = 0.01;

/// The overlay to `alpha`, over `secs`. Main thread only.
pub fn fade_overlay(app: &AppHandle<Wry>, label: &str, alpha: f64, secs: f64) {
    let Ok(p) = app.get_webview_panel(label) else {
        return;
    };
    let Some(group) = AnyClass::get(c"NSAnimationContext") else {
        return p.set_alpha_value(alpha);
    };
    unsafe {
        let _: () = msg_send![group, beginGrouping];
        let now: *mut AnyObject = msg_send![group, currentContext];
        let _: () = msg_send![now, setDuration: secs];
        let moving: *mut AnyObject = msg_send![p.as_panel(), animator];
        let _: () = msg_send![moving, setAlphaValue: alpha];
        let _: () = msg_send![group, endGrouping];
    }
}

/// Can he see this window on the Space he is on? Main thread only.
pub fn shows(win: &WebviewWindow<Wry>, covered_counts: bool) -> bool {
    ns_window(win).is_some_and(|w| {
        w.isVisible()
            && !w.isMiniaturized()
            && w.isOnActiveSpace()
            && (!covered_counts || w.occlusionState().contains(NSWindowOcclusionState::Visible))
    })
}

fn wants(what: objc2::runtime::Sel) -> bool {
    let Some(cls) = AnyClass::get(c"NSWorkspace") else {
        return false;
    };
    unsafe {
        let ws: *mut AnyObject = msg_send![cls, sharedWorkspace];
        let on: Bool = objc2::runtime::MessageReceiver::send_message(&*ws, what, ());
        on.as_bool()
    }
}

pub fn reduce_motion() -> bool {
    wants(sel!(accessibilityDisplayShouldReduceMotion))
}

/// Is the edge the system's glass, or must it be plain?
pub fn glass() -> bool {
    !wants(sel!(accessibilityDisplayShouldReduceTransparency))
}

/// The glass round the overlay's page, under its web view.
struct Edge {
    /// clips the glass to a ring while the page is see-through
    holder: Retained<NSView>,
    glass: Retained<NSView>,
    look: Option<Look>,
    width: f64,
    radius: f64,
}

thread_local! {
    static EDGE: RefCell<Option<Edge>> = const { RefCell::new(None) };
}

/// macOS 26 and later have the glass itself; before that its nearest relative. Main thread only.
fn glass_view(frame: CGRect, radius: f64) -> Option<Retained<NSView>> {
    let new = |name: &std::ffi::CStr| -> Option<Retained<NSView>> {
        let cls = AnyClass::get(name)?;
        unsafe {
            let a: *mut AnyObject = msg_send![cls, alloc];
            let v: *mut NSView = msg_send![a, initWithFrame: frame];
            Retained::from_raw(v)
        }
    };
    if let Some(v) = new(c"NSGlassEffectView") {
        let _: () = unsafe { msg_send![&*v, setCornerRadius: radius] };
        return Some(v);
    }
    let v = new(c"NSVisualEffectView")?;
    const HUD_WINDOW: isize = 13;
    const BEHIND_WINDOW: isize = 0;
    const ACTIVE: isize = 1;
    unsafe {
        let _: () = msg_send![&*v, setMaterial: HUD_WINDOW];
        let _: () = msg_send![&*v, setBlendingMode: BEHIND_WINDOW];
        // not only while the window is the active one: it never is
        let _: () = msg_send![&*v, setState: ACTIVE];
    }
    v.setWantsLayer(true);
    if let Some(l) = v.layer() {
        l.setCornerRadius(radius);
        l.setMasksToBounds(true);
    }
    Some(v)
}

/// The edge as the page looks now. True when it is glass, false when the page
/// has to draw a plain one. Main thread only.
pub fn set_edge(
    app: &AppHandle<Wry>,
    label: &str,
    look: Option<Look>,
    width: f64,
    radius: f64,
) -> bool {
    let (Some(mtm), Ok(p)) = (MainThreadMarker::new(), app.get_webview_panel(label)) else {
        return false;
    };
    let Some(root) = p.as_panel().contentView() else {
        return false;
    };
    EDGE.with(|slot| {
        let mut slot = slot.borrow_mut();
        if !glass() {
            if let Some(e) = slot.take() {
                e.holder.removeFromSuperview();
            }
            return false;
        }
        if slot.is_none() {
            let Some(v) = glass_view(root.bounds(), radius) else {
                return false;
            };
            let holder = NSView::initWithFrame(NSView::alloc(mtm), root.bounds());
            holder.setWantsLayer(true);
            let all = NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable;
            holder.setAutoresizingMask(all);
            v.setAutoresizingMask(all);
            holder.addSubview(&v);
            root.addSubview_positioned_relativeTo(&holder, NSWindowOrderingMode::Below, None);
            *slot = Some(Edge {
                holder,
                glass: v,
                look: None,
                width,
                radius,
            });
        }
        if let Some(e) = slot.as_mut() {
            if e.look != look {
                e.look = look;
                if let Some(l) = look {
                    let name = unsafe {
                        if l.dark {
                            NSAppearanceNameDarkAqua
                        } else {
                            NSAppearanceNameAqua
                        }
                    };
                    e.glass
                        .setAppearance(NSAppearance::appearanceNamed(name).as_deref());
                }
                e.fit();
            }
        }
        true
    })
}

impl Edge {
    fn fit(&self) {
        let Some(layer) = self.holder.layer() else {
            return;
        };
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        if self.look.is_some_and(|l| l.clear) {
            let b = self.holder.bounds();
            let (w, r) = (self.width, self.radius);
            let hole = CGRect::new(
                CGPoint::new(w, w),
                CGSize::new(
                    (b.size.width - 2.0 * w).max(0.0),
                    (b.size.height - 2.0 * w).max(0.0),
                ),
            );
            let path = CGMutablePath::new();
            let plain: *const CGAffineTransform = std::ptr::null();
            // a corner may not be larger than half the side
            let fits = |c: f64, z: CGSize| c.min(z.width / 2.0).min(z.height / 2.0).max(0.0);
            let (o, i) = (fits(r, b.size), fits(r - w, hole.size));
            unsafe {
                CGMutablePath::add_rounded_rect(Some(&path), plain, b, o, o);
                CGMutablePath::add_rounded_rect(Some(&path), plain, hole, i, i);
            }
            let mask = CAShapeLayer::new();
            let whole: &CGPath = &path;
            mask.setPath(Some(whole));
            mask.setFillRule(unsafe { kCAFillRuleEvenOdd });
            unsafe { layer.setMask(Some(&mask)) };
        } else {
            unsafe { layer.setMask(None) };
        }
        CATransaction::commit();
    }
}

/// After the window changed its size. Main thread only.
pub fn fit_edge() {
    EDGE.with(|e| {
        if let Some(e) = e
            .borrow()
            .as_ref()
            .filter(|e| e.look.is_some_and(|l| l.clear))
        {
            e.fit();
        }
    });
}

#[cfg(feature = "e2e")]
pub fn edge_now() -> serde_json::Value {
    EDGE.with(|e| {
        e.borrow().as_ref().map_or(serde_json::Value::Null, |e| {
            let b = e.holder.bounds().size;
            serde_json::json!({
                "class": e.glass.class().name().to_string_lossy(),
                "ring": e.holder.layer().is_some_and(|l| l.mask().is_some()),
                "dark": e.look.map(|l| l.dark),
                "size": [b.width, b.height],
            })
        })
    })
}

/// The window server's number of the overlay, for "everything below this window".
pub fn overlay_number(app: &AppHandle<Wry>, label: &str) -> i64 {
    app.get_webview_panel(label)
        .map(|p| p.as_panel().windowNumber() as i64)
        .unwrap_or(0)
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event: u32) -> f64;
}

/// Milliseconds since the last press or release of a real button, and since
/// the last real key press. The HID state counts devices only, not events
/// another program made up for its own session.
pub fn last_input() -> (Option<i64>, Option<i64>) {
    const HID_STATE: i32 = 1;
    // left down, left up, right down, right up, other down, other up
    const PRESSES: [u32; 6] = [1, 2, 3, 4, 25, 26];
    const KEY_DOWN: u32 = 10;
    let ms = |e: u32| {
        Some(unsafe { CGEventSourceSecondsSinceLastEventType(HID_STATE, e) })
            .filter(|s| s.is_finite() && *s >= 0.0)
            .map(|s| (s * 1000.0).min(1e12) as i64)
    };
    (PRESSES.iter().filter_map(|e| ms(*e)).min(), ms(KEY_DOWN))
}

/// A test instance: no Dock icon, and the system refuses to make it the active
/// app. Called before Tauri starts, on the main thread.
pub fn never_activate() {
    if let Some(mtm) = MainThreadMarker::new() {
        NSApplication::sharedApplication(mtm)
            .setActivationPolicy(NSApplicationActivationPolicy::Prohibited);
    }
}

/// What makes a window see-through, read back from the system: its own flag, its
/// background's alpha, and whether its web view paints a background. Main thread;
/// the answer comes through `tx`.
#[cfg(feature = "e2e")]
pub fn see_through(win: &WebviewWindow<Wry>, tx: std::sync::mpsc::Sender<serde_json::Value>) {
    let Some(w) = ns_window(win) else { return };
    let opaque = w.isOpaque();
    let background: f64 = unsafe {
        let c: *mut AnyObject = msg_send![&*w, backgroundColor];
        if c.is_null() {
            -1.0
        } else {
            msg_send![c, alphaComponent]
        }
    };
    let _ = win.with_webview(move |v| unsafe {
        let view = v.inner().cast::<AnyObject>();
        let n: *mut AnyObject = msg_send![view, valueForKey: ns_string!("drawsBackground")];
        let draws: bool = !n.is_null() && msg_send![n, boolValue];
        let _ = tx.send(
            serde_json::json!({ "opaque": opaque, "backgroundAlpha": background, "pageBackground": draws }),
        );
    });
}
