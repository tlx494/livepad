// Which processes belong to an app, and what each really uses: the app itself
// and every WebKit process it is responsible for (launchd is their parent, so
// the process tree does not say). An app started from a terminal is the
// terminal's responsibility, and so are its WebKit processes: those count when
// they have the same responsible app and started after this one. One JSON line each: pid, name, mb (the
// physical footprint Activity Monitor calls Memory).
//   responsible <pid>
import Darwin
import Foundation

typealias Responsible = @convention(c) (pid_t) -> pid_t
guard let app = CommandLine.arguments.dropFirst().first.flatMap({ pid_t($0) }) else { exit(2) }
let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid")
let responsible = symbol.map { unsafeBitCast($0, to: Responsible.self) }

func started(_ p: pid_t) -> Double {
    var i = proc_bsdinfo()
    let n = proc_pidinfo(p, PROC_PIDTBSDINFO, 0, &i, Int32(MemoryLayout<proc_bsdinfo>.size))
    return n > 0 ? Double(i.pbi_start_tvsec) + Double(i.pbi_start_tvusec) / 1e6 : -1
}
func path(_ p: pid_t) -> String {
    var b = [CChar](repeating: 0, count: 4096)
    return proc_pidpath(p, &b, UInt32(b.count)) > 0 ? String(cString: b) : ""
}
let owner = responsible?(app) ?? app
let since = started(app)
func belongs(_ p: pid_t) -> Bool {
    if p == app || responsible?(p) == app { return true }
    return responsible?(p) == owner && path(p).contains("/com.apple.WebKit.") && started(p) >= since
}

var pids = [pid_t](repeating: 0, count: 8192)
let n = Int(proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size)))
for p in pids.prefix(max(0, n)) where p > 0 && belongs(p) {
    var info = rusage_info_v4()
    let ok = withUnsafeMutablePointer(to: &info) { $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(p, RUSAGE_INFO_V4, $0) } }
    let name = path(p).split(separator: "/").last.map(String.init) ?? "?"
    if ok == 0 { print("{\"pid\":\(p),\"name\":\"\(name)\",\"mb\":\(Double(info.ri_phys_footprint) / 1_048_576)}") }
}
