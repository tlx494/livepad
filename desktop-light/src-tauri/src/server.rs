//! Finding the server (review 3, decision 2): a server on another computer if
//! one is chosen, else the one already running on this computer (say, a
//! LaunchAgent), else the server pack inside the app, else none. Never a second
//! server beside a running one. Everything that touches the outside world comes
//! in as a dependency, so the choice tests with fakes.

use crate::settings::DesktopSettings;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, PartialEq)]
pub enum Health {
    LivePad { platform: Option<String> },
    Nothing,
    Foreign { detail: String },
}

#[derive(Clone, Debug, PartialEq)]
pub enum FetchError {
    /// refused, no such host, no route: nobody is there
    Nobody,
    Timeout,
    Garbage(String),
}

pub trait Fetch {
    fn get(&self, url: &str, timeout: Duration) -> Result<(u16, String), FetchError>;
}

impl<F: Fn(&str, Duration) -> Result<(u16, String), FetchError>> Fetch for F {
    fn get(&self, url: &str, timeout: Duration) -> Result<(u16, String), FetchError> {
        self(url, timeout)
    }
}

/// What answers on `origin`: LivePad (its /healthz JSON), nothing (connection
/// refused), or something else holding the port.
pub fn probe_health(fetch: &dyn Fetch, origin: &str, timeout: Duration) -> Health {
    match fetch.get(&format!("{origin}/healthz"), timeout) {
        Err(FetchError::Nobody) => Health::Nothing,
        Err(FetchError::Timeout) => Health::Foreign {
            detail: "no answer".into(),
        },
        Err(FetchError::Garbage(d)) => Health::Foreign { detail: d },
        Ok((status, body)) => {
            let j: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            if (200..300).contains(&status) && j["ok"] == true && j["clients"].is_number() {
                return Health::LivePad {
                    platform: j["platform"].as_str().map(Into::into),
                };
            }
            Health::Foreign {
                detail: format!("HTTP {status}"),
            }
        }
    }
}

pub const PROBE: Duration = Duration::from_secs(5);

pub type Env<'a> = &'a dyn Fn(&str) -> Option<String>;

pub fn config_dir(env: Env, home: &Path) -> PathBuf {
    match env("LIVEPAD_CONFIG_DIR").filter(|v| !v.is_empty()) {
        Some(d) => d.into(),
        None => home.join(".config").join("livepad"),
    }
}

pub type ReadFile<'a> = &'a dyn Fn(&Path) -> Option<String>;

pub fn read_token(read: ReadFile, dir: &Path) -> Option<String> {
    read(&dir.join("token"))
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
}

#[derive(Clone, Debug, PartialEq)]
pub enum Choice {
    Remote {
        origin: String,
        host: String,
        token: String,
        up: bool,
    },
    Running {
        origin: String,
        token: String,
    },
    NoToken {
        origin: String,
        path: PathBuf,
    },
    /// start the pack's server on the first of these ports it gets
    Start {
        ports: Vec<u16>,
    },
    /// nothing answers and this build carries no server
    NoServer {
        port: u16,
    },
    Foreign {
        port: u16,
        detail: String,
    },
}

pub fn local_origin(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

/// Known before anything answers, so the windows' scripts can carry it.
pub fn expected_origin(s: &DesktopSettings) -> String {
    match &s.remote {
        Some(r) => format!("http://{}", r.host),
        None => local_origin(s.port),
    }
}

/// How many ports after the usual one are tried when that one is taken.
const MORE_PORTS: u16 = 10;
/// launch.mjs ends with this when another program holds the port.
pub const PORT_TAKEN: i32 = 98;

/// The ports for the app's own server, best first: the one it had last time,
/// the usual one unless something answers there, then the ones after it.
pub fn own_ports(s: &DesktopSettings, usual_is_free: bool) -> Vec<u16> {
    let before = s
        .own_port
        .filter(|o| o.instead_of == s.port)
        .map(|o| o.port);
    let mut out: Vec<u16> = vec![];
    for p in before
        .into_iter()
        .chain(usual_is_free.then_some(s.port))
        .chain((1..=MORE_PORTS).filter_map(|n| s.port.checked_add(n)))
    {
        if !out.contains(&p) && (usual_is_free || p != s.port) {
            out.push(p);
        }
    }
    out
}

/// Where the app's own server keeps its key and the person's keys: in the app's
/// folder. A computer that had LivePad before it was a download keeps the
/// folder it had, and one named by LIVEPAD_CONFIG_DIR is the only one used.
pub fn own_config_dir(
    named: bool,
    shared: &Path,
    user_data: &Path,
    exists: &dyn Fn(&Path) -> bool,
) -> PathBuf {
    let own = user_data.join("config");
    if named || (!exists(&own.join("token")) && exists(&shared.join("token"))) {
        shared.into()
    } else {
        own
    }
}

pub struct ChooseDeps<'a> {
    pub fetch: &'a dyn Fetch,
    pub read_file: ReadFile<'a>,
    pub config_dir: &'a Path,
    /// this build has a server pack
    pub has_pack: bool,
}

