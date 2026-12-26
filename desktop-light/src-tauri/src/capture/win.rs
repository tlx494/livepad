//! Windows: the overlay is left out of captures for a moment
//! (WDA_EXCLUDEFROMCAPTURE), the region is copied from the screen, and the
//! flag goes off again. `captureMode: "hide"` takes the window away instead.

use super::{on_screen, Job, Picture, HIDE_WAIT, PROTECT_WAIT};
use crate::geometry::Rect;
use crate::settings::CaptureMode;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS,
    SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
};

pub fn take(job: &Job, crop: Rect, veil: &dyn Fn(bool)) -> Option<Picture> {
    let r = on_screen(job, crop, false);
    let hwnd = HWND(job.window as *mut _);
    // before Windows 10 2004 the flag does not exist: take the window away then
    let protected = job.mode == CaptureMode::Protect
        && unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) }.is_ok();
    if protected {
        std::thread::sleep(PROTECT_WAIT);
        let p = copy(r);
        let _ = unsafe { SetWindowDisplayAffinity(hwnd, WDA_NONE) };
        return p;
    }
    veil(true);
    std::thread::sleep(HIDE_WAIT);
    let p = copy(r);
    veil(false);
    p
}

fn copy(r: Rect) -> Option<Picture> {
    let (x, y, w, h) = (r.x as i32, r.y as i32, r.width as i32, r.height as i32);
    let mut rgba = vec![0u8; (w * h * 4) as usize];
    let mut info = BITMAPINFO {
        // a negative height: top row first
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let ok = unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(mem, bitmap.into());
        let copied = BitBlt(mem, 0, 0, w, h, Some(screen), x, y, SRCCOPY | CAPTUREBLT).is_ok();
        SelectObject(mem, old);
        let rows = if copied {
            GetDIBits(
                mem,
                bitmap,
                0,
                h as u32,
                Some(rgba.as_mut_ptr().cast()),
                &mut info,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        rows == h
    };
    if !ok {
        return None;
    }
    for p in rgba.chunks_exact_mut(4) {
        p.swap(0, 2);
        p[3] = 255;
    }
    Some(Picture {
        width: w as u32,
        height: h as u32,
        rgba,
    })
}
