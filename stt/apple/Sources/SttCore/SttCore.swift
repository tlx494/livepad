// Pure logic for livepad-stt, kept apart from the Speech framework so it
// unit-tests without a model: argument parsing, word merging, JSON lines,
// and the energy endpointer that forces a final after a pause.
import Foundation

public enum Module: String, Sendable { case speech, dictation }

public enum ArgsError: Error, CustomStringConvertible {
    case unknown(String), missingValue(String), badValue(String)
    public var description: String {
        switch self {
        case .unknown(let f): return "unknown flag \(f)"
        case .missingValue(let f): return "flag \(f) needs a value"
        case .badValue(let f): return "bad value for \(f)"
        }
    }
}

public struct Args: Sendable {
    public var locale = "en-AU"
    public var hints: [String] = []
    public var module: Module = .speech
    /// force a final after this much silence following speech; 0 = leave it to the model
    public var endpointMs = 0
    /// finalize this far past the end of speech, so word tails are not cut
    public var padMs = 300
    /// with an endpoint: cut unbroken talk at a short pause after this long; 0 = never
    public var maxUtteranceMs = 0
    /// print what the framework offers (locales, formats, assets) and exit
    public var probe = false
    /// install the model for the locale if it is missing, then exit
    public var install = false

    public static func parse<S: Sequence>(_ argv: S) throws -> Args where S.Element == String {
        var a = Args()
        var it = argv.makeIterator()
        func value(_ flag: String) throws -> String {
            guard let v = it.next() else { throw ArgsError.missingValue(flag) }
            return v
        }
        while let f = it.next() {
            switch f {
            case "--locale": a.locale = try value(f)
            case "--hints":
                a.hints = try value(f).split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            case "--module":
                guard let m = Module(rawValue: try value(f)) else { throw ArgsError.badValue(f) }
                a.module = m
            case "--endpoint-ms":
                guard let n = Int(try value(f)), n >= 0 else { throw ArgsError.badValue(f) }
                a.endpointMs = n
            case "--pad-ms":
                guard let n = Int(try value(f)), n >= 0 else { throw ArgsError.badValue(f) }
                a.padMs = n
            case "--max-utterance-ms":
                guard let n = Int(try value(f)), n >= 0 else { throw ArgsError.badValue(f) }
                a.maxUtteranceMs = n
            case "--probe": a.probe = true
            case "--install": a.install = true
            default: throw ArgsError.unknown(f)
            }
        }
        return a
    }
}

public struct Word: Equatable, Sendable {
    public var w: String
    public var t0: Int
    public var t1: Int
    public init(w: String, t0: Int, t1: Int) { self.w = w; self.t0 = t0; self.t1 = t1 }
}

/// One attributed run of a transcription result; times in seconds of stream.
public struct Run: Sendable {
    public var text: String
    public var t0: Double?
    public var t1: Double?
    public init(text: String, t0: Double?, t1: Double?) { self.text = text; self.t0 = t0; self.t1 = t1 }
}

/// Joins runs into whitespace-separated words. A run that does not start with
/// whitespace continues the previous word (sub-word tokens, punctuation). A run
/// holding several words splits its span evenly between them.
public func mergeWords(_ runs: [Run]) -> [Word] {
    var words: [Word] = []
    var open = false
    var lastT1 = 0
    for r in runs {
        let ms0 = r.t0.map { Int(($0 * 1000).rounded()) }
        let ms1 = r.t1.map { Int(($0 * 1000).rounded()) }
        let parts = r.text.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        let startsWithSpace = r.text.first?.isWhitespace ?? false
        guard !parts.isEmpty else {
            if !r.text.isEmpty { open = false }
            continue
        }
        let s0 = ms0 ?? lastT1
        let s1 = ms1 ?? s0
        let step = Double(s1 - s0) / Double(parts.count)
        for (i, p) in parts.enumerated() {
            let a = s0 + Int((step * Double(i)).rounded())
            let b = i == parts.count - 1 ? s1 : s0 + Int((step * Double(i + 1)).rounded())
            if i == 0 && open && !startsWithSpace, var last = words.popLast() {
                last.w += p
                if ms0 != nil { last.t1 = max(last.t1, b) }
                words.append(last)
            } else {
                words.append(Word(w: p, t0: a, t1: b))
            }
        }
        open = !(r.text.last?.isWhitespace ?? false)
        if ms1 != nil { lastT1 = s1 }
    }
    return words
}

