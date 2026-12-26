//! Global shortcuts (review 3, decision 11). Registered from desktop.json,
//! registered again when it changes; a test instance on the Mac registers none,
//! so a builder can never take keys from somebody at work.

use crate::settings::Shortcuts;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Action {
    PopOut,
    ClickThrough,
    Hide,
    Capture,
}

impl Action {
    pub const ALL: [Action; 4] = [
        Action::PopOut,
        Action::ClickThrough,
        Action::Hide,
        Action::Capture,
    ];
    /// the name in desktop.json and in the page's `shortcuts`
    pub fn key(self) -> &'static str {
        match self {
            Action::PopOut => "popOut",
            Action::ClickThrough => "clickThrough",
            Action::Hide => "hide",
            Action::Capture => "capture",
        }
    }
    pub fn of(self, s: &Shortcuts) -> &str {
        match self {
            Action::PopOut => &s.pop_out,
            Action::ClickThrough => &s.click_through,
            Action::Hide => &s.hide,
            Action::Capture => &s.capture,
        }
    }
}

pub trait ShortcutApi {
    /// false or an error when another app holds it, or it is not a shortcut at all
    fn register(&mut self, accelerator: &str, action: Action) -> Result<bool, String>;
    fn unregister(&mut self, accelerator: &str);
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Registration {
    pub registered: BTreeMap<Action, String>,
    pub failed: BTreeMap<Action, String>,
}

pub fn shortcuts_enabled(env: &dyn Fn(&str) -> Option<String>, mac: bool) -> bool {
    let on = |k| env(k).as_deref() == Some("1");
    !on("LIVEPAD_NO_SHORTCUTS") && !(on("LIVEPAD_TEST") && mac)
}

/// Registers what it can; one taken by another app is reported, not fatal.
#[derive(Default)]
pub struct ShortcutSet {
    held: Vec<String>,
}

impl ShortcutSet {
    pub fn apply(
        &mut self,
        api: &mut dyn ShortcutApi,
        map: &Shortcuts,
        enabled: bool,
    ) -> Registration {
        self.clear(api);
        let mut out = Registration::default();
        if !enabled {
            return out;
        }
        for a in Action::ALL {
            let acc = a.of(map);
            if acc.is_empty() {
                continue;
            }
            if api.register(acc, a).unwrap_or(false) {
                self.held.push(acc.into());
                out.registered.insert(a, acc.into());
            } else {
                out.failed.insert(a, acc.into());
            }
        }
        out
    }

    pub fn clear(&mut self, api: &mut dyn ShortcutApi) {
        for acc in self.held.drain(..) {
            api.unregister(&acc);
        }
    }
}

/// "CmdOrCtrl+Alt+Shift+T" as the system writes it: "⌥⇧⌘T" on the Mac, "Ctrl+Alt+Shift+T" elsewhere.
pub fn accelerator_label(acc: &str, mac: bool) -> String {
    const ORDER: [&str; 4] = ["Ctrl", "Alt", "Shift", "Super"];
    let mut mods = [false; 4];
    let mut keys = Vec::new();
    for p in acc.split('+').map(str::trim).filter(|p| !p.is_empty()) {
        let name = match p {
            "CmdOrCtrl" | "CommandOrControl" => Some(if mac { "Super" } else { "Ctrl" }),
            "Ctrl" | "Control" => Some("Ctrl"),
            "Alt" | "Option" => Some("Alt"),
            "Shift" => Some("Shift"),
            "Cmd" | "Command" | "Super" | "Meta" => Some("Super"),
            _ => None,
        };
        match name.and_then(|n| ORDER.iter().position(|o| *o == n)) {
            Some(i) => mods[i] = true,
            None if p.chars().count() == 1 => keys.push(p.to_uppercase()),
            None => keys.push(p.to_string()),
        }
    }
    let names = if mac {
        ["⌃", "⌥", "⇧", "⌘"]
    } else {
        ["Ctrl", "Alt", "Shift", "Win"]
    };
    let held = names
        .iter()
        .zip(mods)
        .filter(|(_, on)| *on)
        .map(|(n, _)| n.to_string());
    held.chain(keys)
        .collect::<Vec<_>>()
        .join(if mac { "" } else { "+" })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, BTreeSet};

    #[derive(Default)]
    struct FakeShortcuts {
        held: BTreeMap<String, Action>,
        taken: BTreeSet<String>,
    }
    impl ShortcutApi for FakeShortcuts {
        fn register(&mut self, acc: &str, action: Action) -> Result<bool, String> {
            if self.taken.contains(acc) || self.held.contains_key(acc) {
                return Ok(false);
            }
            self.held.insert(acc.into(), action);
            Ok(true)
        }
        fn unregister(&mut self, acc: &str) {
            self.held.remove(acc);
        }
    }

