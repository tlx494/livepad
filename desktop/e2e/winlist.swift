// Window list checks for the Mac acceptance (CGWindowListCopyWindowInfo needs no permission
// for these fields; window names of other apps are never printed).
//   winlist <pid> [<pid> ...]          our windows on screen, front to back, as JSON lines
//   winlist --others-in-front <backdropPid> <appPid> x,y,w,h
//                                      how many windows of other processes are in front of the
//                                      backdrop and overlap the rectangle (0 = only ours there;
//                                      Window Server and loginwindow system layers not counted)
import CoreGraphics
import Foundation

let args = Array(CommandLine.arguments.dropFirst())
let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []

func rect(_ w: [String: Any]) -> CGRect {
  let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
  return CGRect(x: b["X"] as? Double ?? 0, y: b["Y"] as? Double ?? 0, width: b["Width"] as? Double ?? 0, height: b["Height"] as? Double ?? 0)
}

if args.first == "--others-in-front", args.count == 4, let bd = Int(args[1]), let me = Int(args[2]) {
  let n = args[3].split(separator: ",").compactMap { Double($0) }
  let r = CGRect(x: n[0], y: n[1], width: n[2], height: n[3])
  var count = 0
  for w in info {
    let pid = w[kCGWindowOwnerPID as String] as? Int ?? -1
    if pid == bd { break }
    let alpha = w[kCGWindowAlpha as String] as? Double ?? 1
    // the system's own always-present layers (cursor, login shield) hold none of the owner's content
    let sysOwner = ["Window Server", "loginwindow"].contains(w[kCGWindowOwnerName as String] as? String ?? "")
    if pid != me && alpha > 0 && !sysOwner && rect(w).intersects(r) {
      count += 1
      // owner and layer only, never a window title
      let owner = w[kCGWindowOwnerName as String] as? String ?? "?"
      let b = rect(w)
      FileHandle.standardError.write("in front: \(owner) layer \(w[kCGWindowLayer as String] as? Int ?? -1) \(Int(b.width))x\(Int(b.height))\n".data(using: .utf8)!)
    }
  }
  print(count)
  exit(0)
}

let pids = Set(args.compactMap { Int($0) })
for (order, w) in info.enumerated() {
  guard let pid = w[kCGWindowOwnerPID as String] as? Int, pids.contains(pid) else { continue }
  let b = rect(w)
  let out: [String: Any] = [
    "order": order, "pid": pid,
    "layer": w[kCGWindowLayer as String] as? Int ?? -1,
    "alpha": w[kCGWindowAlpha as String] as? Double ?? -1,
    "x": b.origin.x, "y": b.origin.y, "width": b.size.width, "height": b.size.height,
  ]
  let d = try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
  print(String(data: d, encoding: .utf8)!)
}
