//! The templates of menu.rs as the system's own menus, and the tray icon
//! (Windows) or menu-bar item (Mac).

use crate::menu::{app_menu, tray_menu, Item, Kind, MenuState, Role};
use crate::strings::t;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Wry};

const TRAY: &str = "livepad";
#[cfg(target_os = "macos")]
const ICON: &[u8] = include_bytes!("../icons/trayTemplate@2x.png");
#[cfg(not(target_os = "macos"))]
const ICON: &[u8] = include_bytes!("../icons/tray.png");

type Boxed = Box<dyn IsMenuItem<Wry>>;

fn items(app: &AppHandle, list: &[Item]) -> tauri::Result<Vec<Boxed>> {
    let mut out: Vec<Boxed> = vec![];
    for i in list {
        // the system would take a key shown here before the global shortcut sees it; both lead to the same command
        let key = i.accelerator.as_deref();
        out.push(match &i.kind {
            Kind::Normal => Box::new(MenuItem::with_id(app, i.id, &i.label, i.enabled, key)?),
            Kind::Check(on) => Box::new(CheckMenuItem::with_id(
                app, i.id, &i.label, i.enabled, *on, key,
            )?),
            Kind::Separator => Box::new(PredefinedMenuItem::separator(app)?),
            Kind::Submenu(inner) => Box::new(submenu(app, &i.label, inner)?),
            Kind::Role(r) => match role(app, *r, &i.label)? {
                Some(b) => b,
                None => continue,
            },
        });
    }
    Ok(out)
}

fn submenu(app: &AppHandle, label: &str, list: &[Item]) -> tauri::Result<Submenu<Wry>> {
    let inner = items(app, list)?;
    Submenu::with_items(
        app,
        label,
        true,
        &inner.iter().map(|b| b.as_ref()).collect::<Vec<_>>(),
    )
}

/// None: this system has no such item and the web view answers its key itself.
fn role(app: &AppHandle, r: Role, label: &str) -> tauri::Result<Option<Boxed>> {
    let p = match r {
        Role::Undo | Role::Redo | Role::Fullscreen if cfg!(windows) => return Ok(None),
        Role::Undo => PredefinedMenuItem::undo(app, None)?,
        Role::Redo => PredefinedMenuItem::redo(app, None)?,
        Role::Cut => PredefinedMenuItem::cut(app, None)?,
        Role::Copy => PredefinedMenuItem::copy(app, None)?,
        Role::Paste => PredefinedMenuItem::paste(app, None)?,
        Role::SelectAll => PredefinedMenuItem::select_all(app, None)?,
        Role::Fullscreen => PredefinedMenuItem::fullscreen(app, Some(label))?,
        Role::Minimize => PredefinedMenuItem::minimize(app, None)?,
        Role::Close => PredefinedMenuItem::close_window(app, None)?,
    };
    Ok(Some(Box::new(p)))
}

fn menu(app: &AppHandle, list: &[Item]) -> tauri::Result<Menu<Wry>> {
    let inner = items(app, list)?;
    Menu::with_items(app, &inner.iter().map(|b| b.as_ref()).collect::<Vec<_>>())
}

/// Builds both menus again from the state. Main thread only on the Mac.
pub fn refresh(app: &AppHandle, s: &MenuState) -> tauri::Result<()> {
    let m = menu(app, &app_menu(s))?;
    #[cfg(target_os = "macos")]
    app.set_menu(m)?;
    // on Windows a menu belongs to a window, and the overlay must not get one
    #[cfg(not(target_os = "macos"))]
    if let Some(w) = tauri::Manager::get_webview_window(app, crate::windows::MAIN) {
        w.set_menu(m)?;
    }
    if let Some(tray) = app.tray_by_id(TRAY) {
        tray.set_menu(Some(menu(app, &tray_menu(s))?))?;
    }
    Ok(())
}

/// `show` runs on a double click (Windows; the Mac shows the menu on a click).
pub fn create(
    app: &AppHandle,
    s: &MenuState,
    show: impl Fn() + Send + Sync + 'static,
) -> tauri::Result<()> {
    let mac = cfg!(target_os = "macos");
    let icon = Image::from_bytes(ICON)?;
    let b = TrayIconBuilder::with_id(TRAY);
    // a template: the Mac colours it to suit the menu bar
    let b = if mac {
        b.icon_templated(icon)
    } else {
        b.icon(icon)
    };
    b.tooltip(t("trayTooltip"))
        .menu(&menu(app, &tray_menu(s))?)
        .show_menu_on_left_click(mac)
        .on_tray_icon_event(move |_, e| {
            if !mac && matches!(e, TrayIconEvent::DoubleClick { .. }) {
                show();
            }
        })
        .build(app)?;
    Ok(())
}
