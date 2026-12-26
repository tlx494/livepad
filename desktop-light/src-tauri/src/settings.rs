//! desktop.json in the app's data folder: port, a server on another computer,
//! the global shortcuts and the overlay's bounds per display. The same file
//! format as the Electron app's. Unknown or bad fields fall back to the
//! defaults; the file is rewritten only by the app.

use crate::geometry::{rect, Rect};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use url::Url;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shortcuts {
    pub pop_out: String,
    pub click_through: String,
    pub hide: String,
    pub capture: String,
}

impl Default for Shortcuts {
    fn default() -> Self {
        let s = |k: &str| format!("CmdOrCtrl+Alt+Shift+{k}");
        Shortcuts {
            pop_out: s("O"),
            click_through: s("T"),
            hide: s("H"),
            capture: s("C"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct SavedOverlay {
    #[serde(flatten)]
    pub bounds: Rect,
    pub opacity: f64,
}

/// How the overlay leaves the captured frame: left out by the system, or hidden for the frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CaptureMode {
    Protect,
    Hide,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Remote {
    pub host: String,
    pub token: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlaySettings {
    /// keyed by the display's name and size
    pub by_display: BTreeMap<String, SavedOverlay>,
    pub capture_mode: CaptureMode,
    /// written since the page is solid by default; a see-through setting from a
    /// file without it is let go, once
    pub solid_default: bool,
}

/// Another program held `instead_of`, so the app's own server listens on `port`
/// from then on: a phone that is paired finds it at the same address again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnPort {
    pub instead_of: u16,
    pub port: u16,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettings {
    /// where this computer's server listens (and where the app looks for one)
    pub port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub own_port: Option<OwnPort>,
    /// a server on another computer; when set the app uses it instead of this computer's
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<Remote>,
    /// accelerators such as CmdOrCtrl+Alt+Shift+O; an empty string turns one off
    pub shortcuts: Shortcuts,
    pub overlay: OverlaySettings,
    /// the Mac: draw at the display's full rate instead of WebKit's 60 a second
    pub high_refresh: bool,
}

pub const DEFAULT_PORT: u16 = 7777;

impl Default for DesktopSettings {
    fn default() -> Self {
        DesktopSettings {
            port: DEFAULT_PORT,
            own_port: None,
            remote: None,
            shortcuts: Shortcuts::default(),
            overlay: OverlaySettings {
                by_display: BTreeMap::new(),
                capture_mode: CaptureMode::Protect,
                solid_default: true,
            },
            high_refresh: true,
        }
    }
}

fn port_of(v: &Value) -> Option<u16> {
    let n = v.as_f64()?;
    (n.fract() == 0.0 && n > 0.0 && n < 65536.0).then_some(n as u16)
}

pub fn parse_settings(raw: &Value) -> DesktopSettings {
    let mut s = DesktopSettings::default();
    if let Some(p) = port_of(&raw["port"]) {
        s.port = p;
    }
    if let (Some(instead_of), Some(port)) = (
        port_of(&raw["ownPort"]["insteadOf"]),
        port_of(&raw["ownPort"]["port"]),
    ) {
        s.own_port = Some(OwnPort { instead_of, port });
    }
    if let (Some(h), Some(t)) = (
        raw["remote"]["host"].as_str(),
        raw["remote"]["token"].as_str(),
    ) {
        if let (Some(host), false) = (normalize_host(h), t.trim().is_empty()) {
            s.remote = Some(Remote {
                host,
                token: t.trim().into(),
            });
        }
    }
    let sc = &raw["shortcuts"];
    for (k, slot) in [
        ("popOut", &mut s.shortcuts.pop_out),
        ("clickThrough", &mut s.shortcuts.click_through),
        ("hide", &mut s.shortcuts.hide),
        ("capture", &mut s.shortcuts.capture),
    ] {
        if let Some(v) = sc[k].as_str() {
            *slot = v.trim().into();
        }
    }
    match raw["overlay"]["captureMode"].as_str() {
        Some("hide") => s.overlay.capture_mode = CaptureMode::Hide,
        Some("protect") => s.overlay.capture_mode = CaptureMode::Protect,
        _ => {}
    }
    if let Some(m) = raw["overlay"]["byDisplay"].as_object() {
        for (id, b) in m {
            let n = |k: &str| b[k].as_f64().filter(|v| v.is_finite());
            if let (Some(x), Some(y), Some(w), Some(h)) = (n("x"), n("y"), n("width"), n("height"))
            {
                if w > 0.0 && h > 0.0 {
                    let opacity = if raw["overlay"]["solidDefault"] == true {
                        clamp_opacity(n("opacity").unwrap_or(1.0))
                    } else {
                        1.0
                    };
                    s.overlay.by_display.insert(
                        id.clone(),
                        SavedOverlay {
                            bounds: rect(x, y, w, h),
                            opacity,
                        },
                    );
                }
            }
        }
    }
    if let Some(b) = raw["highRefresh"].as_bool() {
        s.high_refresh = b;
    }
    s
}

/// The first start beside the Electron app: what to take over from its
/// desktop.json. Its overlay bounds stay behind: they are keyed by Electron's
/// display numbers.
pub fn carry_over(electron: &Value) -> DesktopSettings {
    let mut keep = Map::new();
    for k in ["port", "remote", "shortcuts"] {
        if let Some(v) = electron.get(k) {
            keep.insert(k.into(), v.clone());
        }
    }
    parse_settings(&Value::Object(keep))
}

pub fn to_text(s: &DesktopSettings) -> String {
    serde_json::to_string_pretty(&json!(s)).unwrap_or_default() + "\n"
}

pub fn clamp_opacity(v: f64) -> f64 {
    if v.is_finite() {
        v.clamp(0.2, 1.0)
    } else {
        1.0
    }
}

/// "192.168.1.20", "http://192.168.1.20:7777/" -> "192.168.1.20:7777"; None when it is not a host.
pub fn normalize_host(input: &str) -> Option<String> {
    let h = input.trim();
    if h.is_empty() {
        return None;
    }
    let has_scheme = h
        .split_once("://")
        .is_some_and(|(s, _)| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphabetic()));
    let u = if has_scheme {
        Url::parse(h)
    } else {
        Url::parse(&format!("http://{h}"))
    }
    .ok()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    let host = u.host_str().filter(|h| !h.is_empty())?;
    Some(format!("{host}:{}", u.port().unwrap_or(DEFAULT_PORT)))
}

/// A pairing link (livepad://pair?host=...&code=..., with token= from before
/// round 8) or a web address with the token in its hash
/// (http://host:port/#token=...). A code goes where the token goes: `connect_to`
/// exchanges it.
pub fn parse_pair_link(input: &str) -> Option<Remote> {
    let u = Url::parse(input.trim()).ok()?;
    let (host, token) = match u.scheme() {
        "livepad" => {
            let q = |k: &str| {
                u.query_pairs()
                    .find(|(a, _)| a == k)
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or_default()
            };
            let key = Some(q("token")).filter(|k| !k.trim().is_empty());
            (normalize_host(&q("host")), key.unwrap_or_else(|| q("code")))
        }
        "http" | "https" => {
            let frag = u.fragment().unwrap_or("");
            let token = url::form_urlencoded::parse(frag.as_bytes())
                .find(|(k, _)| k == "token")
                .map(|(_, v)| v.into_owned())
                .unwrap_or_default();
            let host = u.port().map_or(u.host_str()?.to_string(), |p| {
                format!("{}:{p}", u.host_str().unwrap_or(""))
            });
            (normalize_host(&host), token)
        }
        _ => return None,
    };
    let token = token.trim().to_string();
    (!token.is_empty()).then_some(Remote { host: host?, token })
}

#[cfg(test)]
mod tests {
    use super::*;

    mod parse {
        use super::*;
        #[test]
        fn gives_the_defaults_for_nothing_or_junk() {
            assert_eq!(parse_settings(&Value::Null), DesktopSettings::default());
            assert_eq!(parse_settings(&json!("x")), DesktopSettings::default());
            assert_eq!(
                parse_settings(&json!({ "port": "7777", "shortcuts": 3, "overlay": [] })),
                DesktopSettings::default()
            );
        }
        #[test]
        fn keeps_valid_fields_and_drops_bad_ones() {
            let s = parse_settings(&json!({
                "port": 7800,
                "remote": { "host": "http://192.168.1.20:7777/", "token": " abc " },
                "shortcuts": { "popOut": "Alt+P", "clickThrough": "", "hide": 4 },
                "overlay": { "captureMode": "hide", "solidDefault": true, "byDisplay": { "1": { "x": 1, "y": 2, "width": 300, "height": 200, "opacity": 0.05 }, "2": { "x": 1 } } },
            }));
            assert_eq!(s.port, 7800);
            assert_eq!(
                s.remote,
                Some(Remote {
                    host: "192.168.1.20:7777".into(),
                    token: "abc".into()
                })
            );
            assert_eq!(
                s.shortcuts,
                Shortcuts {
                    pop_out: "Alt+P".into(),
                    click_through: "".into(),
                    ..Shortcuts::default()
                }
            );
            assert_eq!(s.overlay.capture_mode, CaptureMode::Hide);
            assert_eq!(s.overlay.by_display.len(), 1);
            assert_eq!(
                s.overlay.by_display["1"],
                SavedOverlay {
                    bounds: rect(1.0, 2.0, 300.0, 200.0),
                    opacity: 0.2
                }
            );
        }
        #[test]
        fn a_see_through_setting_from_before_is_let_go_once() {
            let old = json!({ "overlay": { "byDisplay": { "1": { "x": 1, "y": 2, "width": 300, "height": 200, "opacity": 0.4 } } } });
            let mut s = parse_settings(&old);
            assert_eq!(s.overlay.by_display["1"].opacity, 1.0);
            assert_eq!(s.overlay.by_display["1"].bounds.width, 300.0);
            s.overlay.by_display.get_mut("1").unwrap().opacity = 0.4;
            let again = parse_settings(&serde_json::from_str(&to_text(&s)).unwrap());
            assert_eq!(again.overlay.by_display["1"].opacity, 0.4);
        }
        #[test]
        fn the_own_servers_other_port_is_kept_or_dropped_whole() {
            let s = parse_settings(&json!({ "ownPort": { "insteadOf": 7777, "port": 7778 } }));
            assert_eq!(
                s.own_port,
                Some(OwnPort {
                    instead_of: 7777,
                    port: 7778
                })
            );
            assert_eq!(
                parse_settings(&serde_json::from_str(&to_text(&s)).unwrap()),
                s
            );
            for bad in [
                json!({ "port": 7778 }),
                json!(7778),
                json!({ "insteadOf": 1, "port": 0 }),
            ] {
                assert_eq!(parse_settings(&json!({ "ownPort": bad })).own_port, None);
            }
            assert!(!to_text(&DesktopSettings::default()).contains("ownPort"));
        }
        #[test]
        fn refuses_a_port_out_of_range() {
            assert_eq!(parse_settings(&json!({ "port": 70000 })).port, 7777);
            assert_eq!(parse_settings(&json!({ "port": 7.5 })).port, 7777);
            assert_eq!(parse_settings(&json!({ "port": 0 })).port, 7777);
        }
        #[test]
        fn default_shortcuts_are_the_reviews() {
            let s = DesktopSettings::default().shortcuts;
            assert_eq!(
                (
                    s.pop_out.as_str(),
                    s.click_through.as_str(),
                    s.hide.as_str(),
                    s.capture.as_str()
                ),
                (
                    "CmdOrCtrl+Alt+Shift+O",
                    "CmdOrCtrl+Alt+Shift+T",
                    "CmdOrCtrl+Alt+Shift+H",
                    "CmdOrCtrl+Alt+Shift+C"
                )
            );
        }
        #[test]
        fn what_it_writes_it_reads_back_in_the_electron_apps_format() {
            let mut s = parse_settings(
                &json!({ "remote": { "host": "10.0.0.2", "token": "t" }, "highRefresh": false }),
            );
            s.overlay.by_display.insert(
                "Built-in 1728x1117".into(),
                SavedOverlay {
                    bounds: rect(1.0, 2.0, 300.0, 200.0),
                    opacity: 0.6,
                },
            );
            let v: Value = serde_json::from_str(&to_text(&s)).unwrap();
            assert_eq!(v["shortcuts"]["popOut"], "CmdOrCtrl+Alt+Shift+O");
            assert_eq!(v["overlay"]["captureMode"], "protect");
            assert_eq!(
                v["overlay"]["byDisplay"]["Built-in 1728x1117"]["opacity"],
                0.6
            );
            assert_eq!(v["highRefresh"], false);
            assert_eq!(parse_settings(&v), s);
            assert!(
                serde_json::from_str::<Value>(&to_text(&DesktopSettings::default()))
                    .unwrap()
                    .get("remote")
                    .is_none()
            );
        }
        #[test]
        fn first_start_takes_port_remote_and_shortcuts_from_the_electron_app() {
            let s = carry_over(&json!({
                "port": 7801,
                "remote": { "host": "192.168.1.9:7777", "token": "r" },
                "shortcuts": { "hide": "" },
                "overlay": { "captureMode": "hide", "byDisplay": { "69734662": { "x": 1, "y": 2, "width": 300, "height": 200, "opacity": 1 } } },
            }));
            assert_eq!(s.port, 7801);
            assert_eq!(s.remote.unwrap().host, "192.168.1.9:7777");
            assert_eq!(s.shortcuts.hide, "");
            assert!(s.overlay.by_display.is_empty());
            assert_eq!(s.overlay.capture_mode, CaptureMode::Protect);
        }
    }

    mod hosts_and_pairing_links {
        use super::*;
        fn pair(h: &str, t: &str) -> Option<Remote> {
            Some(Remote {
                host: h.into(),
                token: t.into(),
            })
        }
        #[test]
        fn normalizes_hosts_with_the_default_port() {
            assert_eq!(
                normalize_host("192.168.1.20").as_deref(),
                Some("192.168.1.20:7777")
            );
            assert_eq!(
                normalize_host("mac.local:7800").as_deref(),
                Some("mac.local:7800")
            );
            assert_eq!(
                normalize_host("http://10.0.0.2:7777/pair").as_deref(),
                Some("10.0.0.2:7777")
            );
            assert_eq!(normalize_host(""), None);
            assert_eq!(normalize_host("ftp://x"), None);
        }
        #[test]
        fn reads_a_livepad_pair_link() {
            assert_eq!(
                parse_pair_link(
                    "livepad://pair?host=192.168.1.20%3A7777&name=mac.local%3A7777&token=abc123"
                ),
                pair("192.168.1.20:7777", "abc123")
            );
        }
        #[test]
        fn reads_a_link_with_a_one_time_code() {
            assert_eq!(
                parse_pair_link(
                    "livepad://pair?host=192.168.1.20%3A7777&code=AbCdEfGhIjKlMnOpQrStU-"
                ),
                pair("192.168.1.20:7777", "AbCdEfGhIjKlMnOpQrStU-")
            );
        }
        #[test]
        fn reads_a_web_address_with_the_token_in_its_hash() {
            assert_eq!(
                parse_pair_link("http://192.168.1.20:7777/#token=abc123"),
                pair("192.168.1.20:7777", "abc123")
            );
        }
        #[test]
        fn refuses_other_text() {
            assert_eq!(parse_pair_link("hello"), None);
            assert_eq!(parse_pair_link("livepad://pair?host=x"), None);
            assert_eq!(parse_pair_link("http://192.168.1.20:7777/"), None);
        }
        #[test]
        fn clamps_opacity_to_20_to_100_percent() {
            assert_eq!(clamp_opacity(0.0), 0.2);
            assert_eq!(clamp_opacity(2.0), 1.0);
            assert_eq!(clamp_opacity(0.5), 0.5);
            assert_eq!(clamp_opacity(f64::NAN), 1.0);
        }
    }
}
