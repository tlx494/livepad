// WKWebView probe (architecture-review-4, section 5). Throwaway, kept as a tool:
// it shows what AppKit + WKWebView, the engine a Tauri shell wraps on the Mac,
// does on this macOS with LivePad's real web client, without any Tauri code.
//
// Build:  swiftc -O -o <out>/wkprobe desktop-light/probe/wkwebview-probe.swift
// Run:    <out>/wkprobe http://127.0.0.1:<port> <token> hidden            nothing on screen
//         <out>/wkprobe http://127.0.0.1:<port> <token> show [flag|reload]  two windows, see below
// The server must be your own stub server (docs/tasks/common.md), never port 7777.
//
// "hidden": the main view in a web view that is never shown; prints the session
// it joined and which web features the engine has.
// "show": a green backdrop window and, over it, a see-through non-activating panel
// (level 1000, every desktop, full-screen auxiliary) holding the overlay view,
// both 480 by 360 in the bottom-right corner, never focused, closed after at
// most 13 s (take the `screen` lock first). It injects a stub of the host seam
// at document start, counts animation frames per second, draws a stroke with
// synthetic pointer events, reads the window list, captures its own rectangle
// three ways (ScreenCaptureKit with and without the panel excluded, with
// sharingType none, and the legacy CGWindowListCreateImage "below window" call)
// and prints single pixel colours only, then the memory footprint of the shell
// and the WebKit processes.
// "flag": WebKit's internal PreferPageRenderingUpdatesNear60FPSEnabled is switched
// off on the configuration before the overlay web view exists (120 frames a
// second on a 120 Hz display; switching it after creation does nothing, also
// after a reload: "reload" shows that).
// The capture steps run only when CGPreflightScreenCaptureAccess() is true, so
// no permission prompt can appear.
import AppKit
import WebKit
import ScreenCaptureKit
import CoreGraphics
import Darwin

let args = CommandLine.arguments
let origin = args.count > 1 ? args[1] : "http://127.0.0.1:7821"
let token = args.count > 2 ? args[2] : ""
let phaseB = args.count > 3 ? args[3] == "show" : false

var out: [String: Any] = [:]
func emit() {
  if let d = try? JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys]), let s = String(data: d, encoding: .utf8) {
    print(s)
  }
}
func finish(_ code: Int32 = 0) -> Never {
  emit()
  exit(code)
}

func footprintMB(_ pid: pid_t) -> Double {
  var info = rusage_info_v4()
  let r = withUnsafeMutablePointer(to: &info) { p in
    p.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
  }
  return r == 0 ? Double(info.ri_phys_footprint) / 1_048_576 : -1
}

func pidOf(_ obj: NSObject, _ sel: String) -> pid_t {
  let s = NSSelectorFromString(sel)
  guard obj.responds(to: s) else { return -1 }
  typealias Fn = @convention(c) (AnyObject, Selector) -> pid_t
  let imp = obj.method(for: s)
  return unsafeBitCast(imp, to: Fn.self)(obj, s)
}

@MainActor func js(_ w: WKWebView, _ code: String) async -> Any? {
  do {
    return try await w.callAsyncJavaScript(code, arguments: [:], in: nil, contentWorld: .page)
  } catch {
    return "ERR \(error.localizedDescription)"
  }
}

func sleepMs(_ ms: UInt64) async { try? await Task.sleep(nanoseconds: ms * 1_000_000) }

// the seam, stubbed, injected before the page's own scripts (what a Tauri initialization script would do)
let seam = """
window.livepadHost = { v: 1, kind: "desktop",
  caps: { popOut: true, alwaysOnTop: true, transparent: true, clickThrough: true, windowOpacity: true, captureUnder: true, resize: true },
  popOut: async () => false, popIn: async () => {}, state: () => ({ poppedOut: true, clickThrough: false, windowOpacity: 1 }),
  onState: () => () => {}, setClickThrough: async () => {}, setWindowOpacity: async () => {}, setSize: async () => {},
  captureUnder: async () => null };
"""

