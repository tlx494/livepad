// The app's own pages reach the shell through these commands; the shell
// answers them only for its own files (src-tauri/src/windows.rs).
const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
window.livepadApp = {
  strings: () => invoke("app_strings"),
  retry: () => invoke("app_retry"),
  parseLink: (link) => invoke("app_parse_link", { link: String(link) }),
  connect: (host, token) => invoke("app_connect", { host: String(host), token: String(token) }),
  connectOther: () => invoke("app_connect_other"),
  cancel: () => invoke("app_cancel"),
};
