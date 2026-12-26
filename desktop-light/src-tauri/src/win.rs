//! Windows' own calls for the overlay. All of them leave the keyboard where it
//! is; Tauri's show() and its click-through switch can bring a window forward.

use crate::geometry::Rect;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{WebviewWindow, Wry};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetLastInputInfo, LASTINPUTINFO, VK_LBUTTON, VK_RBUTTON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, GetSystemMetrics, GetWindowLongPtrW, GetWindowRect,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_TOPMOST, SM_SWAPBUTTON,
    SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_HIDE,
    SW_SHOWNOACTIVATE, WS_EX_LAYERED, WS_EX_TRANSPARENT,
};

fn raw(w: &WebviewWindow<Wry>) -> Option<HWND> {
    w.hwnd().ok().map(|h| HWND(h.0))
}

pub fn number(w: &WebviewWindow<Wry>) -> i64 {
    raw(w).map_or(0, |h| h.0 as i64)
}

pub fn show_inactive(w: &WebviewWindow<Wry>) {
    if let Some(h) = raw(w) {
        unsafe {
            let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(
                h,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            );
        }
    }
}

pub fn hide(w: &WebviewWindow<Wry>) {
    if let Some(h) = raw(w) {
        let _ = unsafe { ShowWindow(h, SW_HIDE) };
    }
}

/// Physical pixels.
pub fn set_bounds(w: &WebviewWindow<Wry>, b: Rect) {
    if let Some(h) = raw(w) {
        let _ = unsafe {
            SetWindowPos(
                h,
                Some(HWND_TOPMOST),
                b.x as i32,
                b.y as i32,
                b.width as i32,
                b.height as i32,
                SWP_NOACTIVATE,
            )
        };
    }
}

/// Clicks go to whatever is under the window.
pub fn set_ignore_input(w: &WebviewWindow<Wry>, ignore: bool) {
    let Some(h) = raw(w) else { return };
    let flags = (WS_EX_TRANSPARENT | WS_EX_LAYERED).0 as isize;
    unsafe {
        let now = GetWindowLongPtrW(h, GWL_EXSTYLE);
        let next = if ignore { now | flags } else { now & !flags };
        if next != now {
            SetWindowLongPtrW(h, GWL_EXSTYLE, next);
        }
    }
}

pub fn is_foreground(w: &WebviewWindow<Wry>) -> bool {
    raw(w).is_some_and(|h| unsafe { GetForegroundWindow() } == h)
}

/// Milliseconds since the last real input. Windows does not say which kind.
pub fn last_input() -> Option<i64> {
    let mut i = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    unsafe {
        GetLastInputInfo(&mut i)
            .as_bool()
            .then(|| GetTickCount().wrapping_sub(i.dwTime) as i64)
    }
}

/// The window goes where the pointer goes until the button is let go. Done here
/// and not by Windows' own title-bar move, so that it never asks for the keyboard.
pub fn follow_pointer(w: &WebviewWindow<Wry>, done: impl FnOnce((i32, i32)) + Send + 'static) {
    static MOVING: AtomicBool = AtomicBool::new(false);
    let Some(h) = raw(w).map(|h| h.0 as isize) else {
        return;
    };
    if MOVING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let by = unsafe { follow(HWND(h as *mut _)) };
        MOVING.store(false, Ordering::SeqCst);
        done(by);
    });
}

/// How far it went, in physical pixels.
unsafe fn follow(h: HWND) -> (i32, i32) {
    let (mut from, mut r) = (POINT::default(), RECT::default());
    if GetCursorPos(&mut from).is_err() || GetWindowRect(h, &mut r).is_err() {
        return (0, 0);
    }
    // the first button, whichever hand it is under
    let button = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
        VK_RBUTTON
    } else {
        VK_LBUTTON
    };
    let flags = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS;
    let mut last = (0, 0);
    while GetAsyncKeyState(button.0 as i32) < 0 {
        let mut p = POINT::default();
        if GetCursorPos(&mut p).is_err() {
            return last;
        }
        let d = (p.x - from.x, p.y - from.y);
        if d != last {
            if SetWindowPos(h, None, r.left + d.0, r.top + d.1, 0, 0, flags).is_err() {
                return last;
            }
            last = d;
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    last
}
