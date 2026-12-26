//! Draws the way out and back on the Mac: one clear window over everything,
//! for as long as the picture of the page is under way. The window server
//! moves the picture, so it stays smooth while the overlay's page loads.
//! Main thread only.

use crate::flight::Pose;
use crate::geometry::Rect;
use crate::mac::OVERLAY_LEVEL;
use objc2::rc::Retained;
use objc2::{AnyThread, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSImage, NSPanel, NSScreen, NSView, NSWindowAnimationBehavior,
    NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::CGColor;
use objc2_foundation::{NSData, NSDataBase64DecodingOptions, NSPoint, NSRect, NSSize, NSString};
use objc2_quartz_core::{CALayer, CAMediaTimingFunction, CATransaction};
use std::cell::RefCell;

const SHADOW: f32 = 0.28;

struct Flying {
    win: Retained<NSPanel>,
    /// as large as the window; carries the fade at the end
    sky: Retained<CALayer>,
    /// a rounded shape under the picture, for its shadow: the picture itself is clipped
    body: Retained<CALayer>,
    picture: Retained<CALayer>,
    /// the window's place, in logical pixels from the main display's top left
    area: Rect,
}

thread_local! {
    static FLYING: RefCell<Option<Flying>> = const { RefCell::new(None) };
}

/// The system's coordinates grow upwards from the main display's foot.
fn flipped(r: Rect, mtm: MainThreadMarker) -> NSRect {
    let top = NSScreen::screens(mtm)
        .firstObject()
        .map_or(0.0, |s| s.frame().size.height);
    NSRect::new(
        NSPoint::new(r.x, top - r.y - r.height),
        NSSize::new(r.width, r.height),
    )
}

fn decode(address: &str) -> Option<Retained<NSImage>> {
    let b64 = address.split_once(";base64,")?.1;
    let data = NSData::initWithBase64EncodedString_options(
        NSData::alloc(),
        &NSString::from_str(b64),
        NSDataBase64DecodingOptions(0),
    )?;
    NSImage::initWithData(NSImage::alloc(), &data)
}

fn at_once(f: impl FnOnce()) {
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    f();
    CATransaction::commit();
}

fn over(secs: f64, f: impl FnOnce()) {
    CATransaction::begin();
    CATransaction::setAnimationDuration(secs);
    // docs/design-native.md, Motion
    CATransaction::setAnimationTimingFunction(Some(
        &CAMediaTimingFunction::functionWithControlPoints(0.2, 0.0, 0.0, 1.0),
    ));
    f();
    CATransaction::commit();
}

impl Flying {
    fn put(&self, p: &Pose) {
        let (w, h) = (p.rect.width, p.rect.height);
        let centre = CGPoint::new(
            p.rect.x - self.area.x + w / 2.0,
            self.area.height - (p.rect.y - self.area.y + h / 2.0),
        );
        for l in [&self.body, &self.picture] {
            l.setBounds(CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(w, h)));
            l.setPosition(centre);
            l.setCornerRadius(p.radius);
            l.setOpacity(p.opacity as f32);
        }
    }
    /// Where they are on the screen at this moment becomes where they are.
    fn hold(&self) {
        for l in [&self.body, &self.picture] {
            if let Some(now) = unsafe { l.presentationLayer() } {
                l.setBounds(now.bounds());
                l.setPosition(now.position());
                l.setCornerRadius(now.cornerRadius());
                l.setOpacity(now.opacity());
            }
            l.removeAllAnimations();
        }
    }
}

/// The picture at `from`, on its way to `to`. False when there is no picture to show.
pub fn launch(image: &str, from: &Pose, to: &Pose, area: Rect, secs: f64) -> bool {
    clear();
    let (Some(mtm), Some(img)) = (MainThreadMarker::new(), decode(image)) else {
        return false;
    };
    let win = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(mtm),
        flipped(area, mtm),
        NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    unsafe { win.setReleasedWhenClosed(false) };
    win.setOpaque(false);
    win.setBackgroundColor(Some(&NSColor::clearColor()));
    win.setHasShadow(false);
    win.setIgnoresMouseEvents(true);
    win.setHidesOnDeactivate(false);
    win.setAnimationBehavior(NSWindowAnimationBehavior::None);
    win.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    win.setLevel(OVERLAY_LEVEL as isize + 1);
    let view = NSView::new(mtm);
    let sky = CALayer::new();
    // the layer first: the view then hosts it and leaves its contents alone
    view.setLayer(Some(&sky));
    view.setWantsLayer(true);
    win.setContentView(Some(&view));
    let f = Flying {
        win,
        sky,
        body: CALayer::new(),
        picture: CALayer::new(),
        area,
    };
    at_once(|| {
        f.body
            .setBackgroundColor(Some(&CGColor::new_generic_gray(1.0, 1.0)));
        f.body
            .setShadowColor(Some(&CGColor::new_generic_gray(0.0, 1.0)));
        f.body.setShadowRadius(18.0);
        f.body.setShadowOffset(CGSize::new(0.0, -8.0));
        f.body.setShadowOpacity(0.0);
        f.picture.setMasksToBounds(true);
        unsafe { f.picture.setContents(Some(&img)) };
        f.put(from);
        f.sky.addSublayer(&f.body);
        f.sky.addSublayer(&f.picture);
    });
    f.win.orderFrontRegardless();
    // on the screen where the page is before anything else changes
    CATransaction::flush();
    over(secs, || {
        f.body.setShadowOpacity(SHADOW);
        f.put(to);
    });
    CATransaction::flush();
    FLYING.with(|s| *s.borrow_mut() = Some(f));
    true
}

/// Pressed again: from where it is now to `to`.
pub fn turn(to: &Pose, secs: f64) {
    FLYING.with(|s| {
        if let Some(f) = s.borrow().as_ref() {
            at_once(|| f.hold());
            over(secs, || f.put(to));
            CATransaction::flush();
        }
    });
}

/// The real thing is there: the picture fades off it.
pub fn fade(secs: f64) {
    FLYING.with(|s| {
        if let Some(f) = s.borrow().as_ref() {
            over(secs, || f.sky.setOpacity(0.0));
            CATransaction::flush();
        }
    });
}

pub fn clear() {
    if let Some(f) = FLYING.with(|s| s.borrow_mut().take()) {
        f.win.orderOut(None);
        f.win.close();
    }
}

/// The window's number, while there is one.
#[cfg(feature = "e2e")]
pub fn number() -> i64 {
    FLYING.with(|s| {
        s.borrow()
            .as_ref()
            .map_or(0, |f| f.win.windowNumber() as i64)
    })
}
