// Every command gets an allow-<name> permission; nothing is granted here. The
// capabilities are added at run time, for the chosen server's origin only
// (src/windows.rs).
const COMMANDS: &[&str] = &[
    "seam_state",
    "seam_pop_out",
    "seam_pop_in",
    "seam_click_through",
    "seam_opacity",
    "seam_size",
    "seam_capture",
    "seam_handle_rects",
    "seam_drag",
    "seam_look",
    "seam_ready",
    "app_strings",
    "app_retry",
    "app_parse_link",
    "app_connect",
    "app_connect_other",
    "app_cancel",
    "e2e_result",
];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("tauri-build");
}