public enum Line {
    case ready
    case partial(String)
    case final(String, [Word])
    case error(String)

    public var json: String {
        switch self {
        case .ready: return #"{"type":"ready"}"#
        case .partial(let t): return #"{"type":"partial","text":"# + quote(t) + "}"
        case .error(let t): return #"{"type":"error","text":"# + quote(t) + "}"
        case .final(let t, let ws):
            let words = ws.map { #"{"w":"# + quote($0.w) + #","t0":\#($0.t0),"t1":\#($0.t1)}"# }.joined(separator: ",")
            return #"{"type":"final","text":"# + quote(t) + #","words":["# + words + "]}"
        }
    }
}

func quote(_ s: String) -> String {
    var o = "\""
    for u in s.unicodeScalars {
        switch u {
        case "\"": o += "\\\""
        case "\\": o += "\\\\"
        case "\n": o += "\\n"
        case "\r": o += "\\r"
        case "\t": o += "\\t"
        default:
            if u.value < 0x20 { o += String(format: "\\u%04x", u.value) } else { o.unicodeScalars.append(u) }
        }
    }
    return o + "\""
}

/// Energy endpointer: after speech, `silenceMs` of quiet returns the stream
/// time (ms) where speech ended, once per utterance. During unbroken talk, once
/// an utterance is longer than `maxUtteranceMs` it is cut at the latest pause of
/// at least `shortPauseMs`, so finals keep coming. Works on 20 ms frames.
public struct Endpointer: Sendable {
    let rate: Int
    let silenceMs: Int
    let maxUtteranceMs: Int
    let shortPauseMs: Int
    let frame: Int
    /// RMS above this counts as speech (about -40 dBFS)
    public var threshold: Double = 330
    var samples = 0
    var pending: [Int16] = []
    var inSpeech = false
    var lastLoudEnd = 0
    var utteranceStart = 0
    /// end of speech before the latest short pause inside this utterance
    var cutAt: Int? = nil

    public init(rate: Int, silenceMs: Int, maxUtteranceMs: Int = 0, shortPauseMs: Int = 200) {
        self.rate = rate
        self.silenceMs = silenceMs
        self.maxUtteranceMs = maxUtteranceMs
        self.shortPauseMs = shortPauseMs
        self.frame = rate / 50
    }

    public mutating func feed(_ pcm: [Int16]) -> Int? {
        pending.append(contentsOf: pcm)
        var fired: Int? = nil
        var i = 0
        while pending.count - i >= frame {
            var sum = 0.0
            for k in i..<(i + frame) { let v = Double(pending[k]); sum += v * v }
            let rms = (sum / Double(frame)).squareRoot()
            let startMs = samples * 1000 / rate
            samples += frame
            let endMs = samples * 1000 / rate
            if rms >= threshold {
                if !inSpeech { inSpeech = true; utteranceStart = startMs; cutAt = nil }
                else if startMs - lastLoudEnd >= shortPauseMs { cutAt = lastLoudEnd }
                lastLoudEnd = endMs
                if maxUtteranceMs > 0, let c = cutAt, endMs - utteranceStart >= maxUtteranceMs {
                    fired = c
                    utteranceStart = c
                    cutAt = nil
                }
            } else if inSpeech && endMs - lastLoudEnd >= silenceMs {
                inSpeech = false
                fired = lastLoudEnd
            }
            i += frame
        }
        pending.removeFirst(i)
        return fired
    }
}
