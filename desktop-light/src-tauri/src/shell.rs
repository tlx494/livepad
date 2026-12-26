//! The app itself. One thread owns everything that changes (the server, the
//! settings, the overlay, the menus' state); the rest of the program only
//! sends it messages, so nothing waits on the main thread and nothing needs a
//! lock of its own.

use crate::gate::{input_in_overlay, sender_allowed, InputClock, SystemInput};
use crate::geometry::{rect, size, Rect, Size};
use crate::menu::{command_of, Command, MenuState, ShownShortcuts};
use crate::overlay::{Deps, Display, HostState, Look, Overlay, OverlayWin, PopOut, EDGE};
use crate::server::{
    bundled_env, choose_server, expected_origin, is_code, local_origin, own_config_dir, pack_paths,
    probe_health, read_token, token_for, wait_healthy, BundledEnv, Choice, ChooseDeps, Health,
    Http, NoToken, Pack, Wait, PORT_TAKEN, PROBE,
};
use crate::settings::{
    carry_over, normalize_host, parse_pair_link, parse_settings, to_text, DesktopSettings, OwnPort,
    Remote, SavedOverlay,
};
use crate::shortcuts::{accelerator_label, shortcuts_enabled, Action, ShortcutApi, ShortcutSet};
use crate::sidecar::Sidecar;
use crate::strings::{fill, t, table};
use crate::windows::{
    self, on_main, origin_of_window, Page, Seam, Spec, CONNECT, MAIN, OVERLAY, PAIR,
};
use crate::{capture, tray};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

mod trip;
use trip::{Said, Trip};

const MAC: bool = cfg!(target_os = "macos");
/// the trial app's folder, beside this one's
pub const TRIAL: &str = "com.danielodea.livepad.light";
/// how soon after a real press a capture may start
const INPUT_WINDOW_MS: i64 = 1000;
/// a window that stops moving for this long has been put down
const MOVE_PAUSE: Duration = Duration::from_millis(400);
const SAVE_PAUSE: Duration = Duration::from_millis(400);
const SETTINGS_EVERY: Duration = Duration::from_secs(2);
const POINTER_EVERY: Duration = Duration::from_millis(33);
/// a server that answers this fast spares the first window its "starting" page
const FIRST_PAGE_WAIT: Duration = Duration::from_millis(300);
/// for the page to answer the pop-out command before the shell asks it outright
const POP_ASK: Duration = Duration::from_millis(600);
const MENU_PAUSE: Duration = Duration::from_millis(30);
/// long, because the first start of a fresh copy waits while the system looks at the whole program
const SERVER_START: Duration = Duration::from_secs(60);
pub const SERVER_STOP: Duration = Duration::from_secs(4);

// ---------------------------------------------------------------- start-up values

#[derive(Clone, Debug)]
pub struct Env {
    pub test: bool,
    /// a test instance whose windows are never shown
    pub hidden: bool,
    pub user_data: PathBuf,
    /// where a server that runs already keeps its token
    pub config_dir: PathBuf,
    /// it was named by LIVEPAD_CONFIG_DIR, or this is a test
    pub config_named: bool,
    pub resources: PathBuf,
    /// LIVEPAD_PORT
    pub port: Option<u16>,
    pub shortcuts: bool,
    /// the Electron app's settings file, for the first start beside it
    pub electron: Option<PathBuf>,
}

pub struct Folders {
    pub home: PathBuf,
    pub app_data: PathBuf,
    pub resources: PathBuf,
    /// where the Electron app keeps its folder
    pub electron: PathBuf,
}

pub fn env_from(get: &dyn Fn(&str) -> Option<String>, f: &Folders) -> Env {
    let on = |k: &str| get(k).as_deref() == Some("1");
    let path = |k: &str| get(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let test = on("LIVEPAD_TEST");
    // a test instance never lands in the real app's folder, whatever was forgotten
    let user_data = path("LIVEPAD_USER_DATA").unwrap_or_else(|| {
        if test {
            std::env::temp_dir().join("livepad-test")
        } else {
            f.app_data.clone()
        }
    });
    let config_dir = if test && path("LIVEPAD_CONFIG_DIR").is_none() {
        user_data.join("config")
    } else {
        crate::server::config_dir(get, &f.home)
    };
    Env {
        test,
        hidden: test && on("LIVEPAD_TEST_HIDDEN"),
        config_dir,
        config_named: test || path("LIVEPAD_CONFIG_DIR").is_some(),
        resources: path("LIVEPAD_RESOURCES").unwrap_or_else(|| f.resources.clone()),
        port: get("LIVEPAD_PORT")
            .and_then(|p| p.parse().ok())
            .filter(|p| *p > 0)
            .or(test.then_some(7793)),
        shortcuts: shortcuts_enabled(get, MAC),
        electron: (!test).then(|| f.electron.join("desktop.json")),
        user_data,
    }
}

/// The settings of this start: the app's own file, else what the Electron app's file offers, else the defaults.
pub fn first_settings(own: Option<&str>, electron: Option<&str>) -> DesktopSettings {
    let json = |s: &str| serde_json::from_str::<Value>(s).unwrap_or(Value::Null);
    match (own, electron) {
        (Some(o), _) => parse_settings(&json(o)),
        (None, Some(e)) => carry_over(&json(e)),
        (None, None) => DesktopSettings::default(),
    }
}

/// The trial app had another id, so another folder. Its settings and what was
/// drawn in it are copied into this one's, each only where there is none yet.
/// Says what was taken over.
pub fn carry_trial(old: &Path, new: &Path) -> Result<Vec<&'static str>, String> {
    fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
        if !from.is_dir() {
            return std::fs::copy(from, to).map(|_| ());
        }
        std::fs::create_dir_all(to)?;
        for e in std::fs::read_dir(from)? {
            let e = e?;
            copy(&e.path(), &to.join(e.file_name()))?;
        }
        Ok(())
    }
    let mut taken = vec![];
    for what in ["desktop.json", "data"] {
        let (from, to) = (old.join(what), new.join(what));
        if !from.exists() || to.exists() {
            continue;
        }
        // under another name first: a copy that is cut short must not pass for the whole
        let part = new.join(format!("{what}.part"));
        let whole = std::fs::create_dir_all(new)
            .and_then(|()| match part.is_dir() {
                true => std::fs::remove_dir_all(&part),
                false => Ok(()),
            })
            .and_then(|()| copy(&from, &part))
            .and_then(|()| std::fs::rename(&part, &to));
        whole.map_err(|e| format!("{what}: {e}"))?;
        taken.push(what);
    }
    Ok(taken)
}

/// "2026-12-13T01:30:05.123Z", for the log.
fn stamp(at: SystemTime) -> String {
    let d = at
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default();
    let (days, s) = ((d.as_secs() / 86400) as i64, d.as_secs() % 86400);
    // days to a civil date (Howard Hinnant's algorithm)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (day, month) = (
        doy - (153 * mp + 2) / 5 + 1,
        if mp < 10 { mp + 3 } else { mp - 9 },
    );
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        s / 3600,
        s / 60 % 60,
        s % 60,
        d.subsec_millis()
    )
}

// ---------------------------------------------------------------- shared with the main thread

pub struct Shared {
    pub app: AppHandle,
    pub env: Env,
    pub downloads: PathBuf,
    /// the main window may go to one of the app's own pages now
    pub own_page: AtomicBool,
    /// the last window is closing only to be made again
    pub keep_alive: AtomicBool,
    pub granted: Mutex<Vec<String>>,
    pub sidecar: Mutex<Option<Sidecar>>,
    pub capturing: AtomicBool,
    /// overlay windows this app closed itself and the system has not finished with
    pub overlay_closing: AtomicUsize,
    tx: Sender<Msg>,
}

