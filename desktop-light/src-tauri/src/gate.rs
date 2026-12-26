//! Guards: which pages may use the host seam, when a capture is allowed, and
//! which permissions a page gets. Pure.

use crate::geometry::{contains, Rect};
use url::Url;

/// "http://127.0.0.1:7777" of an address; None for anything without a web origin.
pub fn origin_of(url: &str) -> Option<String> {
    let u = Url::parse(url).ok()?;
    if !matches!(u.scheme(), "http" | "https" | "ws" | "wss" | "ftp") {
        return None;
    }
    let o = u.origin();
    o.is_tuple().then(|| o.ascii_serialization())
}

/// Every command: the calling page must be on the chosen server's origin.
pub fn sender_allowed(sender: Option<&str>, chosen: Option<&str>) -> bool {
    matches!((sender, chosen), (Some(s), Some(c)) if s == c)
}

/// Navigation and new windows: only to the chosen server's origin.
pub fn navigation_allowed(url: &str, chosen: Option<&str>) -> bool {
    sender_allowed(origin_of(url).as_deref(), chosen)
}

/// The pages the client links to: where the three keys are made, and LivePad's own.
const LINKED: [&str; 4] = [
    "console.runpod.io",
    "platform.claude.com",
    "console.deepgram.com",
    "danielodea.com",
];

/// A new window is always refused; the address goes to the person's own
/// browser when it is one of the pages above. The host is compared whole, so a
/// look-alike is refused.
pub fn for_the_browser(url: &str) -> bool {
    Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.username().is_empty()
            && u.password().is_none()
            && u.port().is_none()
            && u.host_str().is_some_and(|h| LINKED.contains(&h))
    })
}

/// Capture what is under: only within `window_ms` of a real input in the overlay, the shortcut or the tray.
#[derive(Debug)]
pub struct InputClock {
    last: Option<i64>,
    window_ms: i64,
}

impl InputClock {
    pub fn new(window_ms: i64) -> Self {
        InputClock {
            last: None,
            window_ms,
        }
    }
    pub fn mark(&mut self, now: i64) {
        self.last = Some(self.last.map_or(now, |l| l.max(now)));
    }
    pub fn allowed(&self, now: i64) -> bool {
        self.last
            .is_some_and(|l| (0..=self.window_ms).contains(&(now - l)))
    }
    #[cfg(feature = "e2e")]
    pub fn last(&self) -> Option<i64> {
        self.last
    }
}

/// What the system says about the last real input. The page is never asked:
/// anything it says could be made up by a script in it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SystemInput {
    /// since the last mouse, pen or touch press or release
    pub pointer_ms: Option<i64>,
    /// since the last key press
    pub key_ms: Option<i64>,
    /// in logical pixels, like the window's bounds
    pub pointer: Option<(f64, f64)>,
    /// the overlay has the keyboard
    pub overlay_has_keyboard: bool,
}

