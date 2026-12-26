// Colours and sizes for server-rendered images (snapshots, boxes, stubs).
import { HIGHLIGHTER_ALPHA } from "../../../shared/src/look.js";

export const theme = {
  paper: "#FFFFFF",
  highlighterAlpha: HIGHLIGHTER_ALPHA,
  /** width multiplier at pressure 0 (1.0 at full pressure) */
  minPressureWidth: 0.35,
  box: "#E0218A",
  boxText: "#FFFFFF",
  boxPad: 6,
  boxFont: "bold 14px Helvetica",
  lasso: "#1F6FEB",
  fontFamily: "Helvetica",
  stubTints: ["#FFD6A5", "#A5D8FF", "#C3F0CA", "#E5C7FF"],
  stubLabelBg: "#111111",
  stubLabelText: "#FFFFFF",
};
