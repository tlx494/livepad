//! What pages may ask. The seam's commands answer only the main window and the
//! overlay while they show the chosen server; the app_ ones answer only the
//! app's own pages. Tauri's capabilities say the same once more.

use crate::geometry::{Rect, Size};
use crate::overlay::{Look, PopOut};
use crate::shell::{caller, parse_link, words, Msg, SeamOp, Shared};
use crate::windows::is_own_page;
use serde_json::{json, Value};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::Response;
use tauri::{State, WebviewWindow};

type Sh<'a> = State<'a, Arc<Shared>>;

const ANSWER: Duration = Duration::from_secs(10);
/// The page waits for a capture before it sends; it gives up after 6 s itself.
const PICTURE: Duration = Duration::from_secs(3);

/// Sends a message that carries its own reply channel; `None` when no answer came.
async fn ask<T: Send + 'static>(
    sh: &Shared,
    within: Duration,
    m: impl FnOnce(Sender<T>) -> Msg,
) -> Option<T> {
    let (tx, rx) = channel();
    sh.send(m(tx));
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(within).ok())
        .await
        .ok()
        .flatten()
}

async fn seam(w: WebviewWindow, sh: Sh<'_>, op: SeamOp) -> Result<Value, ()> {
    let who = caller(&w);
    Ok(ask(&sh, ANSWER, |tx| Msg::Seam(who, op, tx))
        .await
        .unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn seam_state(w: WebviewWindow, sh: Sh<'_>) -> Result<Value, ()> {
    seam(w, sh, SeamOp::State).await
}
#[tauri::command]
pub async fn seam_pop_out(w: WebviewWindow, sh: Sh<'_>, o: PopOut) -> Result<Value, ()> {
    seam(w, sh, SeamOp::PopOut(o)).await
}
#[tauri::command]
pub async fn seam_pop_in(w: WebviewWindow, sh: Sh<'_>) -> Result<Value, ()> {
    seam(w, sh, SeamOp::PopIn).await
}
#[tauri::command]
pub async fn seam_click_through(w: WebviewWindow, sh: Sh<'_>, on: bool) -> Result<Value, ()> {
    seam(w, sh, SeamOp::ClickThrough(on)).await
}
#[tauri::command]
pub async fn seam_opacity(w: WebviewWindow, sh: Sh<'_>, v: f64) -> Result<Value, ()> {
    seam(w, sh, SeamOp::Opacity(v)).await
}
#[tauri::command]
pub async fn seam_size(w: WebviewWindow, sh: Sh<'_>, o: Size) -> Result<Value, ()> {
    seam(w, sh, SeamOp::Resize(o)).await
}
#[tauri::command]
pub async fn seam_handle_rects(
    w: WebviewWindow,
    sh: Sh<'_>,
    rects: Vec<Rect>,
) -> Result<Value, ()> {
    seam(w, sh, SeamOp::Handles(rects)).await
}
#[tauri::command]
pub async fn seam_drag(w: WebviewWindow, sh: Sh<'_>) -> Result<Value, ()> {
    seam(w, sh, SeamOp::Drag).await
}

#[tauri::command]
pub async fn seam_look(w: WebviewWindow, sh: Sh<'_>, o: Look) -> Result<Value, ()> {
    seam(w, sh, SeamOp::Look(o)).await
}
#[tauri::command]
pub async fn seam_ready(w: WebviewWindow, sh: Sh<'_>) -> Result<Value, ()> {
    seam(w, sh, SeamOp::Ready).await
}

/// The PNG's bytes, or none of them: refused, no access, or not in time.
#[tauri::command]
pub async fn seam_capture(w: WebviewWindow, sh: Sh<'_>, rect: Rect) -> Result<Response, ()> {
    let who = caller(&w);
    Ok(Response::new(
        ask(&sh, PICTURE, |tx| Msg::Capture(who, rect, tx))
            .await
            .unwrap_or_default(),
    ))
}

/// The app's own pages only, whatever the capability says.
fn own(w: &WebviewWindow) -> Result<(), String> {
    w.url()
        .ok()
        .filter(|u| is_own_page(u.as_str()))
        .map(|_| ())
        .ok_or_else(|| "not for this page".into())
}

#[tauri::command]
pub async fn app_strings(w: WebviewWindow) -> Result<Value, String> {
    own(&w).map(|()| words())
}
#[tauri::command]
pub async fn app_retry(w: WebviewWindow, sh: Sh<'_>) -> Result<(), String> {
    own(&w).map(|()| sh.send(Msg::Retry))
}
#[tauri::command]
pub async fn app_parse_link(w: WebviewWindow, link: String) -> Result<Value, String> {
    own(&w).map(|()| parse_link(&link))
}
#[tauri::command]
pub async fn app_connect(
    w: WebviewWindow,
    sh: Sh<'_>,
    host: String,
    token: String,
) -> Result<Value, String> {
    own(&w)?;
    Ok(ask(&sh, ANSWER, |tx| Msg::ConnectTo(host, token, tx))
        .await
        .unwrap_or_else(|| json!({ "ok": false })))
}
#[tauri::command]
pub async fn app_connect_other(w: WebviewWindow, sh: Sh<'_>) -> Result<(), String> {
    own(&w).map(|()| sh.send(Msg::Command(crate::menu::Command::ConnectOther)))
}
#[tauri::command]
pub async fn app_cancel(w: WebviewWindow, sh: Sh<'_>) -> Result<(), String> {
    own(&w).map(|()| sh.send(Msg::CloseConnect))
}

/// A page's answer to the acceptance runs' /eval; nothing in an ordinary build.
#[tauri::command]
pub async fn e2e_result(id: u64, text: String) {
    #[cfg(feature = "e2e")]
    crate::testctl::result(id, text);
    #[cfg(not(feature = "e2e"))]
    let _ = (id, text);
}