    mod registration {
        use super::*;
        #[test]
        fn registers_all_four_and_calls_the_action_on_press() {
            let mut f = FakeShortcuts::default();
            let r = ShortcutSet::default().apply(&mut f, &Shortcuts::default(), true);
            assert_eq!(
                r.registered.keys().copied().collect::<Vec<_>>(),
                Action::ALL
            );
            assert_eq!(f.held["CmdOrCtrl+Alt+Shift+T"], Action::ClickThrough);
            assert_eq!(f.held["CmdOrCtrl+Alt+Shift+C"], Action::Capture);
        }
        #[test]
        fn registers_none_when_disabled() {
            let mut f = FakeShortcuts::default();
            assert_eq!(
                ShortcutSet::default().apply(&mut f, &Shortcuts::default(), false),
                Registration::default()
            );
            assert!(f.held.is_empty());
        }
        #[test]
        fn reports_one_taken_by_another_app_and_keeps_the_rest() {
            let mut f = FakeShortcuts::default();
            f.taken.insert("CmdOrCtrl+Alt+Shift+H".into());
            let r = ShortcutSet::default().apply(&mut f, &Shortcuts::default(), true);
            assert_eq!(
                r.failed,
                BTreeMap::from([(Action::Hide, "CmdOrCtrl+Alt+Shift+H".to_string())])
            );
            assert_eq!(f.held.len(), 3);
        }
        #[test]
        fn registers_again_when_desktop_json_changes_old_ones_go_an_empty_one_is_off() {
            let mut f = FakeShortcuts::default();
            let mut set = ShortcutSet::default();
            set.apply(&mut f, &Shortcuts::default(), true);
            let r = set.apply(
                &mut f,
                &Shortcuts {
                    click_through: "Alt+F9".into(),
                    hide: "".into(),
                    ..Shortcuts::default()
                },
                true,
            );
            assert_eq!(
                f.held.keys().collect::<Vec<_>>(),
                ["Alt+F9", "CmdOrCtrl+Alt+Shift+C", "CmdOrCtrl+Alt+Shift+O"]
            );
            assert!(!r.registered.contains_key(&Action::Hide));
            set.clear(&mut f);
            assert!(f.held.is_empty());
        }
        #[test]
        fn survives_a_register_call_that_fails_on_a_bad_accelerator() {
            struct Bad;
            impl ShortcutApi for Bad {
                fn register(&mut self, _: &str, _: Action) -> Result<bool, String> {
                    Err("bad".into())
                }
                fn unregister(&mut self, _: &str) {}
            }
            let r = ShortcutSet::default().apply(
                &mut Bad,
                &Shortcuts {
                    pop_out: "Nope++".into(),
                    ..Shortcuts::default()
                },
                true,
            );
            assert_eq!(r.failed[&Action::PopOut], "Nope++");
        }
        #[test]
        fn a_test_instance_registers_none_on_the_mac_but_does_on_windows() {
            let env = |pairs: &'static [(&'static str, &'static str)]| {
                move |k: &str| {
                    pairs
                        .iter()
                        .find(|(a, _)| *a == k)
                        .map(|(_, v)| v.to_string())
                }
            };
            assert!(!shortcuts_enabled(&env(&[("LIVEPAD_TEST", "1")]), true));
            assert!(shortcuts_enabled(&env(&[("LIVEPAD_TEST", "1")]), false));
            assert!(shortcuts_enabled(&env(&[]), true));
            assert!(!shortcuts_enabled(
                &env(&[("LIVEPAD_NO_SHORTCUTS", "1")]),
                false
            ));
        }
        #[test]
        fn the_plug_in_reads_the_same_strings() {
            use std::str::FromStr;
            for a in Action::ALL {
                let acc = a.of(&Shortcuts::default()).to_string();
                assert!(
                    tauri_plugin_global_shortcut::Shortcut::from_str(&acc).is_ok(),
                    "{acc}"
                );
            }
            assert!(tauri_plugin_global_shortcut::Shortcut::from_str("Nope++").is_err());
        }
    }

    mod label {
        use super::*;
        #[test]
        fn writes_the_mac_symbols_in_the_systems_order() {
            assert_eq!(accelerator_label("CmdOrCtrl+Alt+Shift+T", true), "⌥⇧⌘T");
            assert_eq!(accelerator_label("Ctrl+Shift+o", true), "⌃⇧O");
        }
        #[test]
        fn writes_windows_names() {
            assert_eq!(
                accelerator_label("CmdOrCtrl+Alt+Shift+T", false),
                "Ctrl+Alt+Shift+T"
            );
            assert_eq!(accelerator_label("Super+F9", false), "Win+F9");
            assert_eq!(accelerator_label("", false), "");
        }
    }
}
