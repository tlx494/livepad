//! LivePad's desktop app: the web client in a window of the system's own web
//! view, and the floating overlay (docs/desktop-light.md). This file only
//! wires the parts together.

mod capture;
mod commands;
mod flight;
mod gate;
mod geometry;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(all(target_os = "macos", feature = "e2e"))]
mod mac_drop;
#[cfg(target_os = "macos")]
mod mac_flight;
mod menu;
mod outside;
mod overlay;
mod server;
mod settings;
mod shell;
mod shortcuts;
mod sidecar;
mod strings;
#[cfg(feature = "e2e")]
mod testctl;
mod tray;
#[cfg(windows)]
mod win;
mod windows;

use shell::{env_from, menu_command, Folders, Msg, Shared};
use std::sync::atomic::Ordering;
use std::sync::mpsc::channel;
use std::sync::Arc;
use tauri::{App, AppHandle, Manager, RunEvent};

const MAC: bool = cfg!(target_os = "macos");

fn var(k: &str) -> Option<String> {
    std::env::var(k).ok()
}

fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let p = app.path();
    let folders = Folders {
        home: p.home_dir()?,
        app_data: p.app_data_dir()?,
        resources: p.resource_dir()?,
        electron: p.data_dir()?.join("LivePad"),
    };
    let saved = p.download_dir()?;
    let env = env_from(&var, &folders);
    let downloads = if env.test {
        env.user_data.join("downloads")
    } else {
        saved
    };
    std::fs::create_dir_all(&env.user_data)?;
    let trial = (!env.test)
        .then(|| p.data_dir().map(|d| d.join(shell::TRIAL)))
        .transpose()?;
    let carried = trial.map(|old| shell::carry_trial(&old, &env.user_data));
    let (tx, rx) = channel();
    let sh = Arc::new(Shared::new(app.handle().clone(), env, downloads, tx));
    app.manage(sh.clone());
    match carried {
        Some(Ok(what)) if !what.is_empty() => sh.log(&format!(
            "taken over from the trial app: {}",
            what.join(", ")
        )),
        Some(Err(e)) => sh.log(&format!("not taken over from the trial app: {e}")),
        _ => {}
    }
    #[cfg(feature = "e2e")]
    {
        let own = tauri::ipc::CapabilityBuilder::new("e2e-own")
            .windows([windows::MAIN, windows::CONNECT])
            .permission("allow-e2e-result");
        app.add_capability(own)?;
        match testctl::start(Arc::new(testctl::Door(sh.clone()))) {
            Ok(port) => sh.log(&format!("test control on {port}")),
            Err(e) => sh.log(&format!("no test control: {e}")),
        }
    }
    shell::start(sh, rx);
    Ok(())
}

fn send(app: &AppHandle, m: Msg) {
    if let Some(sh) = app.try_state::<Arc<Shared>>() {
        sh.send(m);
    }
}

fn on_event(app: &AppHandle, e: RunEvent) {
    match e {
        // no code: the last window closed. The Mac app stays, as does one whose window is only being made again.
        RunEvent::ExitRequested {
            api, code: None, ..
        } => {
            if MAC
                || app
                    .try_state::<Arc<Shared>>()
                    .is_some_and(|s| s.keep_alive.load(Ordering::SeqCst))
            {
                api.prevent_exit();
            }
        }
        // also the way out when the system shuts down
        RunEvent::Exit => {
            if let Some(sh) = app.try_state::<Arc<Shared>>() {
                sh.stop_server();
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => send(app, Msg::ShowMain),
        _ => {}
    }
}

pub fn run() {
    let mut b = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    if var("LIVEPAD_TEST").as_deref() == Some("1") {
        // Before the event loop starts: Tauri makes the app active at launch
        // unless told not to, and by `setup` that has already happened.
        mac::never_activate();
        b = b.activate_ignoring_other_apps(false);
    }
    // a test instance may run beside the real app
    if var("LIVEPAD_TEST").as_deref() != Some("1") {
        b = b.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            send(app, Msg::ShowMain)
        }));
    }
    #[cfg(target_os = "macos")]
    {
        // the app's own menu comes with the first state, not Tauri's English one
        b = b
            .plugin(tauri_nspanel::init())
            .enable_macos_default_menu(false);
    }
    let app = b
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::seam_state,
            commands::seam_pop_out,
            commands::seam_pop_in,
            commands::seam_click_through,
            commands::seam_opacity,
            commands::seam_size,
            commands::seam_capture,
            commands::seam_handle_rects,
            commands::seam_drag,
            commands::seam_look,
            commands::seam_ready,
            commands::app_strings,
            commands::app_retry,
            commands::app_parse_link,
            commands::app_connect,
            commands::app_connect_other,
            commands::app_cancel,
            commands::e2e_result,
        ])
        .on_menu_event(|app, e| {
            if let Some(m) = menu_command(e.id().as_ref()) {
                send(app, m);
            }
        })
        .setup(setup)
        .build(tauri::generate_context!())
        .expect("the app could not start");
    #[cfg(target_os = "macos")]
    let app = {
        let mut app = app;
        if var("LIVEPAD_TEST").as_deref() == Some("1") {
            // tao puts its own idea of the policy back when the loop starts
            app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
        }
        app
    };
    app.run(on_event);
}
