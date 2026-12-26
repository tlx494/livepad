//! Acceptance runs only: what a window's web view does with a drag from
//! outside, without touching the pointer. The steps are the ones the system
//! takes (entered, moved, let go), on the real web view, with a pasteboard of
//! our own in place of the drag's. So it covers everything from the window
//! inwards; that the system hands a Finder drag to the window at all is
//! AppKit's part and not shown here. Main thread only.

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, NSObjectProtocol};
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSView, NSWindow};
use objc2_foundation::{NSArray, NSPoint, NSString};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::sync::mpsc::Sender;
use tauri::{WebviewWindow, Wry};

pub struct Ivars {
    at: Cell<NSPoint>,
    window: Retained<NSWindow>,
    board: Retained<AnyObject>,
    number: isize,
}

define_class!(
    /// The part of NSDraggingInfo that a web view asks for.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "LivePadTestDrag"]
    #[ivars = Ivars]
    pub struct Drag;

    unsafe impl NSObjectProtocol for Drag {}

    impl Drag {
        #[unsafe(method(draggingDestinationWindow))]
        fn window(&self) -> *const NSWindow {
            Retained::as_ptr(&self.ivars().window)
        }
        #[unsafe(method(draggingSourceOperationMask))]
        fn mask(&self) -> usize {
            1 // copy
        }
        #[unsafe(method(draggingLocation))]
        fn location(&self) -> NSPoint {
            self.ivars().at.get()
        }
        #[unsafe(method(draggedImageLocation))]
        fn image_location(&self) -> NSPoint {
            self.ivars().at.get()
        }
        #[unsafe(method(draggedImage))]
        fn image(&self) -> *const AnyObject {
            std::ptr::null()
        }
        #[unsafe(method(draggingPasteboard))]
        fn board(&self) -> *const AnyObject {
            Retained::as_ptr(&self.ivars().board)
        }
        #[unsafe(method(draggingSource))]
        fn source(&self) -> *const AnyObject {
            std::ptr::null()
        }
        #[unsafe(method(draggingSequenceNumber))]
        fn number(&self) -> isize {
            self.ivars().number
        }
        #[unsafe(method(draggingFormation))]
        fn formation(&self) -> isize {
            0
        }
        #[unsafe(method(setDraggingFormation:))]
        fn set_formation(&self, _: isize) {}
        #[unsafe(method(animatesToDestination))]
        fn animates(&self) -> Bool {
            Bool::NO
        }
        #[unsafe(method(setAnimatesToDestination:))]
        fn set_animates(&self, _: Bool) {}
        #[unsafe(method(numberOfValidItemsForDrop))]
        fn items(&self) -> isize {
            1
        }
        #[unsafe(method(setNumberOfValidItemsForDrop:))]
        fn set_items(&self, _: isize) {}
        /// WebKit looks for promised files this way; there are none here.
        #[unsafe(method(enumerateDraggingItemsWithOptions:forView:classes:searchOptions:usingBlock:))]
        fn items_each(
            &self,
            _: usize,
            _: *const AnyObject,
            _: *const AnyObject,
            _: *const AnyObject,
            _: *const std::ffi::c_void,
        ) {
        }
        /// Says what is missing here before AppKit ends the app over it.
        #[unsafe(method(doesNotRecognizeSelector:))]
        fn missing(&self, s: objc2::runtime::Sel) {
            eprintln!("[livepad] the test drag has no {s}");
            let _: () = unsafe { msg_send![super(self), doesNotRecognizeSelector: s] };
        }
        #[unsafe(method(springLoadingHighlight))]
        fn highlight(&self) -> isize {
            0
        }
    }
);

thread_local! {
    static DRAG: RefCell<Option<Retained<Drag>>> = const { RefCell::new(None) };
    static COUNT: Cell<isize> = const { Cell::new(100) };
}

