//! The Mac: everything on screen below the overlay's window, in one call
//! (docs/architecture-review-4.md, section 5). The symbols are looked up at run
//! time, because Apple's current headers no longer offer them.

use super::{on_screen, Job, Picture, HIDE_WAIT};
use crate::geometry::Rect;
use crate::settings::CaptureMode;
use core_graphics::base::kCGImageAlphaPremultipliedLast;
use core_graphics::color_space::{kCGColorSpaceSRGB, CGColorSpace};
use core_graphics::context::CGContext;
use core_graphics::geometry::{CGPoint, CGRect, CGSize};
use core_graphics::image::CGImage;
use foreign_types::ForeignType;
use std::ffi::{c_char, c_void};

type RawImage = *mut core_graphics::sys::CGImage;
type BelowWindow = unsafe extern "C" fn(CGRect, u32, u32, u32) -> RawImage;

const ON_SCREEN_ONLY: u32 = 1 << 0;
const BELOW_WINDOW: u32 = 1 << 2;
const BEST_RESOLUTION: u32 = 1 << 3;

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}
/// RTLD_DEFAULT: wherever the running program has it
const ANYWHERE: *mut c_void = -2isize as *mut c_void;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// Is screen recording allowed already? Never asks.
pub fn access() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() }
}

/// Shows the system's question (once; after that it only reports the answer).
pub fn request_access() -> bool {
    unsafe { CGRequestScreenCaptureAccess() }
}

fn window_list_image(r: Rect, options: u32, window: u32) -> Option<CGImage> {
    let f = unsafe { dlsym(ANYWHERE, c"CGWindowListCreateImage".as_ptr()) };
    if f.is_null() {
        return None;
    }
    let f: BelowWindow = unsafe { std::mem::transmute(f) };
    let bounds = CGRect::new(&CGPoint::new(r.x, r.y), &CGSize::new(r.width, r.height));
    let image = unsafe { f(bounds, options, window, BEST_RESOLUTION) };
    (!image.is_null())
        .then(|| unsafe { CGImage::from_ptr(image) })
        .filter(|i| i.width() > 0 && i.height() > 0)
}

pub fn take(job: &Job, crop: Rect, veil: &dyn Fn(bool)) -> Option<Picture> {
    let r = on_screen(job, crop, true);
    if job.mode == CaptureMode::Protect {
        if let Some(i) = window_list_image(r, BELOW_WINDOW, job.window as u32) {
            return pixels(&i, crop);
        }
    }
    veil(true);
    std::thread::sleep(HIDE_WAIT);
    let image = window_list_image(r, ON_SCREEN_ONLY, 0);
    veil(false);
    pixels(&image?, crop)
}

/// Drawn into memory of a known layout, in sRGB, at the crop's own size.
fn pixels(image: &CGImage, crop: Rect) -> Option<Picture> {
    let (w, h) = (crop.width as usize, crop.height as usize);
    let space = unsafe { CGColorSpace::create_with_name(kCGColorSpaceSRGB) }?;
    let mut ctx = CGContext::create_bitmap_context(
        None,
        w,
        h,
        8,
        w * 4,
        &space,
        kCGImageAlphaPremultipliedLast,
    );
    ctx.draw_image(
        CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(w as f64, h as f64)),
        image,
    );
    Some(Picture {
        width: w as u32,
        height: h as u32,
        rgba: ctx.data().to_vec(),
    })
}
