// The version of LivePad on the computer: the server, the web client and the desktop app
// (desktop-light/src-tauri/tauri.conf.json reads the same file). Bump it in shared/version.json only.
// The phone app has its own: android/version.properties.
import file from "../version.json" with { type: "json" };

export const VERSION: string = file.version;