func sample(_ img: CGImage, _ fx: Double, _ fy: Double) -> [Int] {
  let w = img.width, h = img.height
  var px = [UInt8](repeating: 0, count: 4)
  let ctx = CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  let x = Int(Double(w) * fx), y = Int(Double(h) * fy)
  // draw so that image pixel (x, y from top-left) lands on the 1x1 context
  ctx.draw(img, in: CGRect(x: -x, y: -(h - 1 - y), width: w, height: h))
  return [Int(px[0]), Int(px[1]), Int(px[2])]
}

@MainActor func run() async {
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let frontBefore = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
  out["macos"] = ProcessInfo.processInfo.operatingSystemVersionString

  // ---- phase A: the main view, never on screen
  let cfgA = WKWebViewConfiguration()
  let mainView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1200, height: 800), configuration: cfgA)
  let hiddenWin = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800), styleMask: [.borderless], backing: .buffered, defer: true)
  hiddenWin.contentView = mainView
  mainView.load(URLRequest(url: URL(string: "\(origin)/#token=\(token)")!))
  var sid: String? = nil
  for _ in 0..<60 {
    await sleepMs(200)
    if let r = await js(mainView, "const s = window.livepad && window.livepad.conn && window.livepad.conn.state; return s ? { id: s.id, page: s.currentPageId } : null;") as? [String: Any] {
      sid = r["id"] as? String
      if sid != nil { break }
    }
  }
  out["A_session"] = sid ?? "none"
  out["A_features"] = await js(mainView, """
    return { ua: navigator.userAgent, secure: window.isSecureContext, dpr: window.devicePixelRatio,
      coalesced: typeof PointerEvent.prototype.getCoalescedEvents, predicted: typeof PointerEvent.prototype.getPredictedEvents,
      gum: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia), worklet: typeof AudioWorkletNode,
      docPip: typeof window.documentPictureInPicture, clipboardWrite: !!(navigator.clipboard && navigator.clipboard.write),
      title: document.title, bodyChildren: document.body ? document.body.children.length : -1,
      errors: (window.__probeErrors || []).slice(0, 5) };
    """) ?? "nil"
  guard phaseB, let session = sid else {
    out["A_mem_self_MB"] = footprintMB(getpid())
    out["A_mem_web_MB"] = footprintMB(pidOf(mainView, "_webProcessIdentifier"))
    finish()
  }

  // ---- phase B: backdrop + see-through panel, bottom-right, 480x360, no focus
  let hard = DispatchSource.makeTimerSource(queue: .global())
  hard.schedule(deadline: .now() + 13.0)
  hard.setEventHandler { out["hardStop"] = true; emit(); exit(3) }
  hard.resume()

  let vf = NSScreen.main!.visibleFrame
  let rect = NSRect(x: vf.maxX - 480, y: vf.minY, width: 480, height: 360)
  let backdrop = NSWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
  backdrop.backgroundColor = NSColor(srgbRed: 0, green: 1, blue: 0, alpha: 1)
  backdrop.level = .floating
  backdrop.hasShadow = false
  backdrop.ignoresMouseEvents = true
  backdrop.orderFrontRegardless()

  let panel = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  panel.isOpaque = false
  panel.backgroundColor = .clear
  panel.hasShadow = false
  panel.level = .screenSaver
  panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
  panel.hidesOnDeactivate = false
  panel.becomesKeyOnlyIfNeeded = true
  let cfgB = WKWebViewConfiguration()
  cfgB.userContentController.addUserScript(WKUserScript(source: seam, injectionTime: .atDocumentStart, forMainFrameOnly: true))
  var preFlipped = false
  if CommandLine.arguments.count > 4, CommandLine.arguments[4] == "flag" {
    let fs = NSSelectorFromString("_features")
    if WKPreferences.responds(to: fs), let feats = WKPreferences.perform(fs)?.takeUnretainedValue() as? [NSObject] {
      for f in feats where (f.value(forKey: "key") as? String) == "PreferPageRenderingUpdatesNear60FPSEnabled" {
        let setSel = NSSelectorFromString("_setEnabled:forFeature:")
        if cfgB.preferences.responds(to: setSel) {
          typealias Fn = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
          unsafeBitCast(cfgB.preferences.method(for: setSel), to: Fn.self)(cfgB.preferences, setSel, false, f)
          preFlipped = true
        }
      }
    }
  }
  out["B_flagPreFlipped"] = preFlipped
  let ov = WKWebView(frame: NSRect(origin: .zero, size: rect.size), configuration: cfgB)
  ov.setValue(false, forKey: "drawsBackground")
  panel.contentView = ov
  panel.orderFrontRegardless()
  let t0 = Date()
  ov.load(URLRequest(url: URL(string: "\(origin)/?view=overlay&session=\(session)#token=\(token)")!))
  var ready = false
  for _ in 0..<25 {
    await sleepMs(150)
    if let ok = await js(ov, "const c = document.getElementById('canvas'); return !!(c && c.getBoundingClientRect().width > 50);") as? Bool, ok { ready = true; break }
  }
  out["B_overlayReady"] = ready
  await sleepMs(900)
  out["B_loadMs"] = Int(Date().timeIntervalSince(t0) * 1000)
  out["B_host"] = await js(ov, "const el = document.querySelector('.lp-ov'); return { kind: el ? el.getAttribute('data-host') : null, bg: getComputedStyle(document.body).backgroundColor, htmlBg: getComputedStyle(document.documentElement).backgroundColor };") ?? "nil"

  let rafCode = """
    return await new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 1200) requestAnimationFrame(f); else res(Math.round(n * 1000 / (performance.now() - t0))); }; requestAnimationFrame(f); });
    """
  out["B_rafHz_default"] = await js(ov, rafCode) ?? "nil"
  out["screenMaxHz"] = NSScreen.main!.maximumFramesPerSecond

  // a synthetic mouse stroke across the page (pointer id 1 is the mouse, always active)
  out["B_stroke"] = await js(ov, """
    const c = document.getElementById('canvas'); const r = c.getBoundingClientRect();
    const ev = (type, x, y, buttons) => c.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons, clientX: x, clientY: y, pressure: buttons ? 0.5 : 0, bubbles: true, cancelable: true }));
    const y = r.top + r.height * 0.55; const x0 = r.left + r.width * 0.2, x1 = r.left + r.width * 0.8;
    let err = null;
    try {
      ev('pointerdown', x0, y, 1);
      for (let i = 1; i <= 20; i++) { ev('pointermove', x0 + (x1 - x0) * i / 20, y, 1); await new Promise((q) => setTimeout(q, 8)); }
      ev('pointerup', x1, y, 0);
    } catch (e) { err = String(e); }
    await new Promise((q) => setTimeout(q, 500));
    return { err, hasLivepad: typeof window.livepad, text: document.body.innerText.slice(0, 160), canvas: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
    """) ?? "nil"

  // window list: layers of our two windows
  if let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] {
    out["B_windows"] = list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == getpid() }.map { ["layer": $0[kCGWindowLayer as String] ?? -1, "num": $0[kCGWindowNumber as String] ?? -1, "alpha": $0[kCGWindowAlpha as String] ?? -1] }
  }

  // capture of our own rectangle only, in memory; only single pixel colours leave
  let access = CGPreflightScreenCaptureAccess()
  out["B_captureAccess"] = access
  if access {
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
      let did = (NSScreen.main!.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? CGMainDisplayID()
      if let disp = content.displays.first(where: { $0.displayID == did }) {
        let mine = content.windows.filter { $0.windowID == CGWindowID(panel.windowNumber) }
        out["B_sckFoundPanel"] = mine.count
        let sf = NSScreen.main!.frame
        // display-local, top-left origin, points
        let src = CGRect(x: rect.minX - sf.minX, y: sf.maxY - rect.maxY, width: rect.width, height: rect.height)
        func shot(_ excluding: [SCWindow]) async throws -> CGImage {
          let f = SCContentFilter(display: disp, excludingWindows: excluding)
          let c = SCStreamConfiguration()
          c.sourceRect = src
          c.width = Int(rect.width) * 2
          c.height = Int(rect.height) * 2
          c.showsCursor = false
          return try await SCScreenshotManager.captureImage(contentFilter: f, configuration: c)
        }
        // points: on the ink line (x 50 %, y from the stroke), and an empty point (x 50 %, y 85 %)
        let a = try await shot([])
        out["B_sck_all_ink"] = sample(a, 0.5, 0.55)
        out["B_sck_all_empty"] = sample(a, 0.5, 0.85)
        let b = try await shot(mine)
        out["B_sck_excl_ink"] = sample(b, 0.5, 0.55)
        out["B_sck_excl_empty"] = sample(b, 0.5, 0.85)
        panel.sharingType = .none
        await sleepMs(150)
        let c = try await shot([])
        out["B_sck_sharingNone_ink"] = sample(c, 0.5, 0.55)
        // the legacy call xcap still uses, looked up at run time (the SDK hides it)
        if let h = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_NOW), let sym = dlsym(h, "CGWindowListCreateImage") {
          typealias Fn = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
          let fn = unsafeBitCast(sym, to: Fn.self)
          let cgRect = CGRect(x: rect.minX, y: sf.maxY - rect.maxY, width: rect.width, height: rect.height)
          // kCGWindowListOptionOnScreenBelowWindow = 4; image option default = 0
          if let im = fn(cgRect, 4, UInt32(panel.windowNumber), 0)?.takeRetainedValue() {
            out["B_cgBelow_ink"] = sample(im, 0.5, 0.55)
            out["B_cgBelow_size"] = [im.width, im.height]
          } else { out["B_cgBelow_ink"] = "null image" }
          panel.sharingType = .readOnly
          await sleepMs(100)
          if let im2 = fn(cgRect, 1, 0, 0)?.takeRetainedValue() { out["B_cgAll_ink"] = sample(im2, 0.5, 0.55) }
        } else { out["B_cgBelow_ink"] = "symbol missing" }
        panel.sharingType = .readOnly
      }
    } catch { out["B_captureError"] = "\(error)" }
  }

  // rAF again with WebKit's internal "near 60 fps" preference switched off
  let prefs = ov.configuration.preferences
  let featSel = NSSelectorFromString("_features")
  var flipped = false
  if WKPreferences.responds(to: featSel), let feats = WKPreferences.perform(featSel)?.takeUnretainedValue() as? [NSObject] {
    for f in feats where (f.value(forKey: "key") as? String) == "PreferPageRenderingUpdatesNear60FPSEnabled" {
      let setSel = NSSelectorFromString("_setEnabled:forFeature:")
      if prefs.responds(to: setSel) {
        typealias Fn = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
        unsafeBitCast(prefs.method(for: setSel), to: Fn.self)(prefs, setSel, false, f)
        flipped = true
      }
    }
  }
  out["B_flagFlipped"] = flipped
  if flipped {
    await sleepMs(200)
    out["B_rafHz_flagOff"] = await js(ov, rafCode) ?? "nil"
    if CommandLine.arguments.count > 4, CommandLine.arguments[4] == "reload" {
      ov.reload()
      for _ in 0..<20 {
        await sleepMs(150)
        if let ok = await js(ov, "const c = document.getElementById('canvas'); return !!(c && c.getBoundingClientRect().width > 50);") as? Bool, ok { break }
      }
      await sleepMs(400)
      out["B_rafHz_flagOff_afterReload"] = await js(ov, rafCode) ?? "nil"
    }
  }

  // memory, the way Activity Monitor counts it (phys_footprint)
  let webA = pidOf(mainView, "_webProcessIdentifier"), webB = pidOf(ov, "_webProcessIdentifier")
  let gpu = pidOf(ov, "_gpuProcessIdentifier")
  let net = pidOf(WKWebsiteDataStore.default(), "_networkProcessIdentifier")
  out["B_mem_MB"] = ["shell": footprintMB(getpid()), "webMain": footprintMB(webA), "webOverlay": footprintMB(webB), "gpu": gpu > 0 ? footprintMB(gpu) : -1, "network": net > 0 ? footprintMB(net) : -1]
  out["B_pids"] = ["webMain": webA, "webOverlay": webB, "gpu": gpu, "network": net]

  out["B_appActive"] = app.isActive
  out["B_panelIsKey"] = panel.isKeyWindow
  out["B_frontUnchanged"] = (NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -2) == frontBefore
  out["B_onScreenMs"] = Int(Date().timeIntervalSince(t0) * 1000)
  panel.close()
  backdrop.close()
  finish()
}

let appDelegateTask = Task { @MainActor in await run() }
NSApplication.shared.run()