/// A pasteboard of its own with a file on it, as the Finder gives one, or a picture's address, as a browser does.
fn board(a: &Value) -> Option<Retained<AnyObject>> {
    unsafe {
        let pb: Retained<AnyObject> =
            msg_send![AnyClass::get(c"NSPasteboard")?, pasteboardWithUniqueName];
        let _: isize = msg_send![&*pb, clearContents];
        let url_class = AnyClass::get(c"NSURL")?;
        if let Some(f) = a["file"].as_str() {
            let u: Retained<AnyObject> =
                msg_send![url_class, fileURLWithPath: &*NSString::from_str(f)];
            let list = NSArray::from_retained_slice(&[u]);
            let ok: Bool = msg_send![&*pb, writeObjects: &*list];
            return ok.as_bool().then_some(pb);
        }
        let address = a["url"].as_str()?;
        let html = format!("<img src=\"{address}\">");
        let set = |kind: &str, text: &str| {
            let _: Bool = msg_send![&*pb, setString: &*NSString::from_str(text), forType: &*NSString::from_str(kind)];
        };
        let kinds: Vec<_> = ["public.url", "public.html", "public.utf8-plain-text"]
            .iter()
            .map(|k| NSString::from_str(k))
            .collect();
        let kinds = NSArray::from_retained_slice(&kinds);
        let nobody: *const AnyObject = std::ptr::null();
        let _: isize = msg_send![&*pb, declareTypes: &*kinds, owner: nobody];
        set("public.url", address);
        set("public.html", &html);
        set("public.utf8-plain-text", address);
        Some(pb)
    }
}

/// One step: `{"step":"enter"|"move"|"drop","x":..,"y":..,"file":..|"url":..}`, x and y in the page's CSS px.
pub fn step(win: &WebviewWindow<Wry>, a: &Value, tx: Sender<Value>) {
    let a = a.clone();
    let _ = win.with_webview(move |v| {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let view: &NSView = unsafe { &*v.inner().cast::<NSView>() };
        let Some(window) = view.window() else { return };
        let (x, y) = (
            a["x"].as_f64().unwrap_or(0.0),
            a["y"].as_f64().unwrap_or(0.0),
        );
        let h = view.bounds().size.height;
        let at = NSPoint::new(x, if view.isFlipped() { y } else { h - y });
        let at = view.convertPoint_toView(at, None);
        let does: Bool =
            unsafe { msg_send![view, respondsToSelector: sel!(performDragOperation:)] };
        if !does.as_bool() {
            let _ = tx.send(json!({ "error": "the web view takes no drags" }));
            return;
        }
        let name = a["step"].as_str().unwrap_or("");
        if name == "enter" {
            let Some(board) = board(&a) else {
                let _ = tx.send(json!({ "error": "no pasteboard" }));
                return;
            };
            let number = COUNT.with(|c| {
                c.set(c.get() + 1);
                c.get()
            });
            let d = Drag::alloc(mtm).set_ivars(Ivars {
                at: Cell::new(at),
                window,
                board,
                number,
            });
            let d: Retained<Drag> = unsafe { msg_send![super(d), init] };
            DRAG.with(|s| *s.borrow_mut() = Some(d));
        }
        let Some(d) = DRAG.with(|s| s.borrow().clone()) else {
            let _ = tx.send(json!({ "error": "nothing is dragged" }));
            return;
        };
        d.ivars().at.set(at);
        // AppKit's complaints come as Objective-C exceptions; one that got out of here would end the app
        let out = objc2::exception::catch(std::panic::AssertUnwindSafe(|| unsafe {
            match name {
                "enter" => {
                    let op: usize = msg_send![view, draggingEntered: &*d];
                    json!({ "operation": op })
                }
                "move" => {
                    let op: usize = msg_send![view, draggingUpdated: &*d];
                    json!({ "operation": op })
                }
                _ => {
                    let ready: Bool = msg_send![view, prepareForDragOperation: &*d];
                    let took: Bool = msg_send![view, performDragOperation: &*d];
                    let can: Bool =
                        msg_send![view, respondsToSelector: sel!(concludeDragOperation:)];
                    if can.as_bool() {
                        let _: () = msg_send![view, concludeDragOperation: &*d];
                    }
                    json!({ "ready": ready.as_bool(), "took": took.as_bool() })
                }
            }
        }))
        .unwrap_or_else(|e| json!({ "error": format!("{name}: {e:?}") }));
        let _ = tx.send(out);
    });
}
