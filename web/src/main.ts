import "./styles.css";
import { applyTheme } from "./theme.js";
import { App } from "./ui/app.js";
import { getHost } from "./host/host.js";
import { parseOverlayParams } from "./logic/overlay.js";
import { startOverlayPage } from "./ui/overlay.js";

applyTheme(document.documentElement);
const ov = parseOverlayParams(location.search);
if (ov.overlay) startOverlayPage(document.getElementById("app")!, getHost(), ov.sessionId);
else new App(document.getElementById("app")!).start();
