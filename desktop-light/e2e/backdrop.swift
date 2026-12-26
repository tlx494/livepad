// The Mac acceptance's own window and eyes (docs/tasks/common.md, Round 3).
//   backdrop <maxMs> [hidden|light|dark]   a four-colour window (light, dark: dots and words to look at glass over), 480 by 360, bottom-right corner of the
//                               main display, layer 25, never focused, no clicks, gone after
//                               maxMs at the latest ("low": layer 0; "hidden": no window, only the questions)
// Then one command a line on stdin, one JSON line back on stdout:
//   list <pid>                  that process's windows on screen, front to back
//   others <pid>                windows of other processes over the rectangle, in front of the
//                               backdrop (0 = only ours; owner and layer only, never a title)
//   front                       the frontmost application's process id
//   policy <pid>                its activation policy: 0 regular, 1 accessory, 2 can never be active, -1 not an app (yet)
//   activated                   every application that became active since the start
//   active <pid>                is that application active
//   sample <x> <y> [belowWin]   one pixel of the rectangle as composed on screen (points from its
//                               top left); with a window number, only what is under that window.
//                               Only with screen access already granted; the picture stays in memory.
//   shot <file> <pid>           the rectangle as a PNG, only while nothing but ours is in it
//   film <folder> <n> <ms> <pid>   the same n times, one every ms; answers at the end with the times
//   mem <pid>                   physical footprint in MB, as Activity Monitor counts it
//   quit
import AppKit
import CoreGraphics
import Darwin

let args = CommandLine.arguments
let maxMs = args.count > 1 ? Int(args[1]) ?? 10000 : 10000
let hidden = args.contains("hidden")
let W = 480.0, H = 360.0

func say(_ o: [String: Any]) {
  let d = try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])
  print(String(data: d, encoding: .utf8)!)
  fflush(stdout)
}

final class Words: NSView {
  let dark: Bool
  init(dark: Bool) {
    self.dark = dark
    super.init(frame: NSRect(x: 0, y: 0, width: W, height: H))
  }
  required init?(coder: NSCoder) { nil }
  override var isFlipped: Bool { true }
  override func draw(_ r: NSRect) {
    NSColor(white: dark ? 0.1 : 0.96, alpha: 1).setFill()
    bounds.fill()
    let hues: [NSColor] = [.systemRed, .systemYellow, .systemGreen, .systemBlue, .systemPurple]
    let a: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: dark ? NSColor.white : NSColor.black]
    for i in 0..<24 {
      let x = Double(i % 6) * 84 + 6, y = Double(i / 6) * 92 + 4
      hues[i % 5].setFill()
      NSBezierPath(ovalIn: NSRect(x: x, y: y, width: 34, height: 34)).fill()
      ("some text" as NSString).draw(at: NSPoint(x: x, y: y + 40), withAttributes: a)
      ("and more" as NSString).draw(at: NSPoint(x: x, y: y + 58), withAttributes: a)
    }
  }
}

final class Pattern: NSView {
  override var isFlipped: Bool { true }
  override func draw(_ r: NSRect) {
    let c: [(NSColor, Double, Double)] = [
      (NSColor(srgbRed: 0, green: 1, blue: 0, alpha: 1), 0, 0), (NSColor(srgbRed: 0, green: 0.4, blue: 1, alpha: 1), W / 2, 0),
      (NSColor(srgbRed: 1, green: 0, blue: 1, alpha: 1), 0, H / 2), (NSColor(srgbRed: 1, green: 0.6, blue: 0, alpha: 1), W / 2, H / 2),
    ]
    for (col, x, y) in c {
      col.setFill()
      NSRect(x: x, y: y, width: W / 2, height: H / 2).fill()
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)  // can show a window, can never become the active app
// every app that became active while this runs: proof that a test took no focus
var activated: [Int] = []
NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { n in
  if let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { activated.append(Int(a.processIdentifier)) }
}
let vf = NSScreen.main!.visibleFrame, sf = NSScreen.main!.frame
let rect = NSRect(x: vf.maxX - W, y: vf.minY, width: W, height: H)
// the same rectangle as the window list counts it: from the main display's top left
let cg = CGRect(x: rect.minX, y: sf.maxY - rect.maxY, width: W, height: H)
let win = NSWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
// over the Dock and the menu bar, far under the overlay; "low": a window like others, for the main window to lie on
win.level = NSWindow.Level(rawValue: args.contains("low") ? 0 : 25)
win.hasShadow = false
win.ignoresMouseEvents = true
win.contentView = args.contains("light") || args.contains("dark") ? Words(dark: args.contains("dark")) : Pattern(frame: NSRect(x: 0, y: 0, width: W, height: H))
if !hidden { win.orderFrontRegardless() }

let hard = DispatchSource.makeTimerSource(queue: .global())
hard.schedule(deadline: .now() + .milliseconds(maxMs))
hard.setEventHandler { exit(0) }
hard.resume()

func windows() -> [[String: Any]] { CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [] }
func bounds(_ w: [String: Any]) -> CGRect {
  let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
  return CGRect(x: b["X"] as? Double ?? 0, y: b["Y"] as? Double ?? 0, width: b["Width"] as? Double ?? 0, height: b["Height"] as? Double ?? 0)
}

typealias Shot = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
func composed(below: UInt32?) -> CGImage? {
  guard CGPreflightScreenCaptureAccess(), let h = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_NOW), let s = dlsym(h, "CGWindowListCreateImage") else { return nil }
  return unsafeBitCast(s, to: Shot.self)(cg, below == nil ? 1 : 4, below ?? 0, 0)?.takeRetainedValue()
}
/// These windows and nothing else, put together by the window server: also right
/// while the Mac is locked or its display sleeps, when the screen itself is black.
typealias ShotOf = @convention(c) (CGRect, CFArray, UInt32) -> Unmanaged<CGImage>?
func together(_ nums: [UInt32]) -> CGImage? {
  guard CGPreflightScreenCaptureAccess(), let h = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_NOW), let s = dlsym(h, "CGWindowListCreateImageFromArray") else { return nil }
  var ids = nums.map { UnsafeRawPointer(bitPattern: UInt($0)) }
  guard let list = CFArrayCreate(nil, &ids, ids.count, nil) else { return nil }
  return unsafeBitCast(s, to: ShotOf.self)(.null, list, 1)?.takeRetainedValue()
}
func pixel(_ img: CGImage, _ x: Double, _ y: Double) -> [Int] {
  var px = [UInt8](repeating: 0, count: 4)
  let ctx = CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  let w = img.width, h = img.height
  let ix = min(w - 1, Int(x * Double(w) / W)), iy = min(h - 1, Int(y * Double(h) / H))
  ctx.draw(img, in: CGRect(x: -ix, y: -(h - 1 - iy), width: w, height: h))
  return [Int(px[0]), Int(px[1]), Int(px[2])]
}
func footprint(_ pid: pid_t) -> Double {
  var i = rusage_info_v4()
  let r = withUnsafeMutablePointer(to: &i) { $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) } }
  return r == 0 ? (Double(i.ri_phys_footprint) / 104857.6).rounded() / 10 : -1
}

