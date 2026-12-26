//! The windows: main (the client, or a line from the shell), overlay, pair and
//! connect. Every page is locked to the chosen server's origin or to the app's
//! own files, and only main and overlay get the host seam.

use crate::gate::{for_the_browser, navigation_allowed, origin_of, permission_allowed, Permission};
use crate::geometry::{rect, size, test_bounds, Rect, Size};
use crate::overlay::{Display, HostState, EDGE};
use crate::shell::{Msg, Shared};
use crate::strings::t;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::mpsc::channel;
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::CapabilityBuilder;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{
    DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse,
};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Monitor, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

pub const MAIN: &str = "main";
pub const OVERLAY: &str = "overlay";
pub const PAIR: &str = "pair";
pub const CONNECT: &str = "connect";

const SEAM: &str = include_str!("../gen/seam.js");
/// wry's own switches, which setting any of ours replaces
#[cfg(windows)]
const WEBVIEW2_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

/// What the seam script knows before the page's first line runs.
#[derive(Clone, Debug, Default)]
pub struct Seam {
    pub origin: String,
    pub state: Option<HostState>,
    /// action name to label, registered ones only
    pub shortcuts: Vec<(String, String)>,
    /// the overlay's edge is the system's glass, not a plain one
    pub glass: bool,
}

/// The edge round the overlay's page, as the page hears of it; none in the main window.
pub fn frame(role: &str, glass: bool) -> Value {
    json!({ "width": if role == OVERLAY { EDGE } else { 0.0 }, "glass": glass })
}

pub fn caps(role: &str) -> Value {
    let o = role == OVERLAY;
    json!({ "popOut": true, "alwaysOnTop": true, "transparent": true, "clickThrough": o, "windowOpacity": o, "captureUnder": o, "resize": o })
}

/// The seam script with one window's values in it.
pub fn seam_script(role: &str, s: &Seam) -> String {
    let shortcuts: serde_json::Map<String, Value> = s
        .shortcuts
        .iter()
        .map(|(k, v)| (k.clone(), json!(v)))
        .collect();
    let state = s.state.unwrap_or(HostState {
        popped_out: false,
        click_through: false,
        window_opacity: 1.0,
    });
    let init = json!({ "origin": s.origin, "role": role, "caps": caps(role), "state": state, "shortcuts": shortcuts, "frame": frame(role, s.glass) });
    SEAM.replace("\"__LIVEPAD_INIT__\"", &init.to_string())
}

/// An address of the app's own files.
pub fn is_own_page(url: &str) -> bool {
    Url::parse(url).is_ok_and(|u| {
        u.scheme() == "tauri"
            || (u.scheme() == "http"
                && u.host_str() == Some("tauri.localhost")
                && u.port().is_none())
    })
}

/// The origin a window shows right now.
pub fn origin_of_window(w: &WebviewWindow) -> Option<String> {
    origin_of(w.url().ok()?.as_str())
}

/// Runs `f` on the main thread and waits for its answer. Never call it there.
pub fn on_main<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce(&AppHandle) -> T + Send + 'static,
) -> Option<T> {
    let (tx, rx) = channel();
    let a = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(f(&a));
    })
    .ok()?;
    rx.recv_timeout(Duration::from_secs(10)).ok()
}

/// Windows are built on the main thread on the Mac (WebKit's configuration
/// lives there) and off it on Windows (where building waits for it).
fn building<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce(&AppHandle) -> T + Send + 'static,
) -> Option<T> {
    if cfg!(target_os = "macos") {
        on_main(app, f)
    } else {
        Some(f(app))
    }
}

pub enum Page {
    /// the app's own file and its query
    Own(&'static str, Vec<(&'static str, String)>),
    Server(String),
}