pub fn choose_server(s: &DesktopSettings, d: &ChooseDeps) -> Choice {
    let origin = expected_origin(s);
    let health = probe_health(d.fetch, &origin, PROBE);
    if let Some(r) = &s.remote {
        return Choice::Remote {
            origin,
            host: r.host.clone(),
            token: r.token.clone(),
            up: matches!(health, Health::LivePad { .. }),
        };
    }
    match health {
        Health::LivePad { .. } => match read_token(d.read_file, d.config_dir) {
            Some(token) => Choice::Running { origin, token },
            // somebody else's, another account on this computer for one
            None if d.has_pack => Choice::Start {
                ports: own_ports(s, false),
            },
            None => Choice::NoToken {
                origin,
                path: d.config_dir.join("token"),
            },
        },
        Health::Foreign { .. } if d.has_pack => Choice::Start {
            ports: own_ports(s, false),
        },
        Health::Foreign { detail } => Choice::Foreign {
            port: s.port,
            detail,
        },
        Health::Nothing if d.has_pack => Choice::Start {
            ports: own_ports(s, true),
        },
        Health::Nothing => Choice::NoServer { port: s.port },
    }
}

/// The server pack inside the app (scripts/stage-server.mjs).
#[derive(Clone, Debug, PartialEq)]
pub struct Pack {
    pub node: PathBuf,
    pub launch: PathBuf,
    pub dir: PathBuf,
    pub web_dist: PathBuf,
}

pub fn pack_paths(resources: &Path, windows: bool) -> Pack {
    let root = resources.join("pack");
    let dir = root.join("server");
    Pack {
        node: dir.join(if windows { "node.exe" } else { "node" }),
        launch: dir.join("dist").join("launch.mjs"),
        web_dist: root.join("web").join("dist"),
        dir,
    }
}

pub struct BundledEnv<'a> {
    pub base: &'a BTreeMap<String, String>,
    pub port: u16,
    pub data_dir: &'a Path,
    pub web_dist: &'a Path,
    pub config_dir: &'a Path,
    pub mac: bool,
}

/// The environment of the server this app starts.
pub fn bundled_env(o: &BundledEnv) -> BTreeMap<String, String> {
    let mut env = o.base.clone();
    // another program's settings for its own Node must not reach this one
    for k in [
        "ELECTRON_RUN_AS_NODE",
        "NODE_OPTIONS",
        "LIVEPAD_TEST_CONTROL",
        "LIVEPAD_TEST_TOKEN",
    ] {
        env.remove(k);
    }
    let path = |p: &Path| p.to_string_lossy().into_owned();
    env.insert("LIVEPAD_PORT".into(), o.port.to_string());
    env.insert("LIVEPAD_DATA_DIR".into(), path(o.data_dir));
    env.insert("LIVEPAD_WEB_DIST".into(), path(o.web_dist));
    env.insert("LIVEPAD_CONFIG_DIR".into(), path(o.config_dir));
    // the first word on the network is what makes the Mac ask about it: not before somebody pairs a phone
    env.entry("LIVEPAD_ANNOUNCE".into())
        .or_insert_with(|| "pair".into());
    if !o.mac {
        env.insert("LIVEPAD_CAFFEINATE".into(), "0".into());
    }
    env
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wait {
    Up,
    Exited,
    Timeout,
}

/// Wait for /healthz to say LivePad, or for the process to stop, or the time to run out.
pub fn wait_healthy(
    fetch: &dyn Fetch,
    origin: &str,
    timeout: Duration,
    exited: &mut dyn FnMut() -> bool,
    sleep: &dyn Fn(Duration),
) -> Wait {
    let t0 = Instant::now();
    loop {
        if exited() {
            return Wait::Exited;
        }
        if matches!(
            probe_health(fetch, origin, Duration::from_millis(1500)),
            Health::LivePad { .. }
        ) {
            return Wait::Up;
        }
        if exited() {
            return Wait::Exited;
        }
        if t0.elapsed() >= timeout {
            return Wait::Timeout;
        }
        sleep(Duration::from_millis(100));
    }
}

/// Six digits, or the 22 characters in the pairing picture: good once, for ten
/// minutes, and exchanged for the lasting token. A token is longer.
pub fn is_code(s: &str) -> bool {
    (s.len() == 6 && s.bytes().all(|b| b.is_ascii_digit()))
        || (s.len() == 22
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)))
}