func others(_ pid: Int) -> [String] {
  var who: [String] = []
  for w in windows() {
    let p = w[kCGWindowOwnerPID as String] as? Int ?? -1
    if p == Int(getpid()) { break }
    let owner = w[kCGWindowOwnerName as String] as? String ?? "?"
    if p != pid, (w[kCGWindowAlpha as String] as? Double ?? 1) > 0, !["Window Server", "loginwindow"].contains(owner), bounds(w).intersects(cg) {
      who.append("\(owner) layer \(w[kCGWindowLayer as String] as? Int ?? -1)")
    }
  }
  return who
}
func save(_ img: CGImage, _ path: String) {
  try? NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
}

func answer(_ line: String) {
  let a = line.split(separator: " ").map(String.init)
  switch a.first ?? "" {
  case "list":
    let pid = Int(a[1])!
    var out: [[String: Any]] = []
    for (i, w) in windows().enumerated() where [pid, Int(getpid())].contains(w[kCGWindowOwnerPID as String] as? Int ?? -1) {
      let b = bounds(w)
      out.append(["order": i, "pid": w[kCGWindowOwnerPID as String]!, "num": w[kCGWindowNumber as String]!, "layer": w[kCGWindowLayer as String]!, "x": b.minX, "y": b.minY, "width": b.width, "height": b.height])
    }
    say(["windows": out, "backdrop": Int(getpid())])
  case "others":
    let who = others(Int(a[1])!)
    say(["others": who.count, "who": who])
  case "shot":
    if others(Int(a[2])!).isEmpty, let img = composed(below: nil) {
      save(img, a[1])
      say(["saved": true])
    } else { say(["saved": false]) }
  case "film":
    let (n, every, pid) = (Int(a[2])!, Double(a[3])! / 1000, Int(a[4])!)
    DispatchQueue.global(qos: .userInitiated).async {
      var frames: [(Int, CGImage)] = []
      let t0 = Date()
      for i in 0..<n {
        let wait = Double(i) * every - Date().timeIntervalSince(t0)
        if wait > 0 { Thread.sleep(forTimeInterval: wait) }
        let at = Int(Date().timeIntervalSince(t0) * 1000)
        if others(pid).isEmpty, let img = composed(below: nil) { frames.append((at, img)) }
      }
      for (i, f) in frames.enumerated() { save(f.1, a[1] + String(format: "/f%03d.png", i)) }
      let times = frames.map { $0.0 }
      DispatchQueue.main.async { say(["times": times]) }
    }
  case "front": say(["front": Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1)])
  case "policy": say(["policy": NSRunningApplication(processIdentifier: pid_t(a[1])!).map { $0.activationPolicy.rawValue } ?? -1])
  case "activated": say(["activated": activated])
  case "active": say(["active": NSRunningApplication(processIdentifier: pid_t(a[1])!)?.isActive ?? false])
  case "sample":
    if let img = composed(below: a.count > 3 ? UInt32(a[3]) : nil) { say(["rgb": pixel(img, Double(a[1])!, Double(a[2])!), "size": [img.width, img.height]]) } else { say(["rgb": NSNull()]) }
  case "together":  // x y front-window back-window...
    if let img = together(a.dropFirst(3).compactMap { UInt32($0) }) { say(["rgb": pixel(img, Double(a[1])!, Double(a[2])!), "size": [img.width, img.height]]) } else { say(["rgb": NSNull()]) }
  case "mem": say(["mb": footprint(pid_t(a[1])!)])
  case "quit": exit(0)
  default: say(["error": "unknown command"])
  }
}

let locked = (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Int ?? 0
DispatchQueue.main.async {
  say(["ready": true, "pid": Int(getpid()), "num": win.windowNumber, "cg": [cg.minX, cg.minY, cg.width, cg.height], "access": CGPreflightScreenCaptureAccess(), "locked": locked == 1, "hz": NSScreen.main!.maximumFramesPerSecond, "scale": NSScreen.main!.backingScaleFactor])
}
DispatchQueue.global().async {
  while let l = readLine() { DispatchQueue.main.sync { answer(l) } }
  exit(0)
}
app.run()