impl Shared {
    pub fn new(app: AppHandle, env: Env, downloads: PathBuf, tx: Sender<Msg>) -> Shared {
        let s = Shared {
            app,
            env,
            downloads,
            own_page: false.into(),
            keep_alive: false.into(),
            granted: Default::default(),
            sidecar: Default::default(),
            capturing: false.into(),
            overlay_closing: 0.into(),
            tx,
        };
        let _ = std::fs::create_dir_all(s.env.user_data.join("logs"));
        for p in [s.log_path("desktop.log"), s.log_path("server.log")] {
            if std::fs::metadata(&p).is_ok_and(|m| m.len() > 1_000_000) {
                let _ = std::fs::rename(&p, p.with_extension("log.1"));
            }
        }
        s
    }
    pub fn send(&self, m: Msg) {
        let _ = self.tx.send(m);
    }
    pub fn log_path(&self, name: &str) -> PathBuf {
        self.env.user_data.join("logs").join(name)
    }
    pub fn log(&self, m: &str) {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.log_path("desktop.log"))
        {
            let _ = writeln!(f, "{} {m}", stamp(SystemTime::now()));
        }
        // a Windows app started from the Start menu has no console
        let _ = writeln!(std::io::stdout(), "[livepad] {m}");
    }
    pub fn stop_server(&self) {
        let s = self
            .sidecar
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        if let Some(s) = s {
            s.stop(SERVER_STOP);
        }
    }
}

// ---------------------------------------------------------------- messages

pub enum SeamOp {
    State,
    PopOut(PopOut),
    PopIn,
    ClickThrough(bool),
    Opacity(f64),
    Resize(Size),
    Handles(Vec<Rect>),
    Drag,
    Look(Look),
    /// the page has drawn what it shows
    Ready,
}

pub struct Caller {
    pub label: String,
    /// the origin its window shows now, not what its script says
    pub origin: Option<String>,
}