pub struct Spec {
    pub label: &'static str,
    pub title: String,
    pub page: Page,
    /// inner size, centred; a shown test window goes bottom-right and small
    pub size: Size,
    pub min: Option<Size>,
    /// the overlay: exactly here, see-through, no frame
    pub floating: Option<Rect>,
    pub seam: Option<Seam>,
    /// the origin its pages must stay on
    pub origin: Option<String>,
    pub high_refresh: bool,
}

fn own_url(file: &str, query: &[(&str, String)]) -> PathBuf {
    let mut q = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in query {
        q.append_pair(k, v);
    }
    PathBuf::from(if query.is_empty() {
        file.to_string()
    } else {
        format!("{file}?{}", q.finish())
    })
}

/// The address of one of the app's own files, for a window that exists already.
pub fn own_address(file: &str, query: &[(&str, String)]) -> Option<Url> {
    let base = if cfg!(windows) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    Url::parse(base)
        .ok()?
        .join(own_url(file, query).to_str()?)
        .ok()
}

fn page_url(p: &Page) -> Option<WebviewUrl> {
    Some(match p {
        Page::Own(file, q) => WebviewUrl::App(own_url(file, q)),
        Page::Server(u) => WebviewUrl::External(Url::parse(u).ok()?),
    })
}

/// The main thread may ask this for every navigation, so it waits for nothing.
fn may_open(sh: &Shared, label: &str, url: &str, origin: Option<&str>) -> bool {
    let ok = if is_own_page(url) {
        label == CONNECT || (label == MAIN && sh.own_page.load(Ordering::SeqCst))
    } else {
        url == "about:blank" || navigation_allowed(url, origin)
    };
    // macOS asks here first for a link with target=_blank, and a refusal ends it:
    // the new window rule below is never reached
    if !ok && !to_the_browser(sh, label, url) {
        sh.log(&format!(
            "navigation refused: {} in {label}",
            origin_of(url).unwrap_or_else(|| "?".into())
        ));
    }
    ok
}

/// Opens `url` in the person's own browser when the main window asks for one of
/// the few pages LivePad links to. The window itself never goes there.
fn to_the_browser(sh: &Shared, label: &str, url: &str) -> bool {
    if label != MAIN || !for_the_browser(url) {
        return false;
    }
    sh.log(&format!(
        "for the browser: {}",
        origin_of(url).unwrap_or_default()
    ));
    // a test only says it would have
    if !sh.env.test {
        let url = url.to_string();
        std::thread::spawn(move || crate::outside::browse(&url));
    }
    true
}

/// Where a saved file goes: the Downloads folder, never over an existing file.
pub fn free_path(dir: &Path, name: &str, exists: &dyn Fn(&Path) -> bool) -> PathBuf {
    let clean = name
        .rsplit(['/', '\\'])
        .next()
        .filter(|n| !n.is_empty() && *n != "." && *n != "..")
        .unwrap_or("LivePad.png");
    let (stem, ext) = clean
        .rsplit_once('.')
        .map_or((clean, String::new()), |(s, e)| (s, format!(".{e}")));
    (1..)
        .map(|n| {
            dir.join(if n == 1 {
                clean.to_string()
            } else {
                format!("{stem} {n}{ext}")
            })
        })
        .find(|p| !exists(p))
        .unwrap_or_else(|| dir.join(clean))
}

pub fn build(sh: &Arc<Shared>, spec: Spec) -> Result<WebviewWindow, String> {
    let (app, sh) = (sh.app.clone(), sh.clone());
    building(&app, move |app| build_here(app, sh, spec))
        .unwrap_or_else(|| Err("the window was not made in time".into()))
}

