// What the edge round the pop out can be made of, side by side over a backdrop of our own.
//   glass-probe <seconds> <width of the edge> [dark]
// One window of 480 by 360 in the bottom-right corner of the main display, shown without focus, with four
// panels on it: glass; glass with its middle cut out; a visual effect view with its middle cut out; glass of
// the clear style. Prints the rectangle, and how many windows of others lie over it, then waits.
import AppKit

let secs = min(14, Double(CommandLine.arguments.dropFirst().first ?? "6") ?? 6)
let edge = Double(CommandLine.arguments.dropFirst(2).first ?? "12") ?? 12
let dark = CommandLine.arguments.contains("dark")
let W = 480.0, H = 360.0, inner = 10.0

final class Back: NSView {
  override var isFlipped: Bool { true }
  override func draw(_ r: NSRect) {
    NSColor(white: 0.96, alpha: 1).setFill()
    NSRect(x: 0, y: 0, width: W / 2, height: H).fill()
    NSColor(white: 0.1, alpha: 1).setFill()
    NSRect(x: W / 2, y: 0, width: W / 2, height: H).fill()
    let hues: [NSColor] = [.systemRed, .systemYellow, .systemGreen, .systemBlue, .systemPurple]
    for i in 0..<24 {
      hues[i % 5].setFill()
      NSBezierPath(ovalIn: NSRect(x: Double(i % 6) * 84 + 6, y: Double(i / 6) * 92 + 4, width: 34, height: 34)).fill()
      let a: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: i % 6 < 3 ? NSColor.black : NSColor.white]
      ("some text" as NSString).draw(at: NSPoint(x: Double(i % 6) * 84 + 4, y: Double(i / 6) * 92 + 44), withAttributes: a)
      ("and more" as NSString).draw(at: NSPoint(x: Double(i % 6) * 84 + 4, y: Double(i / 6) * 92 + 62), withAttributes: a)
    }
  }
}

func ring(_ s: NSSize) -> CGPath {
  let p = CGMutablePath()
  let r = CGRect(origin: .zero, size: s)
  p.addRoundedRect(in: r, cornerWidth: inner + edge, cornerHeight: inner + edge)
  p.addRoundedRect(in: r.insetBy(dx: edge, dy: edge), cornerWidth: inner, cornerHeight: inner)
  return p
}
func ringImage() -> NSImage {
  let side = 2 * (inner + edge) + 2
  let img = NSImage(size: NSSize(width: side, height: side), flipped: false) { r in
    let c = NSGraphicsContext.current!.cgContext
    c.addPath(ring(r.size))
    c.setFillColor(.black)
    c.fillPath(using: .evenOdd)
    return true
  }
  let cap = inner + edge
  img.capInsets = NSEdgeInsets(top: cap, left: cap, bottom: cap, right: cap)
  img.resizingMode = .stretch
  return img
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let vf = NSScreen.main!.visibleFrame, sf = NSScreen.main!.frame
let frame = NSRect(x: vf.maxX - W, y: vf.minY, width: W, height: H)
let cg = CGRect(x: frame.minX, y: sf.maxY - frame.maxY, width: W, height: H)
let back = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
back.level = NSWindow.Level(rawValue: 25)
back.ignoresMouseEvents = true
back.contentView = Back()
var panels: [NSPanel] = []
for i in 0..<4 {
  let w = 220.0, h = 160.0
  let r = NSRect(x: frame.minX + 12 + Double(i % 2) * 236, y: frame.maxY - 12 - h - Double(i / 2) * 176, width: w, height: h)
  let p = NSPanel(contentRect: r, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  p.level = NSWindow.Level(rawValue: 1000)
  p.isOpaque = false
  p.backgroundColor = .clear
  p.hasShadow = false
  p.ignoresMouseEvents = true
  p.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
  let root = NSView(frame: NSRect(x: 0, y: 0, width: w, height: h))
  root.wantsLayer = true
  p.contentView = root
  if i == 2 {
    let v = NSVisualEffectView(frame: root.bounds)
    v.material = .hudWindow
    v.blendingMode = .behindWindow
    v.state = .active
    v.maskImage = ringImage()
    root.addSubview(v)
  } else if #available(macOS 26.0, *) {
    let g = NSGlassEffectView(frame: root.bounds)
    g.cornerRadius = inner + edge
    g.style = i == 3 ? .clear : .regular
    if i == 1 {
      let box = NSView(frame: root.bounds)
      box.wantsLayer = true
      box.addSubview(g)
      root.addSubview(box)
      let m = CAShapeLayer()
      m.path = ring(root.bounds.size)
      m.fillRule = .evenOdd
      box.layer!.mask = m
    } else {
      root.addSubview(g)
    }
  }
  if i != 1 && i != 2 {
    let page = NSView(frame: root.bounds.insetBy(dx: edge, dy: edge))
    page.wantsLayer = true
    page.layer!.backgroundColor = .white
    page.layer!.cornerRadius = inner
    root.addSubview(page)
  }
  panels.append(p)
}
back.orderFrontRegardless()
for p in panels { p.orderFrontRegardless() }

DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) {
  let mine = Int(getpid())
  var n = 0
  for w in CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [] {
    let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
    let r = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
    if w[kCGWindowNumber as String] as? Int == back.windowNumber { break }
    if w[kCGWindowOwnerPID as String] as? Int != mine, r.intersects(cg) { n += 1 }
  }
  print("\(Int(cg.minX)),\(Int(cg.minY)),\(Int(W)),\(Int(H)) others \(n) onscreen \(back.occlusionState.contains(.visible))")
  fflush(stdout)
}
DispatchQueue.main.asyncAfter(deadline: .now() + secs) { exit(0) }
app.run()
