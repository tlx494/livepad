//! The app's words, from strings.ts through scripts/gen-strings.mjs. No
//! English anywhere else in the shell.

use std::collections::BTreeMap;
use std::sync::OnceLock;

pub fn table() -> &'static BTreeMap<String, String> {
    static T: OnceLock<BTreeMap<String, String>> = OnceLock::new();
    T.get_or_init(|| serde_json::from_str(include_str!("../gen/strings.json")).unwrap_or_default())
}

pub fn t(key: &str) -> String {
    table().get(key).cloned().unwrap_or_else(|| key.into())
}

/// A line with values in it: "{0}" is the first.
pub fn fill(key: &str, values: &[&str]) -> String {
    values
        .iter()
        .enumerate()
        .fold(t(key), |s, (i, v)| s.replace(&format!("{{{i}}}"), v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_key_the_shell_asks_for_is_in_the_table() {
        let sources = [
            include_str!("menu.rs"),
            include_str!("shell.rs"),
            include_str!("windows.rs"),
            include_str!("tray.rs"),
        ];
        let mut seen = 0;
        for src in sources {
            for call in ["t(\"", "fill(\""] {
                for (at, _) in src.match_indices(call) {
                    let before = src[..at].chars().last().unwrap_or(' ');
                    if before.is_alphanumeric() || before == '_' {
                        continue;
                    }
                    let key = src[at + call.len()..].split('"').next().unwrap_or("");
                    assert!(table().contains_key(key), "no string {key:?}");
                    seen += 1;
                }
            }
        }
        assert!(seen > 20, "only {seen} found");
    }

    #[test]
    fn fills_in_values() {
        assert!(fill("portForeign", &["7777"]).starts_with("Port 7777 is in use"));
        assert!(!fill("noServer", &["7777"]).contains('{'));
    }
}