#[derive(Clone, Debug, PartialEq)]
pub enum NoToken {
    Wrong,
    /// too many tries: seconds until one is taken again
    Wait(u64),
    Away,
}

/// The token of the LivePad at `host` for a code it shows now.
pub fn token_for(host: &str, code: &str, timeout: Duration) -> Result<String, NoToken> {
    let body = json!({ "code": code, "deviceName": "Desktop" }).to_string();
    let (status, answer) =
        ask(&format!("http://{host}/api/pair"), Some(&body), timeout).map_err(|_| NoToken::Away)?;
    let j: Value = serde_json::from_str(&answer).unwrap_or(Value::Null);
    match (status, j["token"].as_str()) {
        (200, Some(t)) if !t.is_empty() => Ok(t.into()),
        (429, _) => Err(NoToken::Wait(j["waitS"].as_u64().unwrap_or(30))),
        (400 | 403, _) => Err(NoToken::Wrong),
        _ => Err(NoToken::Away),
    }
}

/// Plain HTTP over TCP: all the shell ever asks is /healthz, and a token for a code.
pub struct Http;

impl Fetch for Http {
    fn get(&self, url: &str, timeout: Duration) -> Result<(u16, String), FetchError> {
        ask(url, None, timeout)
    }
}

/// A GET, or a POST of this JSON.
fn ask(url: &str, json: Option<&str>, timeout: Duration) -> Result<(u16, String), FetchError> {
    let u = url::Url::parse(url).map_err(|e| FetchError::Garbage(e.to_string()))?;
    let host = u.host_str().ok_or(FetchError::Nobody)?;
    let port = u.port_or_known_default().unwrap_or(80);
    let deadline = Instant::now() + timeout;
    let left = || {
        deadline
            .checked_duration_since(Instant::now())
            .filter(|d| !d.is_zero())
            .ok_or(FetchError::Timeout)
    };
    let mut stream = None;
    let mut why = FetchError::Nobody;
    for a in (host, port)
        .to_socket_addrs()
        .map_err(|_| FetchError::Nobody)?
    {
        let (wait, nobody) = connect_wait(&a, left()?, cfg!(windows));
        match TcpStream::connect_timeout(&a, wait) {
            Err(e) if nobody && kind(&e) == FetchError::Timeout => why = FetchError::Nobody,
            Ok(s) => {
                stream = Some(s);
                break;
            }
            Err(e) => why = kind(&e),
        }
    }
    let mut s = stream.ok_or(why)?;
    // HTTP/1.0: the answer ends when the connection does, and is never chunked
    let (method, more) = json.map_or(("GET", String::new()), |b| {
        (
            "POST",
            format!(
                "Content-Type: application/json\r\nContent-Length: {}\r\n",
                b.len()
            ),
        )
    });
    let ask = format!("{method} {} HTTP/1.0\r\nHost: {host}:{port}\r\nAccept: application/json\r\n{more}Connection: close\r\n\r\n{}", u.path(), json.unwrap_or(""));
    s.set_write_timeout(Some(left()?)).ok();
    s.write_all(ask.as_bytes()).map_err(|e| kind(&e))?;
    let mut raw = Vec::new();
    let mut buf = [0u8; 4096];
    while raw.len() < 65536 {
        s.set_read_timeout(Some(left()?)).ok();
        match s.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => raw.extend_from_slice(&buf[..n]),
            // something was there and hung up on us: not nobody
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                return Err(FetchError::Timeout)
            }
            Err(e) => return Err(FetchError::Garbage(e.to_string())),
        }
    }
    parse_response(&raw)
}