pub enum Msg {
    Seam(Caller, SeamOp, Sender<Value>),
    Capture(Caller, Rect, Sender<Vec<u8>>),
    Command(Command),
    ShowMain,
    Retry,
    ConnectTo(String, String, Sender<Value>),
    CloseConnect,
    PageLoaded(&'static str),
    WindowClosed(&'static str),
    OverlayMoved,
    /// the page's session and page, when it did not answer the pop-out command
    PageSays(Option<PopOut>),
    Said(Said),
    Chose(u64, Outcome),
    ServerExited(u32, Option<i32>),
    #[cfg(feature = "e2e")]
    Quit,
    #[cfg(feature = "e2e")]
    Test(String, Value, Sender<Result<Value, String>>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Chosen {
    pub origin: String,
    pub token: String,
    pub local: bool,
    pub bundled: bool,
    /// where a server on this computer keeps its key
    pub config: Option<PathBuf>,
}

impl Chosen {
    /// The key as it is now: Unpair all devices changes it while this app runs, and an old one in a window's
    /// address would replace the new one the pages have.
    pub fn key(&self) -> String {
        let read = |p: &Path| std::fs::read_to_string(p).ok();
        self.config
            .as_deref()
            .and_then(|d| read_token(&read, d))
            .unwrap_or_else(|| self.token.clone())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Message {
    text: String,
    retry: bool,
    busy: bool,
    other: bool,
}

pub enum Outcome {
    Ready(Chosen),
    Problem(Message),
}

fn problem(text: String) -> Outcome {
    Outcome::Problem(Message {
        text,
        retry: true,
        busy: false,
        other: false,
    })
}

/// Finds the server, and starts the pack's when nothing answers. On its own thread: it can take 30 s.
fn find_server(sh: &Arc<Shared>, s: &DesktopSettings) -> Outcome {
    let read = |p: &Path| std::fs::read_to_string(p).ok();
    let pack = pack_paths(&sh.env.resources, cfg!(windows));
    let has_pack = pack.launch.exists() && pack.node.exists();
    let deps = ChooseDeps {
        fetch: &Http,
        read_file: &read,
        config_dir: &sh.env.config_dir,
        has_pack,
    };
    let mut choice = choose_server(s, &deps);
    if matches!(&choice, Choice::Start { ports } if !ports.contains(&s.port))
        && s.own_port.is_none()
    {
        // the usual port is taken for the first time: by this app's last server, perhaps, which is just ending
        std::thread::sleep(Duration::from_secs(2));
        choice = choose_server(s, &deps);
    }
    match choice {
        Choice::Remote {
            host, up: false, ..
        } => problem(fill("remoteDown", &[&host])),
        Choice::Remote { origin, token, .. } => Outcome::Ready(Chosen {
            origin,
            token,
            local: false,
            bundled: false,
            config: None,
        }),
        Choice::Running { origin, token } => Outcome::Ready(Chosen {
            origin,
            token,
            local: true,
            bundled: false,
            config: Some(sh.env.config_dir.clone()),
        }),
        Choice::NoToken { path, .. } => problem(fill("noToken", &[&path.to_string_lossy()])),
        Choice::Foreign { port, detail } => {
            sh.log(&format!("port {port}: something else answers ({detail})"));
            problem(fill("portForeign", &[&port.to_string()]))
        }
        Choice::NoServer { port } => Outcome::Problem(Message {
            text: fill("noServer", &[&port.to_string()]),
            retry: true,
            busy: false,
            other: true,
        }),
        Choice::Start { ports } => start_own(sh, s, &pack, &ports),
    }
}

/// Starts the pack's server on the first port that is free.
fn start_own(sh: &Arc<Shared>, s: &DesktopSettings, pack: &Pack, ports: &[u16]) -> Outcome {
    sh.stop_server();
    let read = |p: &Path| std::fs::read_to_string(p).ok();
    let log = sh.log_path("server.log");
    let base: BTreeMap<String, String> = std::env::vars().collect();
    let config = own_config_dir(
        sh.env.config_named,
        &sh.env.config_dir,
        &sh.env.user_data,
        &|p| p.exists(),
    );
    for &port in ports {
        if port != s.port && probe_health(&Http, &local_origin(port), PROBE) != Health::Nothing {
            continue;
        }
        let env = bundled_env(&BundledEnv {
            base: &base,
            port,
            data_dir: &sh.env.user_data.join("data"),
            web_dist: &pack.web_dist,
            config_dir: &config,
            mac: MAC,
        });
        sh.log(&format!(
            "starting the app's own server on {port}, its keys in {}",
            config.display()
        ));
        let car = match Sidecar::start(pack, &env, &log) {
            Ok(c) => c,
            Err(e) => {
                sh.log(&format!("server not started: {e}"));
                return problem(fill("bundleMissing", &[&pack.node.to_string_lossy()]));
            }
        };
        *sh.sidecar.lock().unwrap_or_else(|p| p.into_inner()) = Some(car.clone());
        let (pid, tell) = (car.pid(), sh.clone());
        car.on_exit(move |code| tell.send(Msg::ServerExited(pid, code)));
        return match wait_healthy(
            &Http,
            &local_origin(port),
            SERVER_START,
            &mut || car.exited().is_some(),
            &std::thread::sleep,
        ) {
            Wait::Exited if car.exited() == Some(Some(PORT_TAKEN)) => {
                sh.log(&format!("port {port} is taken"));
                continue;
            }
            Wait::Exited => problem(fill("serverStopped", &[&log.to_string_lossy()])),
            Wait::Timeout => problem(fill("serverSlow", &[&log.to_string_lossy()])),
            Wait::Up => match read_token(&read, &config) {
                Some(token) => Outcome::Ready(Chosen {
                    origin: local_origin(port),
                    token,
                    local: true,
                    bundled: true,
                    config: Some(config.clone()),
                }),
                None => problem(fill("noToken", &[&config.join("token").to_string_lossy()])),
            },
        };
    }
    problem(fill(
        "portsTaken",
        &[
            &s.port.to_string(),
            &ports.iter().max().unwrap_or(&s.port).to_string(),
        ],
    ))
}

// ---------------------------------------------------------------- the overlay's window

pub struct Floating {
    sh: Arc<Shared>,
    win: WebviewWindow,
    /// asked for; a hidden test instance never really shows it
    shown: bool,
    /// comes up unseen, under the picture of the page (shell/trip.rs)
    veiled: bool,
}

impl OverlayWin for Floating {
    fn set_ignore_input(&mut self, ignore: bool) {
        #[cfg(windows)]
        crate::win::set_ignore_input(&self.win, ignore);
        #[cfg(not(windows))]
        let _ = self.win.set_ignore_cursor_events(ignore);
    }
    fn bounds(&self) -> Rect {
        windows::logical_bounds(&self.win).unwrap_or_default()
    }
    fn set_bounds(&mut self, b: Rect) {
        windows::set_logical_bounds(&self.win, b);
        #[cfg(target_os = "macos")]
        on_main(&self.sh.app, |_| crate::mac::fit_edge());
    }
    fn show_inactive(&mut self) {
        self.shown = true;
        if self.sh.env.hidden {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            let veiled = std::mem::take(&mut self.veiled);
            on_main(&self.sh.app, move |a| {
                if veiled {
                    crate::mac::set_overlay_alpha(a, OVERLAY, crate::mac::UNSEEN);
                }
                crate::mac::show_overlay(a, OVERLAY)
            });
        }
        #[cfg(windows)]
        crate::win::show_inactive(&self.win);
    }
    fn hide(&mut self) {
        self.shown = false;
        #[cfg(target_os = "macos")]
        on_main(&self.sh.app, |a| crate::mac::hide_overlay(a, OVERLAY));
        #[cfg(windows)]
        crate::win::hide(&self.win);
    }
    fn is_visible(&self) -> bool {
        self.shown
    }
    fn close(&mut self) {
        #[cfg(target_os = "macos")]
        on_main(&self.sh.app, |a| {
            crate::mac::release_overlay_panel(a, OVERLAY)
        });
        self.sh.overlay_closing.fetch_add(1, Ordering::SeqCst);
        let _ = self.win.destroy();
    }
}

pub struct World {
    sh: Arc<Shared>,
    settings: DesktopSettings,
    chosen: Option<Chosen>,
    /// as registered
    keys: BTreeMap<Action, String>,
    save: bool,
    menus: bool,
    back: bool,
    /// the next overlay comes up unseen
    veiled: bool,
    /// what its page said last; None until it has
    look: Option<Look>,
    /// the edge is the system's glass now
    glass: bool,
}

impl World {
    fn seam(&self, origin: &str, state: HostState) -> Seam {
        Seam {
            origin: origin.into(),
            state: Some(state),
            shortcuts: self
                .keys
                .iter()
                .map(|(a, k)| (a.key().into(), accelerator_label(k, MAC)))
                .collect(),
            glass: self.glass,
        }
    }
    fn window(&self, label: &str) -> Option<WebviewWindow> {
        self.sh.app.get_webview_window(label)
    }
    fn tell(&self, label: &str, call: &str) {
        if let Some(w) = self.window(label) {
            let _ = w.eval(format!("window.__livepadSeam&&window.__livepadSeam.{call}"));
        }
    }
    /// The edge as the page looks now. Reduce Transparency takes the glass
    /// away, and the page then draws a plain edge itself.
    fn edge(&mut self) {
        #[cfg(target_os = "macos")]
        {
            let look = self.look;
            let glass = on_main(&self.sh.app, move |a| {
                crate::mac::set_edge(a, OVERLAY, look, EDGE, crate::flight::PAGE_RADIUS + EDGE)
            })
            .unwrap_or(false);
            if std::mem::replace(&mut self.glass, glass) != glass {
                self.tell(
                    OVERLAY,
                    &format!("frame({})", windows::frame(OVERLAY, glass)),
                );
            }
        }
    }
    fn on(&self, label: &str) -> Option<Display> {
        self.window(label)?
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| windows::display_of(&m))
    }
}

impl Deps for World {
    type Win = Floating;
    fn create(&mut self, bounds: Rect, o: &PopOut, state: HostState) -> Option<Floating> {
        let c = self.chosen.clone()?;
        #[cfg(target_os = "macos")]
        {
            self.glass = on_main(&self.sh.app, |_| crate::mac::glass()).unwrap_or(false);
        }
        self.look = None;
        let session: String =
            url::form_urlencoded::byte_serialize(o.session_id.as_bytes()).collect();
        let token: String = url::form_urlencoded::byte_serialize(c.key().as_bytes()).collect();
        let spec = Spec {
            label: OVERLAY,
            title: t("overlayTitle"),
            page: Page::Server(format!(
                "{}/?view=overlay&session={session}#token={token}",
                c.origin
            )),
            size: bounds.size(),
            min: None,
            floating: Some(bounds),
            seam: Some(self.seam(&c.origin, state)),
            origin: Some(c.origin.clone()),
            high_refresh: self.settings.high_refresh,
        };
        match windows::build(&self.sh, spec) {
            Ok(win) => {
                // the builder rounds in the main display's scale
                windows::set_logical_bounds(&win, bounds);
                self.edge();
                self.sh.log(&format!(
                    "overlay at {:.0},{:.0} {:.0}x{:.0}",
                    bounds.x, bounds.y, bounds.width, bounds.height
                ));
                Some(Floating {
                    sh: self.sh.clone(),
                    win,
                    shown: false,
                    veiled: self.veiled,
                })
            }
            Err(e) => {
                self.sh.log(&format!("overlay not made: {e}"));
                None
            }
        }
    }
    fn display_for(&self, _: Rect) -> Display {
        self.on(OVERLAY).unwrap_or_else(|| self.primary_display())
    }
    fn anchor_display(&self) -> Display {
        self.on(MAIN).unwrap_or_else(|| self.primary_display())
    }
    fn primary_display(&self) -> Display {
        windows::primary_display(&self.sh.app).unwrap_or(Display {
            id: "none".into(),
            work: rect(0.0, 0.0, 1280.0, 720.0),
            bounds: rect(0.0, 0.0, 1280.0, 720.0),
            scale: 1.0,
        })
    }
    fn saved(&self, display: &str) -> Option<SavedOverlay> {
        self.settings.overlay.by_display.get(display).copied()
    }
    fn save(&mut self, display: &str, v: SavedOverlay) {
        self.settings.overlay.by_display.insert(display.into(), v);
        self.save = true;
    }
    fn state_changed(&mut self, s: HostState) {
        let call = format!("state({})", json!(s));
        for l in [MAIN, OVERLAY] {
            self.tell(l, &call);
        }
        self.menus = true;
    }
    fn popped_in(&mut self) {
        self.back = true;
    }
}

// ---------------------------------------------------------------- global shortcuts

struct Keys(Arc<Shared>);

impl ShortcutApi for Keys {
    fn register(&mut self, accelerator: &str, action: Action) -> Result<bool, String> {
        let sh = self.0.clone();
        let command = match action {
            Action::PopOut => Command::TogglePop,
            Action::ClickThrough => Command::ToggleClickThrough,
            Action::Hide => Command::ToggleHidden,
            Action::Capture => Command::CaptureUnder,
        };
        self.0
            .app
            .global_shortcut()
            .on_shortcut(accelerator, move |_, _, e| {
                if e.state() == ShortcutState::Pressed {
                    sh.send(Msg::Command(command));
                }
            })
            .map(|()| true)
            .map_err(|e| e.to_string())
    }
    fn unregister(&mut self, accelerator: &str) {
        let _ = self.0.app.global_shortcut().unregister(accelerator);
    }
}

// ---------------------------------------------------------------- the thread

#[derive(Default)]
struct Due {
    moved: Option<Instant>,
    save: Option<Instant>,
    settings: Option<Instant>,
    pointer: Option<Instant>,
    first_page: Option<Instant>,
    pop_ask: Option<Instant>,
    menus: Option<Instant>,
    trip: Option<Instant>,
}

impl Due {
    fn next(&self) -> Option<Instant> {
        [
            self.moved,
            self.save,
            self.settings,
            self.pointer,
            self.first_page,
            self.pop_ask,
            self.menus,
            self.trip,
        ]
        .into_iter()
        .flatten()
        .min()
    }
}

/// Takes a timer that has run out.
fn ran_out(d: &mut Option<Instant>) -> bool {
    d.is_some_and(|t| t <= Instant::now()) && d.take().is_some()
}

pub struct Shell {
    sh: Arc<Shared>,
    overlay: Overlay<World>,
    shortcuts: ShortcutSet,
    clock: InputClock,
    started: Instant,
    due: Due,
    /// what the main window shows when there is no client to show
    message: Option<Message>,
    /// the origin the main window was made for; another one needs a new window
    main_origin: Option<String>,
    main_shown: bool,
    remake_main: bool,
    remake_overlay: Option<PopOut>,
    last_pop: Option<PopOut>,
    search: u64,
    searching: bool,
    written: String,
    zoom: f64,
    asked_for_screen: bool,
    quitting: bool,
    /// a test gives the pointer's place instead of the system
    fed_pointer: bool,
    /// the page is on its way out or back
    trip: Option<Trip>,
    trips: u64,
    /// a test looks at it slowly
    slow: f64,
}

pub fn start(sh: Arc<Shared>, rx: Receiver<Msg>) {
    std::thread::Builder::new()
        .name("shell".into())
        .spawn(move || Shell::new(sh).run(rx))
        .expect("a thread");
}

impl Shell {
    fn new(sh: Arc<Shared>) -> Shell {
        let read = |p: PathBuf| std::fs::read_to_string(p).ok();
        let own = read(sh.env.user_data.join("desktop.json"));
        let settings = first_settings(
            own.as_deref(),
            sh.env.electron.clone().and_then(read).as_deref(),
        );
        let world = World {
            sh: sh.clone(),
            settings,
            chosen: None,
            keys: BTreeMap::new(),
            save: false,
            menus: false,
            back: false,
            veiled: false,
            look: None,
            glass: false,
        };
        Shell {
            overlay: Overlay::new(world, sh.env.test),
            shortcuts: ShortcutSet::default(),
            clock: InputClock::new(INPUT_WINDOW_MS),
            started: Instant::now(),
            due: Due::default(),
            message: None,
            main_origin: None,
            main_shown: false,
            remake_main: false,
            remake_overlay: None,
            last_pop: None,
            search: 0,
            searching: false,
            written: own.unwrap_or_default(),
            zoom: 1.0,
            asked_for_screen: false,
            quitting: false,
            fed_pointer: false,
            trip: None,
            trips: 0,
            slow: 1.0,
            sh,
        }
    }

    fn run(mut self, rx: Receiver<Msg>) {
        let e = &self.sh.env;
        self.sh.log(&format!(
            "LivePad {} on {} {}{}{}",
            self.sh.app.package_info().version,
            std::env::consts::OS,
            std::env::consts::ARCH,
            if e.test { ", test instance" } else { "" },
            if e.hidden { " (hidden)" } else { "" }
        ));
        self.sh.log(&format!(
            "user data {}, config {}, resources {}",
            e.user_data.display(),
            e.config_dir.display(),
            e.resources.display()
        ));
        if self.written.is_empty() {
            self.save_settings();
        }
        self.due.settings = Some(Instant::now() + SETTINGS_EVERY);
        self.due.first_page = Some(Instant::now() + FIRST_PAGE_WAIT);
        self.connect();
        self.apply_shortcuts();
        // a test instance on the Mac puts nothing in the menu bar
        if !(e_test(&self.sh) && MAC) {
            let (s, sh) = (self.menu_state(), self.sh.clone());
            let made = on_main(&self.sh.app, move |a| {
                tray::create(a, &s, move || sh.send(Msg::ShowMain)).map_err(|e| e.to_string())
            });
            if let Some(Err(e)) = made {
                self.sh.log(&format!("tray not made: {e}"));
            }
        }
        while !self.quitting {
            let got = match self.due.next() {
                Some(at) => rx.recv_timeout(at.saturating_duration_since(Instant::now())),
                None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match got {
                Ok(m) => self.handle(m),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            self.timers();
        }
    }

    fn handle(&mut self, m: Msg) {
        match m {
            Msg::Seam(who, op, reply) => {
                let v = self.seam(&who, op);
                let _ = reply.send(v);
            }
            Msg::Capture(who, r, reply) => self.capture(&who, r, reply),
            Msg::Command(c) => self.command(c),
            Msg::ShowMain => self.show_main(),
            Msg::Retry => self.connect(),
            Msg::ConnectTo(h, tok, reply) => {
                let _ = reply.send(self.connect_to(&h, &tok));
            }
            Msg::CloseConnect => self.close(CONNECT),
            Msg::PageLoaded(label) => self.page_loaded(label),
            Msg::WindowClosed(label) => self.window_closed(label),
            Msg::OverlayMoved => self.due.moved = Some(Instant::now() + MOVE_PAUSE),
            Msg::PageSays(Some(o)) if self.overlay.window().is_none() && self.trip.is_none() => {
                self.go_out(o);
            }
            Msg::PageSays(_) => {}
            Msg::Said(s) => self.said(s),
            Msg::Chose(n, out) => self.chose(n, out),
            Msg::ServerExited(pid, code) => self.server_exited(pid, code),
            #[cfg(feature = "e2e")]
            Msg::Quit => self.quit(),
            #[cfg(feature = "e2e")]
            Msg::Test(op, args, reply) => {
                let _ = reply.send(self.test_call(&op, &args));
            }
        }
    }

    fn timers(&mut self) {
        if ran_out(&mut self.due.moved) {
            self.overlay.moved();
        }
        if ran_out(&mut self.due.first_page) {
            self.show_page();
        }
        if ran_out(&mut self.due.trip) {
            self.trip_due();
        }
        if ran_out(&mut self.due.pop_ask) && self.overlay.window().is_none() && self.trip.is_none()
        {
            self.ask_page();
        }
        if ran_out(&mut self.due.settings) {
            self.read_settings();
            if self.overlay.window().is_some() {
                // Reduce Transparency may have been switched
                self.overlay.deps.edge();
            }
            self.due.settings = Some(Instant::now() + SETTINGS_EVERY);
        }
        if std::mem::take(&mut self.overlay.deps.save) {
            self.due.save = Some(Instant::now() + SAVE_PAUSE);
        }
        if ran_out(&mut self.due.save) {
            self.save_settings();
        }
        if std::mem::take(&mut self.overlay.deps.back) && !self.quitting {
            self.show_main();
        }
        if std::mem::take(&mut self.overlay.deps.menus) && self.due.menus.is_none() {
            self.due.menus = Some(Instant::now() + MENU_PAUSE);
        }
        if ran_out(&mut self.due.menus) {
            self.refresh_menus();
        }
        if !self.overlay.watching() || self.fed_pointer {
            self.due.pointer = None;
        } else if self.due.pointer.is_none() {
            self.due.pointer = Some(Instant::now() + POINTER_EVERY);
        } else if ran_out(&mut self.due.pointer) {
            if let Some(p) = self.pointer() {
                self.overlay.pointer_at(p);
            }
            self.due.pointer = Some(Instant::now() + POINTER_EVERY);
        }
    }

    // ------------------------------------------------------------ the server

    /// The settings with this run's port.
    fn effective(&self) -> DesktopSettings {
        let s = self.overlay.deps.settings.clone();
        DesktopSettings {
            port: self.sh.env.port.unwrap_or(s.port),
            ..s
        }
    }

    fn connect(&mut self) {
        if self.searching {
            return;
        }
        self.searching = true;
        self.search += 1;
        self.overlay.deps.chosen = None;
        self.message = Some(Message {
            text: t("starting"),
            retry: false,
            busy: true,
            other: false,
        });
        if self.due.first_page.is_none() {
            self.show_page();
        }
        let (n, sh, s) = (self.search, self.sh.clone(), self.effective());
        std::thread::spawn(move || {
            let out = find_server(&sh, &s);
            sh.send(Msg::Chose(n, out));
        });
    }

    fn chose(&mut self, n: u64, out: Outcome) {
        if n != self.search {
            return;
        }
        self.searching = false;
        match out {
            Outcome::Ready(c) => {
                self.sh.log(&format!(
                    "using {} ({})",
                    c.origin,
                    if c.bundled {
                        "the app's own server"
                    } else if c.local {
                        "this computer"
                    } else {
                        "another computer"
                    }
                ));
                windows::grant(&self.sh, &c.origin);
                self.remember_port(&c);
                self.overlay.deps.chosen = Some(c);
                self.message = None;
            }
            Outcome::Problem(m) => {
                self.sh.log(&format!("no server: {}", m.text));
                self.message = Some(m);
            }
        }
        self.due.first_page = None;
        self.show_page();
        self.overlay.deps.menus = true;
    }

    /// A paired phone looks for this computer where it was: the port stays.
    fn remember_port(&mut self, c: &Chosen) {
        let usual = self.effective().port;
        let port = url::Url::parse(&c.origin).ok().and_then(|u| u.port());
        let Some(port) = port.filter(|p| c.bundled && *p != usual) else {
            return;
        };
        let own = Some(OwnPort {
            instead_of: usual,
            port,
        });
        if self.overlay.deps.settings.own_port != own {
            self.overlay.deps.settings.own_port = own;
            self.save_settings();
        }
    }

    fn server_exited(&mut self, pid: u32, code: Option<i32>) {
        let ours = self
            .sh
            .sidecar
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .as_ref()
            .is_some_and(|s| s.pid() == pid);
        if !ours {
            return; // stopped on purpose
        }
        self.sh
            .log(&format!("the app's own server ended ({code:?})"));
        // while it starts, find_server sees it and says so
        if !self.searching && self.overlay.deps.chosen.as_ref().is_some_and(|c| c.bundled) {
            self.drop_trip();
            if self.overlay.window().is_some() {
                self.overlay.pop_in();
            }
            self.overlay.deps.chosen = None;
            self.message = Some(Message {
                text: fill(
                    "serverStopped",
                    &[&self.sh.log_path("server.log").to_string_lossy()],
                ),
                retry: true,
                busy: false,
                other: false,
            });
            self.show_page();
            self.overlay.deps.menus = true;
        }
    }

    fn switch_server(&mut self) {
        self.drop_trip();
        if self.overlay.window().is_some() {
            self.overlay.pop_in();
        }
        self.close(PAIR);
        self.sh.stop_server();
        // whatever was being looked for is for the old settings
        self.searching = false;
        self.connect();
    }

    fn connect_to(&mut self, host: &str, token: &str) -> Value {
        let (Some(host), false) = (normalize_host(host), token.trim().is_empty()) else {
            return json!({ "ok": false, "error": t("connectMissing") });
        };
        let mut token = token.trim().to_string();
        if is_code(&token) {
            token = match token_for(&host, &token, Duration::from_secs(4)) {
                Ok(t) => t,
                Err(why) => {
                    let error = match why {
                        NoToken::Wrong => t("connectWrongCode"),
                        NoToken::Wait(s) => fill("connectWait", &[&s.to_string()]),
                        NoToken::Away => t("connectAway"),
                    };
                    return json!({ "ok": false, "error": error });
                }
            };
        }
        self.overlay.deps.settings.remote = Some(Remote { host, token });
        self.save_settings();
        self.close(CONNECT);
        self.switch_server();
        json!({ "ok": true })
    }

    // ------------------------------------------------------------ windows

    fn window(&self, label: &str) -> Option<WebviewWindow> {
        self.overlay.deps.window(label)
    }

    fn close(&self, label: &str) {
        if let Some(w) = self.window(label) {
            let _ = w.destroy();
        }
    }

    fn message_query(&self) -> Vec<(&'static str, String)> {
        let Some(m) = &self.message else {
            return vec![];
        };
        let mut q = vec![("text", m.text.clone())];
        for (k, on) in [("retry", m.retry), ("busy", m.busy), ("other", m.other)] {
            if on {
                q.push((k, "1".into()));
            }
        }
        q
    }

    fn client_address(&self) -> Option<String> {
        let c = self.overlay.deps.chosen.as_ref()?;
        let token: String = url::form_urlencoded::byte_serialize(c.key().as_bytes()).collect();
        Some(format!("{}/#token={token}", c.origin))
    }

    /// The main window shows the client, or the message: in the window there is, or a new one.
    fn show_page(&mut self) {
        // the app's own server may have had to take another port than the usual one
        let origin = match &self.overlay.deps.chosen {
            Some(c) => c.origin.clone(),
            None => expected_origin(&self.effective()),
        };
        let Some(w) = self.window(MAIN) else {
            return self.make_main(origin);
        };
        if self.main_origin.as_deref() != Some(&origin) {
            // the seam in it was made for another server
            self.remake_main = true;
            self.sh.keep_alive.store(true, Ordering::SeqCst);
            let _ = w.destroy();
            return;
        }
        let own = self.message.is_some();
        let to = if own {
            windows::own_address("message.html", &self.message_query())
        } else {
            self.client_address().and_then(|u| u.parse().ok())
        };
        self.sh.own_page.store(own, Ordering::SeqCst);
        if let Some(u) = to {
            let _ = w.navigate(u);
        }
    }

    fn make_main(&mut self, origin: String) {
        let own = self.message.is_some();
        self.sh.own_page.store(own, Ordering::SeqCst);
        let page = match self.client_address() {
            Some(u) if !own => Page::Server(u),
            _ => Page::Own("message.html", self.message_query()),
        };
        let test = self.sh.env.test;
        let spec = Spec {
            label: MAIN,
            title: t("appName"),
            page,
            size: size(1200.0, 820.0),
            min: (!test).then(|| size(480.0, 360.0)),
            floating: None,
            seam: Some(self.overlay.deps.seam(&origin, self.overlay.state())),
            origin: Some(origin.clone()),
            high_refresh: self.overlay.deps.settings.high_refresh,
        };
        self.main_shown = false;
        match windows::build(&self.sh, spec) {
            Ok(_) => self.main_origin = Some(origin),
            Err(e) => self.sh.log(&format!("main window not made: {e}")),
        }
        self.sh.keep_alive.store(false, Ordering::SeqCst);
        self.overlay.deps.menus = true;
    }

    fn show_main(&mut self) {
        match self.window(MAIN) {
            Some(w) => windows::show(&self.sh, &w, true),
            None if self.due.first_page.is_some() => {} // on its way
            None => self.show_page(),
        }
    }

    fn page_loaded(&mut self, label: &'static str) {
        if label == MAIN {
            self.sh.own_page.store(false, Ordering::SeqCst);
        }
        // a window comes up with its first page drawn, not white
        let first = match label {
            MAIN => !std::mem::replace(&mut self.main_shown, true),
            OVERLAY => false,
            _ => self
                .window(label)
                .is_some_and(|w| !w.is_visible().unwrap_or(true)),
        };
        if let (true, Some(w)) = (first, self.window(label)) {
            windows::show(&self.sh, &w, true);
        }
    }

    fn window_closed(&mut self, label: &'static str) {
        match label {
            MAIN => {
                self.main_origin = None;
                self.overlay.deps.menus = true;
                if std::mem::take(&mut self.remake_main) {
                    self.show_page();
                }
            }
            OVERLAY => {
                // one we closed ourselves says nothing about the one that is open now
                if self.sh.overlay_closing.load(Ordering::SeqCst) > 0 {
                    self.sh.overlay_closing.fetch_sub(1, Ordering::SeqCst);
                } else {
                    self.overlay.closed();
                    self.drop_trip();
                }
                if let Some(o) = self.remake_overlay.take() {
                    self.go_out(o);
                }
            }
            _ => {}
        }
    }

    fn open_pair(&mut self) {
        let Some(c) = self.overlay.deps.chosen.clone().filter(|c| c.local) else {
            return;
        };
        match self.window(PAIR) {
            Some(w) => windows::show(&self.sh, &w, true),
            None => self.build_small(windows::pair_spec(&c.origin)),
        }
    }

    fn open_connect(&mut self) {
        match self.window(CONNECT) {
            Some(w) => windows::show(&self.sh, &w, true),
            None => self.build_small(windows::connect_spec()),
        }
    }

    fn build_small(&self, spec: Spec) {
        let label = spec.label;
        if let Err(e) = windows::build(&self.sh, spec) {
            self.sh.log(&format!("{label} window not made: {e}"));
        }
    }

    // ------------------------------------------------------------ the overlay

    /// Shortcut, menu or tray: pop out (the page knows its session and page) or pop in.
    fn toggle_pop(&mut self) {
        if self.turn_round() {
            return;
        }
        if self.overlay.window().is_some() {
            return self.go_in();
        }
        if self.overlay.deps.chosen.is_some() && self.window(MAIN).is_some() {
            self.overlay.deps.tell(MAIN, "command('popOut')");
            self.due.pop_ask = Some(Instant::now() + POP_ASK);
        }
    }

    /// The page has no handler for the command: read the session from the client's state.
    fn ask_page(&self) {
        let Some(w) = self.window(MAIN) else { return };
        let sh = self.sh.clone();
        let js = "(()=>{const s=window.livepad&&window.livepad.conn&&window.livepad.conn.state;if(!s)return null;const p=(s.pages||[]).find((p)=>p.id===s.currentPageId);return{sessionId:String(s.id),pageId:String(s.currentPageId||''),aspect:p?p.aspect:0.75}})()";
        let _ = w.eval_with_callback(js, move |answer| {
            sh.send(Msg::PageSays(serde_json::from_str(&answer).ok()))
        });
    }

    /// The pointer in logical pixels, like the overlay's bounds.
    fn pointer(&self) -> Option<(f64, f64)> {
        let p = self.sh.app.cursor_position().ok()?;
        let scale = if MAC {
            windows::primary_display(&self.sh.app)?.scale
        } else {
            self.window(OVERLAY)?.scale_factor().ok()?
        };
        Some((p.x / scale, p.y / scale))
    }

    fn now(&self) -> i64 {
        self.started.elapsed().as_millis() as i64
    }

    /// Marks the clock if the system saw a real press or key in the overlay just now.
    fn note_input(&mut self) {
        let Some(bounds) = self
            .overlay
            .window()
            .filter(|w| w.is_visible())
            .map(OverlayWin::bounds)
        else {
            return;
        };
        #[cfg(target_os = "macos")]
        let (pointer_ms, key_ms, has_keys) = {
            let (p, k) = crate::mac::last_input();
            (
                p,
                k,
                on_main(&self.sh.app, |a| crate::mac::overlay_is_key(a, OVERLAY)).unwrap_or(false),
            )
        };
        #[cfg(windows)]
        let (pointer_ms, key_ms, has_keys) = {
            let ms = crate::win::last_input();
            (
                ms,
                ms,
                self.window(OVERLAY)
                    .is_some_and(|w| crate::win::is_foreground(&w)),
            )
        };
        let i = SystemInput {
            pointer_ms,
            key_ms,
            pointer: self.pointer(),
            overlay_has_keyboard: has_keys,
        };
        if let Some(ago) = input_in_overlay(i, bounds) {
            self.clock.mark(self.now() - ago);
        }
    }

    fn capture(&mut self, who: &Caller, r: Rect, reply: Sender<Vec<u8>>) {
        // dropping `reply` unanswered is the answer "no picture"; the page's Send goes out without one
        if self.role(who) != Some(OVERLAY)
            || ![r.x, r.y, r.width, r.height].iter().all(|v| v.is_finite())
        {
            return;
        }
        self.note_input();
        if !self.clock.allowed(self.now()) {
            return self
                .sh
                .log("capture refused: no real input in the overlay in the last second");
        }
        #[cfg(target_os = "macos")]
        if !capture::access() {
            self.sh.log("capture skipped: no screen recording access");
            // the system's question, once a run, after a real press and never in a test
            if !self.sh.env.test && !std::mem::replace(&mut self.asked_for_screen, true) {
                std::thread::spawn(capture::request_access);
            }
            return;
        }
        let Some(w) = self.overlay.window() else {
            return;
        };
        let win = w.bounds();
        #[cfg(target_os = "macos")]
        let window = on_main(&self.sh.app, |a| crate::mac::overlay_number(a, OVERLAY)).unwrap_or(0);
        #[cfg(windows)]
        let window = crate::win::number(&w.win);
        if window == 0 || self.sh.capturing.swap(true, Ordering::SeqCst) {
            return;
        }
        let job = capture::Job {
            rect: r,
            win,
            display: self.overlay.deps.display_for(win),
            window,
            mode: self.overlay.deps.settings.overlay.capture_mode,
        };
        let (sh, floating) = (self.sh.clone(), w.win.clone());
        std::thread::spawn(move || {
            let t0 = Instant::now();
            let picture = capture::take(&job, &|on| veil(&sh, &floating, on));
            let taken = t0.elapsed().as_millis();
            let bytes = picture.as_ref().and_then(capture::png);
            sh.capturing.store(false, Ordering::SeqCst);
            match (picture, bytes) {
                (Some(p), Some(b)) => {
                    sh.log(&format!(
                        "capture: {}x{} px, {} bytes, {} ms, {taken} of them for the picture",
                        p.width,
                        p.height,
                        b.len(),
                        t0.elapsed().as_millis()
                    ));
                    let _ = reply.send(b);
                }
                _ => sh.log("capture: the system gave no picture"),
            }
        });
    }

    // ------------------------------------------------------------ the seam

    /// Which of our two pages is calling; None for anything else, or for one that has left the chosen server.
    fn role(&self, who: &Caller) -> Option<&'static str> {
        if !sender_allowed(
            who.origin.as_deref(),
            self.overlay.deps.chosen.as_ref().map(|c| c.origin.as_str()),
        ) {
            return None;
        }
        [MAIN, OVERLAY].into_iter().find(|l| *l == who.label)
    }

    fn seam(&mut self, who: &Caller, op: SeamOp) -> Value {
        let Some(role) = self.role(who) else {
            self.sh.log(&format!(
                "command refused for {} in {}",
                who.origin.as_deref().unwrap_or("?"),
                who.label
            ));
            return if matches!(op, SeamOp::PopOut(_)) {
                json!(false)
            } else {
                Value::Null
            };
        };
        match (role, op) {
            (_, SeamOp::State) => {}
            (MAIN, SeamOp::PopOut(o)) => return json!(self.go_out(o)),
            (_, SeamOp::PopOut(_)) => return json!(false),
            (_, SeamOp::PopIn) => self.go_in(),
            (_, SeamOp::Ready) => self.drawn(role),
            (OVERLAY, SeamOp::Look(l)) => {
                self.overlay.deps.look = Some(l);
                self.overlay.deps.edge();
            }
            (OVERLAY, SeamOp::ClickThrough(on)) => self.overlay.set_click_through(on),
            (OVERLAY, SeamOp::Opacity(v)) => self.overlay.set_opacity(v),
            (OVERLAY, SeamOp::Resize(s)) => {
                self.overlay.set_size(s);
            }
            (OVERLAY, SeamOp::Handles(r)) => self.overlay.set_handles(r),
            (OVERLAY, SeamOp::Drag) => {
                if let Some(w) = self.window(OVERLAY) {
                    #[cfg(windows)]
                    {
                        let sh = self.sh.clone();
                        crate::win::follow_pointer(&w, move |(x, y)| {
                            sh.log(&format!("overlay dragged by {x},{y} px"));
                        });
                    }
                    #[cfg(not(windows))]
                    let _ = w.start_dragging();
                }
            }
            _ => return Value::Null,
        }
        json!(self.overlay.state())
    }

    // ------------------------------------------------------------ menus, shortcuts, settings

    fn menu_state(&self) -> MenuState {
        let (d, s) = (&self.overlay.deps, self.overlay.state());
        let key = |a| d.keys.get(&a).cloned().unwrap_or_default();
        MenuState {
            server_local: d.chosen.as_ref().is_some_and(|c| c.local),
            remote: d.settings.remote.is_some(),
            popped_out: s.popped_out,
            click_through: s.click_through,
            overlay_hidden: self.overlay.hidden(),
            can_pop_out: d.chosen.is_some() && self.window(MAIN).is_some(),
            licences: self.licences().exists(),
            shortcuts: ShownShortcuts {
                pop_out: key(Action::PopOut),
                click_through: key(Action::ClickThrough),
                hide: key(Action::Hide),
                capture: key(Action::Capture),
            },
        }
    }

    fn licences(&self) -> PathBuf {
        self.sh.env.resources.join("pack").join("licences.txt")
    }

    fn refresh_menus(&self) {
        let s = self.menu_state();
        if let Some(Err(e)) = on_main(&self.sh.app, move |a| {
            tray::refresh(a, &s).map_err(|e| e.to_string())
        }) {
            self.sh.log(&format!("menus not updated: {e}"));
        }
    }

    fn command(&mut self, c: Command) {
        match c {
            Command::PairPhone => self.open_pair(),
            Command::ConnectOther => self.open_connect(),
            Command::UseThisComputer => {
                self.overlay.deps.settings.remote = None;
                self.save_settings();
                self.switch_server();
            }
            Command::TogglePop => self.toggle_pop(),
            Command::ToggleClickThrough => {
                self.clock.mark(self.now());
                self.overlay.toggle_click_through();
            }
            Command::ToggleHidden => self.overlay.toggle_hidden(),
            Command::CaptureUnder => {
                if self.overlay.window().is_some_and(OverlayWin::is_visible) {
                    self.clock.mark(self.now());
                    self.overlay.deps.tell(OVERLAY, "command('capture')");
                }
            }
            Command::ShowWindow => self.show_main(),
            Command::ZoomReset => self.zoom_to(1.0),
            Command::ZoomIn => self.zoom_to(self.zoom * 1.1),
            Command::ZoomOut => self.zoom_to(self.zoom / 1.1),
            Command::Licences if self.sh.env.test => self.sh.log("licences asked for"),
            Command::Licences => crate::outside::read(&self.licences()),
            Command::Quit => self.quit(),
        }
        // the system ticks a check item by itself; put the real state back
        self.overlay.deps.menus = true;
    }

    fn zoom_to(&mut self, z: f64) {
        self.zoom = z.clamp(0.5, 3.0);
        if let Some(w) = self.window(MAIN) {
            let _ = w.set_zoom(self.zoom);
        }
    }

    fn apply_shortcuts(&mut self) {
        let map = self.overlay.deps.settings.shortcuts.clone();
        let on = self.sh.env.shortcuts;
        let r = self.shortcuts.apply(&mut Keys(self.sh.clone()), &map, on);
        for (a, k) in &r.failed {
            self.sh.log(&format!(
                "shortcut taken by another app or not a shortcut: {} {k}",
                a.key()
            ));
        }
        self.sh.log(&if on {
            format!(
                "shortcuts: {}",
                r.registered
                    .values()
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        } else {
            "shortcuts: none (test instance)".into()
        });
        self.overlay.deps.keys = r.registered;
        self.overlay.deps.menus = true;
    }

    fn settings_path(&self) -> PathBuf {
        self.sh.env.user_data.join("desktop.json")
    }

    fn save_settings(&mut self) {
        self.due.save = None;
        let text = to_text(&self.overlay.deps.settings);
        if let Err(e) = std::fs::write(self.settings_path(), &text) {
            self.sh.log(&format!("settings not saved: {e}"));
        }
        self.written = text;
    }

    /// Somebody edits desktop.json by hand: shortcuts apply at once, the rest at the next connect.
    fn read_settings(&mut self) {
        let Ok(text) = std::fs::read_to_string(self.settings_path()) else {
            return;
        };
        if text == self.written || self.due.save.is_some() {
            return;
        }
        self.written = text;
        let Ok(raw) = serde_json::from_str::<Value>(&self.written) else {
            return self
                .sh
                .log("desktop.json is not valid JSON: nothing taken over from it");
        };
        let mut next = parse_settings(&raw);
        let now = &mut self.overlay.deps.settings;
        for (id, v) in &now.overlay.by_display {
            next.overlay.by_display.entry(id.clone()).or_insert(*v);
        }
        let keys = next.shortcuts != now.shortcuts;
        *now = next;
        if keys {
            self.apply_shortcuts();
            // the overlay's hints carry the shortcuts it was made with
            if self.overlay.window().is_some() {
                self.drop_trip();
                self.remake_overlay = self.last_pop.clone();
                self.overlay.shut();
            }
        }
    }

    fn quit(&mut self) {
        if self.due.save.is_some() {
            self.save_settings();
        }
        self.quitting = true;
        self.shortcuts.clear(&mut Keys(self.sh.clone()));
        self.drop_trip();
        self.overlay.shut();
        if std::mem::take(&mut self.overlay.deps.save) {
            self.save_settings();
        }
        self.sh.stop_server();
        self.sh.app.exit(0);
    }
}

fn e_test(sh: &Shared) -> bool {
    sh.env.test
}

/// The overlay out of the picture and back, for `captureMode: "hide"`.
fn veil(sh: &Shared, w: &WebviewWindow, on: bool) {
    #[cfg(target_os = "macos")]
    {
        let _ = w;
        on_main(&sh.app, move |a| {
            crate::mac::set_overlay_alpha(a, OVERLAY, if on { 0.0 } else { 1.0 })
        });
    }
    #[cfg(windows)]
    {
        let _ = sh;
        if on {
            crate::win::hide(w);
        } else {
            crate::win::show_inactive(w);
        }
    }
}

// ---------------------------------------------------------------- acceptance runs

#[cfg(feature = "e2e")]
impl Shell {
    fn test_call(&mut self, op: &str, a: &Value) -> Result<Value, String> {
        let n = |k: &str| a[k].as_f64().unwrap_or(0.0);
        match op {
            "state" => {
                let d = &self.overlay.deps;
                let sidecar = self
                    .sh
                    .sidecar
                    .lock()
                    .map_err(|_| "poisoned")?
                    .as_ref()
                    .filter(|s| s.exited().is_none())
                    .map(|s| s.pid());
                return Ok(json!({
                    "chosen": d.chosen.as_ref().map(|c| json!({ "origin": c.origin, "local": c.local, "bundled": c.bundled })),
                    "overlay": self.overlay.state(),
                    "overlayHidden": self.overlay.hidden(),
                    "overHandle": self.overlay.pointer_over_handle(),
                    "watching": self.overlay.watching(),
                    "lastInputAgoMs": self.clock.last().map(|l| self.now() - l),
                    "shortcuts": d.keys.iter().map(|(k, v)| (k.key(), v.clone())).collect::<BTreeMap<_, _>>(),
                    "message": self.message.as_ref().map(|m| m.text.clone()),
                    "searching": self.searching,
                    "serverPid": sidecar,
                    "settingsPath": self.settings_path(),
                }));
            }
            "popIn" => self.go_in(),
            // out of the way of a picture of the overlay over something else
            "hideMain" => {
                if let Some(w) = self.window(MAIN) {
                    w.hide().map_err(|e| e.to_string())?;
                }
            }
            // a way out or back: how it goes, and slower, or from a smaller overlay, to look at it
            "trip" => {
                if let Some(s) = a["slow"].as_f64() {
                    self.slow = s;
                }
                if let (Some(w), Some(h)) = (a["width"].as_f64(), a["height"].as_f64()) {
                    self.overlay.test_size = size(w, h);
                }
                return Ok(self.trip_now());
            }
            #[cfg(target_os = "macos")]
            "edge" => {
                return Ok(on_main(&self.sh.app, |_| crate::mac::edge_now()).unwrap_or(Value::Null))
            }
            // a file or a picture from a browser over a window, in the steps the system takes
            #[cfg(target_os = "macos")]
            "drop" => {
                let label = if a["window"] == json!(MAIN) {
                    MAIN
                } else {
                    OVERLAY
                };
                let w = self.window(label).ok_or("no such window")?;
                let (args, (tx, rx)) = (a.clone(), std::sync::mpsc::channel());
                on_main(&self.sh.app, move |_| crate::mac_drop::step(&w, &args, tx));
                return rx
                    .recv_timeout(Duration::from_secs(5))
                    .map_err(|_| "no answer in 5 s".into());
            }
            "togglePop" => self.toggle_pop(),
            "key" => {
                #[cfg(target_os = "macos")]
                return Ok(json!(on_main(
                    &self.sh.app,
                    |a| crate::mac::overlay_is_key(a, OVERLAY)
                )));
                #[cfg(windows)]
                return Ok(json!(self
                    .window(OVERLAY)
                    .map(|w| crate::win::is_foreground(&w))));
            }
            // a menu item by its id, as a click on it would
            "menu" => {
                let c = command_of(a["id"].as_str().unwrap_or("")).ok_or("no such item")?;
                self.command(c);
            }
            // the pointer, in the overlay's CSS px, instead of the real one
            "pointer" => {
                self.fed_pointer = true;
                let b = self.overlay.window().ok_or("no overlay")?.bounds();
                self.overlay.pointer_at((b.x + n("x"), b.y + n("y")));
                return Ok(json!({ "overHandle": self.overlay.pointer_over_handle() }));
            }
            #[cfg(target_os = "macos")]
            "seeThrough" => {
                let label = if a["window"] == json!(MAIN) {
                    MAIN
                } else {
                    OVERLAY
                };
                let w = self.window(label).ok_or("no such window")?;
                let (tx, rx) = std::sync::mpsc::channel();
                on_main(&self.sh.app, move |_| crate::mac::see_through(&w, tx));
                return rx
                    .recv_timeout(Duration::from_secs(5))
                    .map_err(|_| "no answer in 5 s".into());
            }
            // put the overlay somewhere and end the move there
            "move" => {
                let mut b = self.overlay.window().ok_or("no overlay")?.bounds();
                (b.x, b.y) = (n("x"), n("y"));
                if let Some(w) = self.window(OVERLAY) {
                    windows::set_logical_bounds(&w, b);
                }
                return Ok(json!(self.overlay.moved()));
            }
            "windowNumber" => {
                #[cfg(target_os = "macos")]
                return Ok(json!(on_main(
                    &self.sh.app,
                    |a| crate::mac::overlay_number(a, OVERLAY)
                )));
                #[cfg(windows)]
                return Ok(json!(self.window(OVERLAY).map(|w| crate::win::number(&w))));
            }
            "quit" => {
                self.sh.send(Msg::Quit);
            }
            _ => return Err(format!("no op {op}")),
        }
        Ok(json!(self.overlay.state()))
    }
}

/// What the app's own pages ask for, and the words they show.
pub fn words() -> Value {
    json!(table())
}

pub fn parse_link(link: &str) -> Value {
    parse_pair_link(link).map_or(Value::Null, |r| json!({ "host": r.host, "token": r.token }))
}

pub fn caller(w: &WebviewWindow) -> Caller {
    Caller {
        label: w.label().into(),
        origin: origin_of_window(w),
    }
}

pub fn menu_command(id: &str) -> Option<Msg> {
    command_of(id).map(Msg::Command)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folders() -> Folders {
        Folders {
            home: "/h".into(),
            app_data: "/h/app".into(),
            resources: "/r".into(),
            electron: "/h/LivePad".into(),
        }
    }
    fn env(vars: &[(&str, &str)]) -> Env {
        env_from(
            &|k| {
                vars.iter()
                    .find(|(n, _)| *n == k)
                    .map(|(_, v)| v.to_string())
            },
            &folders(),
        )
    }

    #[test]
    fn an_ordinary_start_uses_the_real_folders() {
        let e = env(&[]);
        assert!(!e.test && !e.hidden);
        assert_eq!(e.user_data, Path::new("/h/app"));
        assert_eq!(e.config_dir, Path::new("/h/.config/livepad"));
        assert!(!e.config_named && env(&[("LIVEPAD_CONFIG_DIR", "/c")]).config_named);
        assert_eq!(e.resources, Path::new("/r"));
        assert_eq!(e.port, None);
        assert_eq!(
            e.electron.as_deref(),
            Some(Path::new("/h/LivePad/desktop.json"))
        );
    }

    #[test]
    fn a_test_instance_stays_out_of_them_and_off_port_7777() {
        let e = env(&[("LIVEPAD_TEST", "1")]);
        assert!(!e.user_data.starts_with("/h") && !e.config_dir.starts_with("/h"));
        assert_eq!((e.port, e.electron.clone()), (Some(7793), None));
        let e = env(&[
            ("LIVEPAD_TEST", "1"),
            ("LIVEPAD_TEST_HIDDEN", "1"),
            ("LIVEPAD_USER_DATA", "/t/u"),
            ("LIVEPAD_PORT", "7841"),
            ("LIVEPAD_CONFIG_DIR", "/t/c"),
        ]);
        assert!(e.hidden);
        assert_eq!(
            (e.port, e.user_data.as_path(), e.config_dir.as_path()),
            (Some(7841), Path::new("/t/u"), Path::new("/t/c"))
        );
        assert!(
            !env(&[("LIVEPAD_TEST_HIDDEN", "1")]).hidden,
            "hidden is for test instances only"
        );
        assert_eq!(env(&[("LIVEPAD_PORT", "0")]).port, None);
    }

    #[test]
    fn the_first_start_takes_port_remote_and_shortcuts_from_the_electron_app() {
        let electron = r#"{"port":7780,"shortcuts":{"hide":"Alt+H"},"overlay":{"byDisplay":{"1":{"x":1,"y":2,"width":3,"height":4,"opacity":1}}}}"#;
        let s = first_settings(None, Some(electron));
        assert_eq!(
            (
                s.port,
                s.shortcuts.hide.as_str(),
                s.overlay.by_display.len()
            ),
            (7780, "Alt+H", 0)
        );
        assert_eq!(
            first_settings(Some(r#"{"port":7790}"#), Some(electron)).port,
            7790
        );
        assert_eq!(first_settings(None, None), DesktopSettings::default());
        assert_eq!(
            first_settings(Some("{broken"), None),
            DesktopSettings::default()
        );
    }

    #[test]
    fn the_trials_folder_is_carried_over_once() {
        let root = std::env::temp_dir().join(format!("livepad-trial-{}", std::process::id()));
        let (old, new) = (root.join("old"), root.join("new"));
        let put = |p: PathBuf, s: &str| {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, s).unwrap();
        };
        assert_eq!(carry_trial(&old, &new), Ok(vec![]));
        put(old.join("desktop.json"), "{}");
        put(old.join("data/ses_1/events.jsonl"), "line");
        put(old.join("logs/desktop.log"), "old");
        assert_eq!(carry_trial(&old, &new), Ok(vec!["desktop.json", "data"]));
        let read = |p: &str| std::fs::read_to_string(new.join(p)).ok();
        assert_eq!(read("desktop.json").as_deref(), Some("{}"));
        assert_eq!(read("data/ses_1/events.jsonl").as_deref(), Some("line"));
        assert_eq!(read("logs/desktop.log"), None);
        // what is there is never written over, and the trial's own stays
        put(new.join("desktop.json"), "mine");
        put(old.join("data/ses_2/events.jsonl"), "later");
        assert_eq!(carry_trial(&old, &new), Ok(vec![]));
        assert_eq!(read("desktop.json").as_deref(), Some("mine"));
        assert_eq!(read("data/ses_2/events.jsonl"), None);
        assert!(old.join("data/ses_1/events.jsonl").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn log_lines_carry_the_time() {
        let at = |s| stamp(SystemTime::UNIX_EPOCH + Duration::from_millis(s));
        assert_eq!(at(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(at(951_782_400_123), "2000-02-29T00:00:00.123Z");
        assert_eq!(at(1_797_085_726_000), "2026-12-12T14:28:46.000Z");
    }

    #[test]
    fn a_window_opened_after_unpairing_gets_the_new_key() {
        let dir = std::env::temp_dir().join(format!("livepad-key-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut c = Chosen {
            origin: "http://127.0.0.1:7777".into(),
            token: "old".into(),
            local: true,
            bundled: true,
            config: Some(dir.clone()),
        };
        assert_eq!(c.key(), "old");
        std::fs::write(dir.join("token"), "new\n").unwrap();
        assert_eq!(c.key(), "new");
        // another computer's key is not in a file here
        c.config = None;
        assert_eq!(c.key(), "old");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_pairing_link_becomes_host_and_token_or_nothing() {
        assert_eq!(parse_link("nonsense"), Value::Null);
        assert!(words()["appName"].is_string());
    }
}