fn build_here(app: &AppHandle, sh: Arc<Shared>, spec: Spec) -> Result<WebviewWindow, String> {
    let label = spec.label;
    let url = page_url(&spec.page).ok_or("bad address")?;
    let origin = spec.origin.clone();
    let mut b = WebviewWindowBuilder::new(app, label, url)
        .title(&spec.title)
        .visible(false)
        .focused(false)
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        // Tauri would keep every file dropped on the window; the page takes them, as in a browser
        .disable_drag_drop_handler()
        .on_navigation({
            let (sh, origin) = (sh.clone(), origin.clone());
            move |u| may_open(&sh, label, u.as_str(), origin.as_deref())
        })
        .on_new_window({
            let (sh, origin) = (sh.clone(), origin.clone());
            move |u, _| {
                if navigation_allowed(u.as_str(), origin.as_deref()) {
                    return NewWindowResponse::Allow;
                }
                if to_the_browser(&sh, label, u.as_str()) {
                    return NewWindowResponse::Deny;
                }
                sh.log(&format!(
                    "new window refused: {}",
                    origin_of(u.as_str()).unwrap_or_else(|| "?".into())
                ));
                NewWindowResponse::Deny
            }
        })
        .on_permission_request({
            let (sh, origin) = (sh.clone(), origin.clone());
            move |w, kind| {
                let p = match kind {
                    PermissionKind::Microphone => Permission::Microphone,
                    PermissionKind::Camera => Permission::Camera,
                    _ => Permission::Other,
                };
                // off the main thread url() would wait for it; here it is the main thread
                let page = w.url().ok().and_then(|u| origin_of(u.as_str()));
                if permission_allowed(p, page.as_deref(), origin.as_deref()) {
                    return PermissionResponse::Allow;
                }
                sh.log(&format!(
                    "permission refused: {p:?} for {}",
                    page.unwrap_or_else(|| "?".into())
                ));
                PermissionResponse::Deny
            }
        })
        .on_page_load({
            let sh = sh.clone();
            move |_, e| {
                if e.event() == PageLoadEvent::Finished {
                    sh.send(Msg::PageLoaded(label));
                }
            }
        })
        .on_download({
            let (sh, origin) = (sh.clone(), origin.clone());
            move |w, e| match e {
                DownloadEvent::Requested { destination, .. } => {
                    let page = w.url().ok().and_then(|u| origin_of(u.as_str()));
                    if page.is_none() || page != origin {
                        return false;
                    }
                    let name = destination
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    let _ = std::fs::create_dir_all(&sh.downloads);
                    *destination = free_path(&sh.downloads, &name, &|p| p.exists());
                    true
                }
                DownloadEvent::Finished { success, .. } => {
                    sh.log(if success {
                        "file saved in Downloads"
                    } else {
                        "file not saved"
                    });
                    true
                }
                _ => true,
            }
        });
    if let Some(s) = &spec.seam {
        b = b.initialization_script(seam_script(label, s));
    }
    if label == MAIN {
        b = b.on_document_title_changed(|w, title| {
            let _ = w.set_title(&title);
        });
    }
    if let Some(r) = spec.floating {
        b = b
            .transparent(true)
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .minimizable(false)
            .maximizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .accept_first_mouse(true)
            .inner_size(r.width, r.height)
            .position(r.x, r.y);
    } else if sh.env.test && !sh.env.hidden {
        // the frame's title bar counts towards the size a test window may have
        let bar = 32.0;
        let work = primary_display(app).map_or(rect(0.0, 0.0, 1280.0, 720.0), |d| d.work);
        let r = test_bounds(spec.size, work, None, 0.0);
        b = b.inner_size(r.width, r.height - bar).position(r.x, r.y);
    } else {
        b = b
            .inner_size(spec.size.width, spec.size.height)
            .center()
            .prevent_overflow();
        if let Some(m) = spec.min {
            b = b.min_inner_size(m.width, m.height);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let (cfg, flipped) = crate::mac::webview_configuration(spec.high_refresh, sh.env.test)?;
        if spec.high_refresh && !flipped {
            sh.log(
                "WebKit's frame rate preference is gone: pages draw at about 60 frames a second",
            );
        }
        b = b.with_webview_configuration(cfg);
    }
    #[cfg(windows)]
    {
        b = b
            .data_directory(sh.env.user_data.join("webview"))
            .additional_browser_args(&webview2_args(sh.env.test));
    }
    let win = b.build().map_err(|e| e.to_string())?;
    win.on_window_event({
        let sh = sh.clone();
        move |e| match e {
            WindowEvent::Destroyed => sh.send(Msg::WindowClosed(label)),
            WindowEvent::Moved(_) if label == OVERLAY => sh.send(Msg::OverlayMoved),
            _ => {}
        }
    });
    if label == OVERLAY {
        #[cfg(target_os = "macos")]
        crate::mac::make_overlay_panel(&win)?;
    }
    Ok(win)
}

#[cfg(windows)]
fn webview2_args(test: bool) -> String {
    let mut a = WEBVIEW2_ARGS.to_string();
    if test {
        a += " --mute-audio";
    }
    if cfg!(feature = "e2e") {
        if let Some(p) = std::env::var("LIVEPAD_TEST_CDP")
            .ok()
            .filter(|p| p.parse::<u16>().is_ok())
        {
            a += &format!(" --remote-debugging-port={p}");
        }
    }
    a
}

/// The chosen server's pages may call the seam's commands. Adding an origin twice is an error, so once each.
pub fn grant(sh: &Shared, origin: &str) {
    let mut done = sh.granted.lock().unwrap_or_else(|p| p.into_inner());
    if done.iter().any(|o| o == origin) {
        return;
    }
    let mut c = CapabilityBuilder::new(format!("server-{}", done.len()))
        .local(false)
        .remote(format!("{origin}/*"))
        .windows([MAIN, OVERLAY]);
    for p in [
        "state",
        "pop-out",
        "pop-in",
        "click-through",
        "opacity",
        "size",
        "capture",
        "handle-rects",
        "drag",
        "look",
        "ready",
    ] {
        c = c.permission(format!("allow-seam-{p}"));
    }
    if cfg!(feature = "e2e") {
        c = c.window(PAIR).permission("allow-e2e-result");
    }
    match sh.app.add_capability(c) {
        Ok(()) => done.push(origin.into()),
        Err(e) => sh.log(&format!("commands not granted to {origin}: {e}")),
    }
}

pub fn show(sh: &Shared, w: &WebviewWindow, focus: bool) {
    if sh.env.hidden {
        return;
    }
    if sh.env.test || !focus {
        #[cfg(target_os = "macos")]
        {
            let w = w.clone();
            on_main(&sh.app, move |_| crate::mac::show_inactive(&w));
        }
        #[cfg(windows)]
        crate::win::show_inactive(w);
    } else {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// ---------------------------------------------------------------- displays

pub fn display_of(m: &Monitor) -> Display {
    let s = m.scale_factor();
    let l = |x: i32, y: i32, w: u32, h: u32| {
        rect(x as f64 / s, y as f64 / s, w as f64 / s, h as f64 / s)
    };
    let (p, z, a) = (m.position(), m.size(), m.work_area());
    let bounds = l(p.x, p.y, z.width, z.height);
    Display {
        id: format!(
            "{} {}x{}",
            m.name().map_or("display", |n| n.as_str()),
            z.width,
            z.height
        ),
        work: l(a.position.x, a.position.y, a.size.width, a.size.height),
        bounds,
        scale: s,
    }
}

pub fn primary_display(app: &AppHandle) -> Option<Display> {
    app.primary_monitor().ok().flatten().map(|m| display_of(&m))
}

/// The window's place in logical pixels of its own display.
pub fn logical_bounds(w: &WebviewWindow) -> Option<Rect> {
    let (p, z, s) = (
        w.outer_position().ok()?,
        w.inner_size().ok()?,
        w.scale_factor().ok()?,
    );
    Some(rect(
        p.x as f64 / s,
        p.y as f64 / s,
        z.width as f64 / s,
        z.height as f64 / s,
    ))
}

/// Where the window's page begins on the screen, under its title bar.
pub fn page_origin(w: &WebviewWindow) -> Option<(f64, f64)> {
    let (p, s) = (w.inner_position().ok()?, w.scale_factor().ok()?);
    Some((p.x as f64 / s, p.y as f64 / s))
}

#[cfg(not(windows))]
pub fn set_logical_bounds(w: &WebviewWindow, b: Rect) {
    let _ = w.set_size(LogicalSize::new(b.width, b.height));
    let _ = w.set_position(LogicalPosition::new(b.x, b.y));
}

#[cfg(windows)]
pub fn set_logical_bounds(w: &WebviewWindow, b: Rect) {
    crate::win::set_bounds(
        w,
        crate::geometry::to_physical(b, w.scale_factor().unwrap_or(1.0)),
    );
}

pub fn connect_spec() -> Spec {
    Spec {
        label: CONNECT,
        title: t("connectTitle"),
        page: Page::Own("connect.html", vec![]),
        size: size(460.0, 402.0),
        min: None,
        floating: None,
        seam: None,
        origin: None,
        high_refresh: false,
    }
}

pub fn pair_spec(origin: &str) -> Spec {
    Spec {
        label: PAIR,
        title: t("pairTitle"),
        page: Page::Server(format!("{origin}/pair")),
        size: size(420.0, 640.0),
        min: None,
        floating: None,
        seam: None,
        origin: Some(origin.into()),
        high_refresh: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_seam_script_carries_the_windows_values() {
        let s = Seam {
            origin: "http://127.0.0.1:7777".into(),
            state: None,
            shortcuts: vec![("clickThrough".into(), "⌥⇧⌘T".into())],
            glass: true,
        };
        let js = seam_script(OVERLAY, &s);
        assert!(!js.contains("__LIVEPAD_INIT__"));
        assert!(
            js.contains(r#""origin":"http://127.0.0.1:7777""#)
                && js.contains(r#""role":"overlay""#)
                && js.contains("⌥⇧⌘T")
        );
        assert!(js.contains(r#""frame":{"glass":true,"width":12.0}"#));
        assert_eq!(frame(MAIN, true)["width"], 0.0);
        assert_eq!(caps(MAIN)["captureUnder"], false);
        assert_eq!(caps(OVERLAY)["captureUnder"], true);
    }

    #[test]
    fn own_pages_are_the_apps_files_only() {
        for ok in [
            "tauri://localhost/message.html?text=x",
            "http://tauri.localhost/connect.html",
        ] {
            assert!(is_own_page(ok), "{ok}");
        }
        for no in [
            "http://127.0.0.1:7777/",
            "http://tauri.localhost:81/",
            "http://tauri.localhost.evil.example/",
            "file:///x",
            "nonsense",
        ] {
            assert!(!is_own_page(no), "{no}");
        }
    }

    #[test]
    fn the_message_reaches_the_page_whole() {
        let u = own_address(
            "message.html",
            &[
                ("text", "Port 7777 is in use & \"more\"?".into()),
                ("retry", "1".into()),
            ],
        )
        .unwrap();
        assert!(is_own_page(u.as_str()));
        assert_eq!(
            u.query_pairs().next().unwrap().1,
            "Port 7777 is in use & \"more\"?"
        );
    }

    #[test]
    fn a_saved_file_never_replaces_one_and_never_leaves_the_folder() {
        let d = Path::new("/d");
        assert_eq!(free_path(d, "a.png", &|_| false), Path::new("/d/a.png"));
        assert_eq!(
            free_path(d, "a.png", &|p| p == Path::new("/d/a.png")
                || p == Path::new("/d/a 2.png")),
            Path::new("/d/a 3.png")
        );
        assert_eq!(
            free_path(d, "../../x/b.png", &|_| false),
            Path::new("/d/b.png")
        );
        assert_eq!(free_path(d, "..", &|_| false), Path::new("/d/LivePad.png"));
    }
}
