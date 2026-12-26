//! What the app hands to other programs: a link to the person's browser, the
//! licences to their text editor. Never waits for them, never through a shell.

use std::path::Path;
use std::process::{Command, Stdio};

fn start(mut c: Command) {
    if let Ok(mut child) = c
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        // both programs end at once; somebody has to hear it
        std::thread::spawn(move || child.wait());
    }
}

/// `url` has passed gate::for_the_browser. It is one argument of the system's
/// open call; no shell ever reads it.
#[cfg(target_os = "macos")]
pub fn browse(url: &str) {
    let mut c = Command::new("/usr/bin/open");
    c.arg(url);
    start(c);
}

#[cfg(windows)]
pub fn browse(url: &str) {
    use ::windows::core::{w, HSTRING, PCWSTR};
    use ::windows::Win32::UI::Shell::ShellExecuteW;
    use ::windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let url = HSTRING::from(url);
    // SAFETY: both strings live until the call returns
    unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &url,
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}

pub fn read(text: &Path) {
    #[cfg(target_os = "macos")]
    let c = {
        let mut c = Command::new("/usr/bin/open");
        c.arg("-t").arg(text);
        c
    };
    #[cfg(not(target_os = "macos"))]
    let c = {
        let mut c = Command::new("notepad.exe");
        c.arg(text);
        c
    };
    start(c);
}