/// How long ago the last real input in the overlay was: a press with the
/// pointer over it, or a key while it has the keyboard. Inputs anywhere else
/// do not count.
pub fn input_in_overlay(i: SystemInput, overlay: Rect) -> Option<i64> {
    let press = i
        .pointer_ms
        .filter(|_| i.pointer.is_some_and(|p| contains(overlay, p)));
    let key = i.key_ms.filter(|_| i.overlay_has_keyboard);
    [press, key]
        .into_iter()
        .flatten()
        .filter(|ms| *ms >= 0)
        .min()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Permission {
    Microphone,
    Camera,
    /// No web view asks the shell about this one; the rule stands should one start to.
    #[allow(dead_code)]
    ClipboardWrite,
    Other,
}

/// Permission requests (review 3, decision 24): the microphone for the chosen
/// server's origin, clipboard writes for the same origin (the export sheet's
/// Copy), everything else refused. A request for microphone and camera
/// together asks twice, and the camera's no settles it.
pub fn permission_allowed(p: Permission, page: Option<&str>, chosen: Option<&str>) -> bool {
    sender_allowed(page, chosen) && matches!(p, Permission::Microphone | Permission::ClipboardWrite)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_pages_the_client_links_to_go_to_the_browser() {
        for ok in [
            "https://console.runpod.io/user/settings?tab=keys#new",
            "https://platform.claude.com/settings/keys",
            "https://console.deepgram.com/",
            "https://danielodea.com/livepad/",
            "HTTPS://DanielODea.com/livepad/",
        ] {
            assert!(for_the_browser(ok), "{ok}");
        }
        for no in [
            "http://danielodea.com/livepad/",
            "https://danielodea.com.evil.example/",
            "https://evil.example/danielodea.com",
            "https://evil-danielodea.com/",
            "https://www.danielodea.com/",
            "https://danielodea.com./",
            "https://console.runpod.io@evil.example/",
            "https://me@danielodea.com/",
            "https://me:pw@danielodea.com/",
            "https://:pw@danielodea.com/",
            "https://danielodea.com:8443/",
            "https://d\u{0430}nielodea.com/",
            "https://example.com/",
            "file:///Applications/Calculator.app",
            "file://danielodea.com/x",
            "javascript:alert(1)//https://danielodea.com/",
            "data:text/html,https://danielodea.com/",
            "x-apple.systempreferences:",
            "ms-settings://danielodea.com/",
            "danielodea.com",
            "",
        ] {
            assert!(!for_the_browser(no), "{no}");
        }
    }
    use crate::geometry::rect;

    const CHOSEN: &str = "http://127.0.0.1:7777";

    mod origin_checks {
        use super::*;
        #[test]
        fn origin_of_an_address() {
            assert_eq!(
                origin_of("http://127.0.0.1:7777/?view=overlay#token=x").as_deref(),
                Some(CHOSEN)
            );
            assert_eq!(origin_of("file:///Applications/x.html"), None);
            assert_eq!(origin_of("tauri://localhost/message.html"), None);
            assert_eq!(origin_of("nonsense"), None);
            assert_eq!(origin_of(""), None);
        }
        #[test]
        fn every_command_only_the_chosen_servers_origin() {
            let c = Some(CHOSEN);
            assert!(sender_allowed(Some(CHOSEN), c));
            assert!(!sender_allowed(Some("http://127.0.0.1:7778"), c));
            assert!(!sender_allowed(Some("http://localhost:7777"), c));
            assert!(!sender_allowed(Some("https://evil.example"), c));
            assert!(!sender_allowed(Some("null"), c));
            assert!(!sender_allowed(None, c));
            assert!(!sender_allowed(Some(CHOSEN), None));
            assert!(!sender_allowed(None, None));
        }
        #[test]
        fn navigation_and_new_windows_only_the_chosen_origin() {
            assert!(navigation_allowed(
                "http://127.0.0.1:7777/pair",
                Some(CHOSEN)
            ));
            assert!(!navigation_allowed("https://example.com/", Some(CHOSEN)));
            assert!(!navigation_allowed(
                "http://127.0.0.1:7777@evil.example/",
                Some(CHOSEN)
            ));
            assert!(!navigation_allowed("file:///etc/passwd", Some(CHOSEN)));
            assert!(!navigation_allowed("http://127.0.0.1:7777/", None));
        }
    }

    mod capture_gate {
        use super::*;
        const OVERLAY: Rect = rect(960.0, 540.0, 480.0, 360.0);
        const OVER: Option<(f64, f64)> = Some((1000.0, 600.0));
        #[test]
        fn allows_a_capture_only_within_a_second_of_a_real_input() {
            let mut c = InputClock::new(1000);
            assert!(!c.allowed(5000));
            c.mark(5000);
            assert!(c.allowed(5000));
            assert!(c.allowed(6000));
            assert!(!c.allowed(6001));
            assert!(!c.allowed(4999));
        }
        #[test]
        fn a_press_counts_only_with_the_pointer_over_the_overlay() {
            let i = SystemInput {
                pointer_ms: Some(80),
                pointer: OVER,
                ..Default::default()
            };
            assert_eq!(input_in_overlay(i, OVERLAY), Some(80));
            assert_eq!(
                input_in_overlay(
                    SystemInput {
                        pointer: Some((10.0, 10.0)),
                        ..i
                    },
                    OVERLAY
                ),
                None
            );
            assert_eq!(
                input_in_overlay(SystemInput { pointer: None, ..i }, OVERLAY),
                None
            );
        }
        #[test]
        fn a_key_press_counts_only_while_the_overlay_has_the_keyboard() {
            // Enter on Send, with the pointer somewhere else
            let i = SystemInput {
                key_ms: Some(40),
                pointer: Some((10.0, 10.0)),
                overlay_has_keyboard: true,
                ..Default::default()
            };
            assert_eq!(input_in_overlay(i, OVERLAY), Some(40));
            assert_eq!(
                input_in_overlay(
                    SystemInput {
                        overlay_has_keyboard: false,
                        pointer: OVER,
                        ..i
                    },
                    OVERLAY
                ),
                None
            );
        }
        #[test]
        fn a_click_on_send_passes_the_gate_and_an_old_one_does_not() {
            let now = 100_000;
            for (ago, ok) in [
                (0, true),
                (350, true),
                (1000, true),
                (1001, false),
                (9000, false),
            ] {
                let mut c = InputClock::new(1000);
                let i = SystemInput {
                    pointer_ms: Some(ago),
                    pointer: OVER,
                    ..Default::default()
                };
                if let Some(ms) = input_in_overlay(i, OVERLAY) {
                    c.mark(now - ms);
                }
                assert_eq!(c.allowed(now), ok, "{ago} ms ago");
            }
        }
        #[test]
        fn an_older_input_never_takes_back_a_newer_mark() {
            let mut c = InputClock::new(1000);
            c.mark(5000); // the shortcut
            c.mark(1000); // what the system says about the mouse
            assert!(c.allowed(5500));
        }
    }

    mod permissions {
        use super::*;
        #[test]
        fn microphone_for_the_chosen_origin_only() {
            let c = Some(CHOSEN);
            assert!(permission_allowed(Permission::Microphone, c, c));
            assert!(!permission_allowed(Permission::Camera, c, c));
            assert!(!permission_allowed(
                Permission::Microphone,
                Some("https://evil.example"),
                c
            ));
            assert!(!permission_allowed(Permission::Microphone, None, c));
        }
        #[test]
        fn everything_else_refused_except_clipboard_writes_from_the_chosen_origin() {
            let c = Some(CHOSEN);
            assert!(!permission_allowed(Permission::Other, c, c));
            assert!(permission_allowed(Permission::ClipboardWrite, c, c));
            assert!(!permission_allowed(
                Permission::ClipboardWrite,
                Some("https://evil.example"),
                c
            ));
        }
        #[test]
        fn nothing_before_a_server_is_chosen() {
            for p in [
                Permission::Microphone,
                Permission::Camera,
                Permission::ClipboardWrite,
                Permission::Other,
            ] {
                assert!(!permission_allowed(p, Some(CHOSEN), None));
                assert!(!permission_allowed(p, None, None));
            }
        }
    }
}
