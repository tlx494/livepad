//! The app menu and the tray / menu-bar menu as plain templates, built from
//! the app's state so they test without a window system. tray.rs turns them
//! into the system's menus.

use crate::strings::t;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    PairPhone,
    ConnectOther,
    UseThisComputer,
    TogglePop,
    ToggleClickThrough,
    ToggleHidden,
    CaptureUnder,
    ShowWindow,
    ZoomReset,
    ZoomIn,
    ZoomOut,
    Licences,
    Quit,
}

/// Items the system provides, with its own wording, keys and behaviour.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    Fullscreen,
    Minimize,
    Close,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    Normal,
    /// with its tick
    Check(bool),
    Separator,
    Role(Role),
    Submenu(Vec<Item>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub id: &'static str,
    pub label: String,
    pub kind: Kind,
    pub enabled: bool,
    pub accelerator: Option<String>,
    /// the accelerator is the global shortcut's: shown here, registered there
    pub global: bool,
    pub command: Option<Command>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MenuState {
    pub server_local: bool,
    pub remote: bool,
    pub popped_out: bool,
    pub click_through: bool,
    pub overlay_hidden: bool,
    pub can_pop_out: bool,
    /// the app carries the licences of its parts
    pub licences: bool,
    /// as registered; empty when off or taken by another app
    pub shortcuts: ShownShortcuts,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ShownShortcuts {
    pub pop_out: String,
    pub click_through: String,
    pub hide: String,
    pub capture: String,
}

fn item(id: &'static str, label: String, command: Command) -> Item {
    Item {
        id,
        label,
        kind: Kind::Normal,
        enabled: true,
        accelerator: None,
        global: false,
        command: Some(command),
    }
}
fn plain(kind: Kind, label: String) -> Item {
    Item {
        id: "",
        label,
        kind,
        enabled: true,
        accelerator: None,
        global: false,
        command: None,
    }
}
fn sep() -> Item {
    plain(Kind::Separator, String::new())
}
fn submenu(label: String, items: Vec<Item>) -> Item {
    plain(Kind::Submenu(items), label)
}
fn roles<const N: usize>(r: [Role; N]) -> impl Iterator<Item = Item> {
    r.into_iter().map(|r| plain(Kind::Role(r), String::new()))
}

impl Item {
    fn when(self, enabled: bool) -> Item {
        Item { enabled, ..self }
    }
    fn key(self, a: &str) -> Item {
        Item {
            accelerator: Some(a.into()),
            ..self
        }
    }
    fn global_key(self, a: &str) -> Item {
        Item {
            accelerator: (!a.is_empty()).then(|| a.into()),
            global: true,
            ..self
        }
    }
}

/// The overlay toggles, shared by the app menu, the tray and the Mac menu-bar item.
pub fn overlay_items(s: &MenuState) -> Vec<Item> {
    use Command::*;
    let k = &s.shortcuts;
    vec![
        item(
            "pop",
            if s.popped_out {
                t("popIn")
            } else {
                t("popOut")
            },
            TogglePop,
        )
        .when(s.popped_out || s.can_pop_out)
        .global_key(&k.pop_out),
        Item {
            kind: Kind::Check(s.click_through),
            ..item("clickThrough", t("clickThrough"), ToggleClickThrough)
        }
        .when(s.popped_out)
        .global_key(&k.click_through),
        item(
            "hide",
            if s.overlay_hidden {
                t("showOverlay")
            } else {
                t("hideOverlay")
            },
            ToggleHidden,
        )
        .when(s.popped_out)
        .global_key(&k.hide),
        item("capture", t("captureUnder"), CaptureUnder)
            .when(s.popped_out && !s.overlay_hidden)
            .global_key(&k.capture),
    ]
}

pub fn app_menu(s: &MenuState) -> Vec<Item> {
    use Command::*;
    let mut live = vec![];
    if s.server_local {
        live.push(item("pair", t("pairPhone"), PairPhone));
    }
    live.push(item("connect", t("connectOther"), ConnectOther));
    if s.remote {
        live.push(item("useThis", t("useThisComputer"), UseThisComputer));
    }
    live.push(sep());
    live.extend(overlay_items(s));
    live.push(sep());
    if s.licences {
        live.push(item("licences", t("licences"), Licences));
    }
    live.push(item("quit", t("quit"), Quit).key("CmdOrCtrl+Q"));

    let mut edit: Vec<Item> = roles([Role::Undo, Role::Redo]).collect();
    edit.push(sep());
    edit.extend(roles([Role::Cut, Role::Copy, Role::Paste, Role::SelectAll]));
    let view = vec![
        item("zoomReset", t("zoomReset"), ZoomReset).key("CmdOrCtrl+0"),
        item("zoomIn", t("zoomIn"), ZoomIn).key("CmdOrCtrl+="),
        item("zoomOut", t("zoomOut"), ZoomOut).key("CmdOrCtrl+-"),
        sep(),
        Item {
            label: t("fullscreen"),
            ..plain(Kind::Role(Role::Fullscreen), String::new())
        },
    ];
    vec![
        submenu(t("menuLivePad"), live),
        submenu(t("menuEdit"), edit),
        submenu(t("menuView"), view),
        submenu(
            t("menuWindow"),
            roles([Role::Minimize, Role::Close]).collect(),
        ),
    ]
}

/// Tray (Windows) and menu-bar item (Mac): the window, the overlay toggles, quit.
pub fn tray_menu(s: &MenuState) -> Vec<Item> {
    let mut m = vec![item("show", t("showWindow"), Command::ShowWindow), sep()];
    m.extend(overlay_items(s));
    m.push(sep());
    m.push(item("quit", t("quit"), Command::Quit));
    m
}

/// The command behind a menu id. Ids are the same in both menus.
pub fn command_of(id: &str) -> Option<Command> {
    let all = MenuState {
        server_local: true,
        remote: true,
        licences: true,
        ..Default::default()
    };
    flat(&app_menu(&all))
        .into_iter()
        .chain(flat(&tray_menu(&all)))
        .find(|i| i.id == id)
        .and_then(|i| i.command)
}

fn flat(items: &[Item]) -> Vec<Item> {
    items
        .iter()
        .flat_map(|i| {
            let inner = if let Kind::Submenu(s) = &i.kind {
                flat(s)
            } else {
                vec![]
            };
            std::iter::once(i.clone()).chain(inner)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> MenuState {
        MenuState {
            server_local: true,
            can_pop_out: true,
            shortcuts: ShownShortcuts {
                pop_out: "CmdOrCtrl+Alt+Shift+O".into(),
                click_through: "CmdOrCtrl+Alt+Shift+T".into(),
                ..Default::default()
            },
            ..Default::default()
        }
    }
    fn by_id(m: &[Item], id: &str) -> Option<Item> {
        flat(m).into_iter().find(|i| i.id == id)
    }

    mod app {
        use super::*;
        #[test]
        fn offers_pairing_only_when_the_server_is_on_this_computer() {
            assert!(by_id(&app_menu(&base()), "pair").is_some());
            let remote = app_menu(&MenuState {
                server_local: false,
                remote: true,
                ..base()
            });
            assert!(by_id(&remote, "pair").is_none());
            assert!(by_id(&remote, "useThis").is_some());
        }
        #[test]
        fn has_connect_the_overlay_toggles_and_quit() {
            let m = app_menu(&base());
            for id in ["connect", "pop", "clickThrough", "hide", "capture", "quit"] {
                assert!(by_id(&m, id).is_some(), "{id}");
            }
        }
        #[test]
        fn offers_the_licences_when_the_app_carries_them() {
            assert!(by_id(&app_menu(&base()), "licences").is_none());
            let m = app_menu(&MenuState {
                licences: true,
                ..base()
            });
            assert_eq!(by_id(&m, "licences").unwrap().label, "Open source licences");
            assert_eq!(command_of("licences"), Some(Command::Licences));
        }
        #[test]
        fn shows_a_shortcut_without_registering_it_a_second_time() {
            let m = app_menu(&base());
            let pop = by_id(&m, "pop").unwrap();
            assert_eq!(
                (pop.accelerator.as_deref(), pop.global),
                (Some("CmdOrCtrl+Alt+Shift+O"), true)
            );
            assert_eq!(by_id(&m, "hide").unwrap().accelerator, None);
        }
        #[test]
        fn pop_out_turns_into_pop_in_toggles_enable_when_popped_out() {
            let off = app_menu(&base());
            assert_eq!(by_id(&off, "pop").unwrap().label, "Pop out");
            assert!(!by_id(&off, "clickThrough").unwrap().enabled);
            let on = app_menu(&MenuState {
                popped_out: true,
                click_through: true,
                ..base()
            });
            assert_eq!(by_id(&on, "pop").unwrap().label, "Pop in");
            let ct = by_id(&on, "clickThrough").unwrap();
            assert!(ct.enabled);
            assert_eq!(ct.kind, Kind::Check(true));
        }
    }

    mod tray {
        use super::*;
        #[test]
        fn carries_the_overlay_toggles_and_they_call_the_actions() {
            let m = tray_menu(&MenuState {
                popped_out: true,
                ..base()
            });
            let got: Vec<_> = ["show", "pop", "clickThrough", "hide", "capture", "quit"]
                .iter()
                .map(|id| by_id(&m, id).unwrap().command.unwrap())
                .collect();
            use Command::*;
            assert_eq!(
                got,
                [
                    ShowWindow,
                    TogglePop,
                    ToggleClickThrough,
                    ToggleHidden,
                    CaptureUnder,
                    Quit
                ]
            );
        }
        #[test]
        fn hidden_overlay_show_overlay_no_capture() {
            let m = tray_menu(&MenuState {
                popped_out: true,
                overlay_hidden: true,
                ..base()
            });
            assert_eq!(by_id(&m, "hide").unwrap().label, "Show overlay");
            assert!(!by_id(&m, "capture").unwrap().enabled);
        }
        #[test]
        fn every_menu_id_leads_back_to_its_command() {
            for i in flat(&app_menu(&MenuState {
                remote: true,
                ..base()
            })) {
                if let Some(c) = i.command {
                    assert_eq!(command_of(i.id), Some(c), "{}", i.id);
                }
            }
            assert_eq!(command_of("nope"), None);
        }
    }
}