/// How long to wait for a connection, and whether silence means nobody is there.
/// Windows tries a refused connection again for about 2 s, also on the same
/// computer, where a program that listens is connected at once by the system.
fn connect_wait(to: &SocketAddr, left: Duration, windows: bool) -> (Duration, bool) {
    const SAME_COMPUTER: Duration = Duration::from_millis(300);
    if windows && to.ip().is_loopback() && left > SAME_COMPUTER {
        (SAME_COMPUTER, true)
    } else {
        (left, false)
    }
}

fn kind(e: &std::io::Error) -> FetchError {
    match e.kind() {
        ErrorKind::ConnectionRefused
        | ErrorKind::HostUnreachable
        | ErrorKind::NetworkUnreachable
        | ErrorKind::AddrNotAvailable
        | ErrorKind::NotFound => FetchError::Nobody,
        ErrorKind::TimedOut | ErrorKind::WouldBlock => FetchError::Timeout,
        k => FetchError::Garbage(k.to_string()),
    }
}

fn parse_response(raw: &[u8]) -> Result<(u16, String), FetchError> {
    let text = String::from_utf8_lossy(raw);
    let (head, body) = text
        .split_once("\r\n\r\n")
        .ok_or_else(|| FetchError::Garbage("not HTTP".into()))?;
    let mut first = head.lines().next().unwrap_or("").split(' ');
    let status = match (first.next(), first.next().and_then(|s| s.parse().ok())) {
        (Some(v), Some(s)) if v.starts_with("HTTP/") => s,
        _ => return Err(FetchError::Garbage("not HTTP".into())),
    };
    Ok((status, body.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{OwnPort, Remote};
    use std::cell::{Cell, RefCell};

    /// Answers one request with this, and gives back what was asked.
    fn once(answer: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let host = l.local_addr().unwrap().to_string();
        let asked = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut got = String::new();
            let mut buf = [0u8; 1024];
            while !got.ends_with('}') {
                let n = s.read(&mut buf).unwrap();
                got.push_str(&String::from_utf8_lossy(&buf[..n]));
            }
            s.write_all(answer.as_bytes()).unwrap();
            got
        });
        (host, asked)
    }

    #[test]
    fn a_code_is_not_a_token() {
        assert!(is_code("012345") && is_code("AbCdEfGhIjKlMnOpQrStU-"));
        for t in [
            "",
            "12345",
            "12345a",
            "AbCdEfGhIjKlMnOpQrSt/=",
            &"a".repeat(64),
        ] {
            assert!(!is_code(t), "{t}");
        }
    }

    #[test]
    fn a_code_becomes_the_token_or_says_why_not() {
        const WAIT: Duration = Duration::from_secs(3);
        let (host, asked) = once("HTTP/1.1 200 OK\r\n\r\n{\"token\":\"abc\"}");
        assert_eq!(token_for(&host, "012345", WAIT), Ok("abc".into()));
        let asked = asked.join().unwrap();
        assert!(asked.starts_with("POST /api/pair HTTP/1.0\r\n"), "{asked}");
        assert!(asked.contains(r#""code":"012345""#), "{asked}");
        for (answer, why) in [
            (
                "HTTP/1.1 403 Forbidden\r\n\r\n{\"error\":\"wrong_code\"}",
                NoToken::Wrong,
            ),
            (
                "HTTP/1.1 429 Wait\r\n\r\n{\"error\":\"wait\",\"waitS\":60}",
                NoToken::Wait(60),
            ),
            ("HTTP/1.1 200 OK\r\n\r\n<html>", NoToken::Away),
        ] {
            assert_eq!(token_for(&once(answer).0, "012345", WAIT), Err(why));
        }
    }

    type Got = Result<(u16, String), FetchError>;
    fn refused(_: &str, _: Duration) -> Got {
        Err(FetchError::Nobody)
    }
    fn livepad(_: &str, _: Duration) -> Got {
        Ok((
            200,
            r#"{"ok":true,"clients":0,"speech":false,"platform":"win32"}"#.into(),
        ))
    }
    fn foreign_http(_: &str, _: Duration) -> Got {
        Ok((200, "<html>some other app</html>".into()))
    }
    fn silent(_: &str, _: Duration) -> Got {
        Err(FetchError::Timeout)
    }
    fn garbage(_: &str, _: Duration) -> Got {
        Err(FetchError::Garbage("not HTTP".into()))
    }
    const LOCAL: &str = "http://127.0.0.1:7777";

    mod probe {
        use super::*;
        #[test]
        fn knows_livepad_by_its_healthz_json() {
            assert_eq!(
                probe_health(&livepad, LOCAL, PROBE),
                Health::LivePad {
                    platform: Some("win32".into())
                }
            );
        }
        #[test]
        fn says_nothing_is_there_when_the_connection_is_refused() {
            assert_eq!(probe_health(&refused, LOCAL, PROBE), Health::Nothing);
        }
        #[test]
        fn says_foreign_for_another_programs_answer_silence_or_garbage() {
            for f in [foreign_http, silent, garbage] {
                assert!(matches!(
                    probe_health(&f, "x", PROBE),
                    Health::Foreign { .. }
                ));
            }
            let e404 = |_: &str, _: Duration| -> Got { Ok((404, "{}".into())) };
            assert_eq!(
                probe_health(&e404, "x", PROBE),
                Health::Foreign {
                    detail: "HTTP 404".into()
                }
            );
        }
        #[test]
        fn asks_healthz_on_the_origin() {
            let seen = RefCell::new(vec![]);
            let f = |u: &str, _: Duration| -> Got {
                seen.borrow_mut().push(u.to_string());
                Ok((200, "{}".into()))
            };
            probe_health(&f, "http://127.0.0.1:7793", PROBE);
            assert_eq!(*seen.borrow(), ["http://127.0.0.1:7793/healthz"]);
        }
    }

    mod token_and_config_dir {
        use super::*;
        #[test]
        fn reads_the_home_config_folder_unless_livepad_config_dir_is_set() {
            assert_eq!(
                config_dir(&|_| None, Path::new("/Users/x")),
                Path::new("/Users/x/.config/livepad")
            );
            assert_eq!(
                config_dir(
                    &|k| (k == "LIVEPAD_CONFIG_DIR").then(|| "/tmp/c".into()),
                    Path::new("/Users/x")
                ),
                Path::new("/tmp/c")
            );
        }
        #[test]
        fn reads_and_trims_the_token_none_when_missing_or_empty() {
            let dir = Path::new("/c");
            assert_eq!(
                read_token(
                    &|p| (p == Path::new("/c/token")).then(|| "abc\n".into()),
                    dir
                )
                .as_deref(),
                Some("abc")
            );
            assert_eq!(read_token(&|_| None, dir), None);
            assert_eq!(read_token(&|_| Some("  \n".into()), dir), None);
        }
    }

    mod choose {
        use super::*;
        fn token_file(p: &Path) -> Option<String> {
            (p == Path::new("/cfg/token")).then(|| "tok\n".into())
        }
        fn choose(s: &DesktopSettings, fetch: &dyn Fetch, has_pack: bool) -> Choice {
            choose_server(
                s,
                &ChooseDeps {
                    fetch,
                    read_file: &token_file,
                    config_dir: Path::new("/cfg"),
                    has_pack,
                },
            )
        }
        #[test]
        fn uses_a_running_server_and_starts_none() {
            for has_pack in [true, false] {
                assert_eq!(
                    choose(&DesktopSettings::default(), &livepad, has_pack),
                    Choice::Running {
                        origin: LOCAL.into(),
                        token: "tok".into()
                    }
                );
            }
        }
        #[test]
        fn starts_the_bundled_server_when_nothing_answers() {
            let s = DesktopSettings {
                port: 7795,
                ..Default::default()
            };
            assert_eq!(
                choose(&s, &refused, true),
                Choice::Start {
                    ports: (7795..=7805).collect()
                }
            );
        }
        #[test]
        fn without_a_server_pack_it_starts_nothing_and_says_so() {
            assert_eq!(
                choose(&DesktopSettings::default(), &refused, false),
                Choice::NoServer { port: 7777 }
            );
        }
        #[test]
        fn a_foreign_process_on_the_port_is_named_or_with_a_pack_gone_round() {
            let s = DesktopSettings::default();
            assert!(matches!(
                choose(&s, &foreign_http, false),
                Choice::Foreign { port: 7777, .. }
            ));
            for f in [foreign_http, silent, garbage] {
                assert_eq!(
                    choose(&s, &f, true),
                    Choice::Start {
                        ports: (7778..=7787).collect()
                    }
                );
            }
        }
        #[test]
        fn a_port_the_own_server_had_comes_first_while_the_usual_one_is_the_same() {
            let mut s = DesktopSettings {
                own_port: Some(OwnPort {
                    instead_of: 7777,
                    port: 7779,
                }),
                ..Default::default()
            };
            assert_eq!(own_ports(&s, true)[..3], [7779, 7777, 7778]);
            assert_eq!(own_ports(&s, false)[..3], [7779, 7778, 7780]);
            s.port = 7800;
            assert_eq!(own_ports(&s, true)[..2], [7800, 7801]);
            s.port = 65535;
            assert_eq!(own_ports(&s, true), [65535]);
        }
        #[test]
        fn the_own_server_keeps_its_keys_in_the_apps_folder_unless_there_were_some_before() {
            fn dir(named: bool, there: &[&str]) -> PathBuf {
                own_config_dir(
                    named,
                    Path::new("/h/.config/livepad"),
                    Path::new("/a"),
                    &|p| there.iter().any(|t| Path::new(t) == p),
                )
            }
            let (old, own) = ("/h/.config/livepad/token", "/a/config/token");
            assert_eq!(dir(false, &[]), Path::new("/a/config"));
            assert_eq!(dir(false, &[old]), Path::new("/h/.config/livepad"));
            assert_eq!(dir(false, &[old, own]), Path::new("/a/config"));
            assert_eq!(dir(true, &[own]), Path::new("/h/.config/livepad"));
        }
        #[test]
        fn a_running_server_without_a_token_file_is_somebody_elses() {
            let c = |has_pack| {
                choose_server(
                    &DesktopSettings::default(),
                    &ChooseDeps {
                        fetch: &livepad,
                        read_file: &|_| None,
                        config_dir: Path::new("/none"),
                        has_pack,
                    },
                )
            };
            assert_eq!(
                c(true),
                Choice::Start {
                    ports: (7778..=7787).collect()
                }
            );
            assert_eq!(
                c(false),
                Choice::NoToken {
                    origin: LOCAL.into(),
                    path: "/none/token".into()
                }
            );
        }
        #[test]
        fn prefers_a_chosen_remote_computer_up_or_down() {
            let s = DesktopSettings {
                remote: Some(Remote {
                    host: "192.168.1.20:7777".into(),
                    token: "rt".into(),
                }),
                ..Default::default()
            };
            let seen = RefCell::new(vec![]);
            let f = |u: &str, _: Duration| -> Got {
                seen.borrow_mut().push(u.to_string());
                Ok((200, r#"{"ok":true,"clients":1}"#.into()))
            };
            let remote = |up| Choice::Remote {
                origin: "http://192.168.1.20:7777".into(),
                host: "192.168.1.20:7777".into(),
                token: "rt".into(),
                up,
            };
            assert_eq!(choose(&s, &f, true), remote(true));
            assert_eq!(*seen.borrow(), ["http://192.168.1.20:7777/healthz"]);
            assert_eq!(choose(&s, &refused, true), remote(false));
        }
    }

    mod bundled {
        use super::*;
        fn env(mac: bool) -> BTreeMap<String, String> {
            let base = BTreeMap::from(
                [
                    ("PATH", "/bin"),
                    ("ELECTRON_RUN_AS_NODE", "1"),
                    ("NODE_OPTIONS", "--inspect"),
                    ("LIVEPAD_PORT", "1"),
                ]
                .map(|(k, v)| (k.to_string(), v.to_string())),
            );
            bundled_env(&BundledEnv {
                base: &base,
                port: 7795,
                data_dir: Path::new("/u/data"),
                web_dist: Path::new("/r/web/dist"),
                config_dir: Path::new("/cfg"),
                mac,
            })
        }
        #[test]
        fn sets_port_data_web_config_and_drops_other_programs_variables() {
            let e = env(true);
            for (k, v) in [
                ("PATH", "/bin"),
                ("LIVEPAD_PORT", "7795"),
                ("LIVEPAD_DATA_DIR", "/u/data"),
                ("LIVEPAD_WEB_DIST", "/r/web/dist"),
                ("LIVEPAD_CONFIG_DIR", "/cfg"),
                ("LIVEPAD_ANNOUNCE", "pair"),
            ] {
                assert_eq!(e[k], v);
            }
            assert!(!e.contains_key("ELECTRON_RUN_AS_NODE") && !e.contains_key("NODE_OPTIONS"));
            assert!(!e.contains_key("LIVEPAD_CAFFEINATE"));
        }
        #[test]
        fn turns_caffeinate_off_off_macos() {
            assert_eq!(env(false)["LIVEPAD_CAFFEINATE"], "0");
        }
        #[test]
        fn the_pack_sits_in_the_apps_resources() {
            let p = pack_paths(Path::new("/A/Resources"), false);
            assert_eq!(
                p.launch,
                Path::new("/A/Resources/pack/server/dist/launch.mjs")
            );
            assert_eq!(p.node, Path::new("/A/Resources/pack/server/node"));
            assert_eq!(p.web_dist, Path::new("/A/Resources/pack/web/dist"));
            assert!(pack_paths(Path::new("/A"), true).node.ends_with("node.exe"));
        }
    }

    mod wait {
        use super::*;
        const TEN: Duration = Duration::from_secs(10);
        #[test]
        fn is_up_once_healthz_answers() {
            let n = Cell::new(0);
            let f = |u: &str, t: Duration| -> Got {
                n.set(n.get() + 1);
                if n.get() < 3 {
                    refused(u, t)
                } else {
                    livepad(u, t)
                }
            };
            assert_eq!(wait_healthy(&f, "x", TEN, &mut || false, &|_| {}), Wait::Up);
            assert_eq!(n.get(), 3);
        }
        #[test]
        fn stops_when_the_process_exits() {
            assert_eq!(
                wait_healthy(&refused, "x", TEN, &mut || true, &|_| {}),
                Wait::Exited
            );
        }
        #[test]
        fn times_out() {
            assert_eq!(
                wait_healthy(&refused, "x", Duration::ZERO, &mut || false, &|_| {}),
                Wait::Timeout
            );
        }
    }

    /// The real client against a real socket, on a port the system picks.
    mod http {
        use super::*;
        use std::net::TcpListener;
        fn serve(answer: &'static str) -> String {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = l.local_addr().unwrap().port();
            std::thread::spawn(move || {
                let (mut s, _) = l.accept().unwrap();
                let _ = s.read(&mut [0; 1024]);
                let _ = s.write_all(answer.as_bytes());
                if answer.is_empty() {
                    std::thread::sleep(Duration::from_secs(2));
                }
            });
            local_origin(port)
        }
        #[test]
        fn reads_an_answer() {
            let o = serve("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{\"ok\":true,\"clients\":2}");
            assert_eq!(
                probe_health(&Http, &o, PROBE),
                Health::LivePad { platform: None }
            );
        }
        #[test]
        fn a_closed_port_is_nobody() {
            let port = TcpListener::bind("127.0.0.1:0")
                .unwrap()
                .local_addr()
                .unwrap()
                .port();
            assert_eq!(
                probe_health(&Http, &local_origin(port), PROBE),
                Health::Nothing
            );
        }
        #[test]
        fn silence_and_another_protocol_are_foreign() {
            assert_eq!(
                probe_health(&Http, &serve(""), Duration::from_millis(200)),
                Health::Foreign {
                    detail: "no answer".into()
                }
            );
            assert_eq!(
                probe_health(&Http, &serve("SSH-2.0-x\r\n"), PROBE),
                Health::Foreign {
                    detail: "not HTTP".into()
                }
            );
        }
    }

    #[test]
    fn a_closed_port_on_this_computer_is_known_at_once_on_windows() {
        let left = Duration::from_secs(5);
        let wait = |a: &str, left, win| connect_wait(&a.parse().unwrap(), left, win);
        assert_eq!(
            wait("127.0.0.1:7777", left, true),
            (Duration::from_millis(300), true)
        );
        assert_eq!(wait("127.0.0.1:7777", left, false), (left, false));
        assert_eq!(wait("192.168.1.2:7777", left, true), (left, false));
        let last = Duration::from_millis(100);
        assert_eq!(wait("127.0.0.1:7777", last, true), (last, false));
    }
}
