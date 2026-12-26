//! The acceptance runs' way in (feature `e2e` only, never in the app anyone
//! gets): loopback HTTP on LIVEPAD_TEST_CONTROL, every request carrying
//! `X-LivePad-Test: <LIVEPAD_TEST_TOKEN>`.
//!   GET  /state      what the old harness read from __livepad.state()
//!   GET  /windows    label, url, bounds, visible, focused, click-through
//!   POST /eval       {"window":"main","code":"return 1"}: an async function body in the page
//!   POST /call       {"op":"popIn", ...}: see shell.rs, test_call

use crate::shell::{Msg, Shared};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::Manager;

type Waiting = Mutex<HashMap<u64, Sender<String>>>;
static WAITING: OnceLock<Waiting> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(1);

fn waiting() -> &'static Waiting {
    WAITING.get_or_init(Default::default)
}

/// The page's answer to an /eval (command `e2e_result`).
pub fn result(id: u64, text: String) {
    if let Some(tx) = waiting().lock().ok().and_then(|mut w| w.remove(&id)) {
        let _ = tx.send(text);
    }
}

pub trait Control: Send + Sync + 'static {
    fn state(&self) -> Value;
    fn windows(&self) -> Value;
    /// runs a script in a window's page
    fn eval(&self, window: &str, script: String) -> Result<(), String>;
    fn call(&self, op: &str, args: &Value) -> Result<Value, String>;
}

pub fn wrap(id: u64, body: &str) -> String {
    format!(
        "(async()=>{{let r;try{{const v=await (async()=>{{{body}\n}})();r={{ok:true,value:v===undefined?null:v}}}}catch(e){{r={{ok:false,error:String(e&&e.stack||e)}}}};window.__TAURI_INTERNALS__.invoke('e2e_result',{{id:{id},text:JSON.stringify(r)}})}})()"
    )
}

pub fn start(c: Arc<dyn Control>) -> Result<u16, String> {
    let port: u16 = std::env::var("LIVEPAD_TEST_CONTROL")
        .ok()
        .and_then(|p| p.parse().ok())
        .ok_or("no LIVEPAD_TEST_CONTROL")?;
    let token = std::env::var("LIVEPAD_TEST_TOKEN").unwrap_or_default();
    if token.len() < 8 {
        return Err("LIVEPAD_TEST_TOKEN is missing or short".into());
    }
    let l = TcpListener::bind(("127.0.0.1", port)).map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let (c, token) = (c.clone(), token.clone());
            std::thread::spawn(move || {
                let _ = serve(s, &token, c.as_ref());
            });
        }
    });
    Ok(port)
}

fn serve(s: TcpStream, token: &str, c: &dyn Control) -> std::io::Result<()> {
    s.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut r = BufReader::new(s.try_clone()?);
    let mut line = String::new();
    r.read_line(&mut line)?;
    let mut p = line.split_whitespace();
    let (method, path) = (
        p.next().unwrap_or("").to_string(),
        p.next().unwrap_or("").to_string(),
    );
    let (mut len, mut given) = (0usize, String::new());
    loop {
        let mut h = String::new();
        if r.read_line(&mut h)? == 0 || h.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            match k.trim().to_ascii_lowercase().as_str() {
                "content-length" => len = v.trim().parse().unwrap_or(0).min(4_000_000),
                "x-livepad-test" => given = v.trim().to_string(),
                _ => {}
            }
        }
    }
    let mut body = vec![0; len];
    r.read_exact(&mut body)?;
    let (status, out) = if given != token {
        (403, json!({ "error": "token" }))
    } else {
        match answer(&method, &path, &body, c) {
            Ok(v) => (200, v),
            Err(e) => (500, json!({ "error": e })),
        }
    };
    let text = out.to_string();
    let mut s = s;
    write!(s, "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}", text.len())
}

fn answer(method: &str, path: &str, body: &[u8], c: &dyn Control) -> Result<Value, String> {
    let req: Value = if body.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(body).map_err(|e| e.to_string())?
    };
    match (method, path) {
        ("GET", "/state") => Ok(c.state()),
        ("GET", "/windows") => Ok(c.windows()),
        ("POST", "/eval") => {
            let window = req["window"].as_str().unwrap_or("main");
            let code = req["code"].as_str().ok_or("no code")?;
            let ms = req["timeoutMs"].as_u64().unwrap_or(10_000);
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let (tx, rx) = channel();
            waiting().lock().map_err(|_| "poisoned")?.insert(id, tx);
            let sent = c.eval(window, wrap(id, code));
            let got = sent.and_then(|()| {
                rx.recv_timeout(Duration::from_millis(ms))
                    .map_err(|_| format!("no answer from {window} in {ms} ms"))
            });
            if got.is_err() {
                waiting().lock().map_err(|_| "poisoned")?.remove(&id);
            }
            let v: Value = serde_json::from_str(&got?).map_err(|e| e.to_string())?;
            if v["ok"] == true {
                Ok(json!({ "value": v["value"] }))
            } else {
                Err(v["error"].as_str().unwrap_or("error").to_string())
            }
        }
        ("POST", "/call") => c.call(req["op"].as_str().ok_or("no op")?, &req),
        _ => Err(format!("no such path {path}")),
    }
}

/// The running app behind the door.
pub struct Door(pub Arc<Shared>);

impl Door {
    fn ask(&self, op: &str, args: &Value) -> Result<Value, String> {
        let (tx, rx) = channel();
        self.0.send(Msg::Test(op.into(), args.clone(), tx));
        rx.recv_timeout(Duration::from_secs(20))
            .map_err(|e| format!("{op}: {e}"))?
    }
}

impl Control for Door {
    fn state(&self) -> Value {
        self.ask("state", &Value::Null)
            .unwrap_or_else(|e| json!({ "error": e }))
    }
    fn windows(&self) -> Value {
        let each = self.0.app.webview_windows().into_iter().map(|(label, w)| {
            json!({
                "label": label,
                // without the token
                "origin": crate::windows::origin_of_window(&w),
                "path": w.url().ok().map(|u| u.path().to_string()),
                "title": w.title().ok(),
                "visible": w.is_visible().ok(),
                "focused": w.is_focused().ok(),
                "bounds": crate::windows::logical_bounds(&w),
                "scale": w.scale_factor().ok(),
            })
        });
        Value::Array(each.collect())
    }
    fn eval(&self, window: &str, script: String) -> Result<(), String> {
        self.0
            .app
            .get_webview_window(window)
            .ok_or_else(|| format!("no window {window}"))?
            .eval(script)
            .map_err(|e| e.to_string())
    }
    fn call(&self, op: &str, args: &Value) -> Result<Value, String> {
        self.ask(op, args)
    }
}
