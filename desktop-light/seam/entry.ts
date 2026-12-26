// The injected script. The shell puts the window's Init in place of the string
// below before it hands the script to the web view (src-tauri/src/windows.rs).
import { install, type Init } from "./seam.js";

install(window, "__LIVEPAD_INIT__" as unknown as Init);
