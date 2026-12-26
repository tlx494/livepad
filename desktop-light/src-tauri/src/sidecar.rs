//! The server this app starts: the pack's own Node running launch.mjs, with
//! its standard input held open. When the shell ends, however it ends, that
//! input closes and the server stops by itself.

use crate::server::Pack;
use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const POLL: Duration = Duration::from_millis(50);

#[derive(Clone)]
pub struct Sidecar(Arc<Mutex<Inner>>);

struct Inner {
    child: Child,
    code: Option<Option<i32>>,
}

impl Sidecar {
    pub fn start(
        pack: &Pack,
        env: &BTreeMap<String, String>,
        log: &Path,
    ) -> std::io::Result<Sidecar> {
        let mut c = Command::new(&pack.node);
        c.arg(&pack.launch)
            .current_dir(&pack.dir)
            .env_clear()
            .envs(env);
        Self::spawn(c, log)
    }

    fn spawn(mut c: Command, log: &Path) -> std::io::Result<Sidecar> {
        let out = OpenOptions::new().create(true).append(true).open(log)?;
        c.stdin(Stdio::piped()).stdout(out.try_clone()?).stderr(out);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            c.creation_flags(CREATE_NO_WINDOW);
        }
        Ok(Sidecar(Arc::new(Mutex::new(Inner {
            child: c.spawn()?,
            code: None,
        }))))
    }

    fn with<T>(&self, f: impl FnOnce(&mut Inner) -> T) -> T {
        f(&mut self.0.lock().unwrap_or_else(|p| p.into_inner()))
    }

    pub fn pid(&self) -> u32 {
        self.with(|i| i.child.id())
    }

    /// The exit code once it has ended (the inner None: ended by a signal).
    pub fn exited(&self) -> Option<Option<i32>> {
        self.with(|i| {
            if i.code.is_none() {
                i.code = i.child.try_wait().ok().flatten().map(|s| s.code());
            }
            i.code
        })
    }

    /// Asks it to stop by closing its input; kills it after `grace`.
    pub fn stop(&self, grace: Duration) {
        self.with(|i| drop(i.child.stdin.take()));
        let t0 = Instant::now();
        while self.exited().is_none() {
            if t0.elapsed() >= grace {
                self.with(|i| {
                    let _ = i.child.kill();
                    let _ = i.child.wait();
                });
                return;
            }
            std::thread::sleep(POLL);
        }
    }

    /// Calls `f` once when it has ended.
    pub fn on_exit(&self, f: impl FnOnce(Option<i32>) + Send + 'static) {
        let s = self.clone();
        std::thread::spawn(move || loop {
            if let Some(code) = s.exited() {
                return f(code);
            }
            std::thread::sleep(Duration::from_millis(250));
        });
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn run(script: &str) -> (Sidecar, std::path::PathBuf) {
        let log = std::env::temp_dir().join(format!(
            "livepad-sidecar-{}-{}.log",
            std::process::id(),
            script.len()
        ));
        let mut c = Command::new("/bin/sh");
        c.args(["-c", script]);
        (Sidecar::spawn(c, &log).unwrap(), log)
    }

    #[test]
    fn closing_its_input_ends_it_and_its_output_is_in_the_log() {
        let (s, log) = run("echo hello; cat >/dev/null; echo bye; exit 3");
        assert_eq!(s.exited(), None);
        s.stop(Duration::from_secs(4));
        assert_eq!(s.exited(), Some(Some(3)));
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "hello\nbye\n");
        std::fs::remove_file(log).unwrap();
    }

    #[test]
    fn one_that_will_not_stop_is_killed_after_the_grace() {
        let (s, log) = run("exec sleep 30");
        let t0 = Instant::now();
        s.stop(Duration::from_millis(200));
        assert!(t0.elapsed() < Duration::from_secs(3));
        assert_eq!(s.exited(), Some(None));
        std::fs::remove_file(log).unwrap();
    }

    #[test]
    fn says_so_once_when_it_ends_by_itself() {
        let (s, log) = run("exit 7");
        let (tx, rx) = std::sync::mpsc::channel();
        s.on_exit(move |c| tx.send(c).unwrap());
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), Some(7));
        std::fs::remove_file(log).unwrap();
    }
}
