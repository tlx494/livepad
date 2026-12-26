// livepad-stt: Apple SpeechAnalyzer sidecar for the LivePad server.
//
// stdin:  raw 16 kHz mono PCM16 (little-endian), at real-time pace
// stdout: JSON lines {"type":"ready"} | {"type":"partial","text"} |
//         {"type":"final","text","words":[{"w","t0","t1"}]} | {"type":"error","text"}
//         times are ms from the start of the stream (sample count, so gaps in
//         wall-clock delivery never shift them)
// stderr: logs
// args:   --locale en-AU  --module speech|dictation  --hints "A,B"  --endpoint-ms 600  --pad-ms 300  --max-utterance-ms 0
//         --probe (print what the framework offers)  --install (fetch the model)
import AVFoundation
import Foundation
import Speech
import SttCore

let rate = 16000.0
let outQueue = DispatchQueue(label: "out")

func emit(_ l: Line) {
    let s = l.json + "\n"
    outQueue.sync {
        FileHandle.standardOutput.write(Data(s.utf8))
    }
}

func log(_ s: String) {
    FileHandle.standardError.write(Data(("livepad-stt: " + s + "\n").utf8))
}

func runs(_ s: AttributedString) -> [Run] {
    s.runs.map { run in
        let r = run.audioTimeRange
        return Run(text: String(s[run.range].characters), t0: r?.start.seconds, t1: r?.end.seconds)
    }
}

func clean(_ s: AttributedString) -> String {
    String(s.characters).trimmingCharacters(in: .whitespacesAndNewlines)
}

/// Turns module results into JSON lines. Volatile results are partials; a
/// finalized result is a final with word times.
func handle(text: AttributedString, isFinal: Bool) {
    let t = clean(text)
    if isFinal {
        guard !t.isEmpty else { return }
        emit(.final(t, mergeWords(runs(text))))
    } else {
        emit(.partial(t))
    }
}

let args: Args
do {
    args = try Args.parse(CommandLine.arguments.dropFirst())
} catch {
    log("\(error)")
    exit(2)
}

func makeModule(_ locale: Locale) -> any SpeechModule {
    switch args.module {
    case .speech:
        return SpeechTranscriber(
            locale: locale,
            transcriptionOptions: [],
            reportingOptions: [.volatileResults, .fastResults],
            attributeOptions: [.audioTimeRange])
    case .dictation:
        return DictationTranscriber(
            locale: locale,
            contentHints: [],
            transcriptionOptions: [.punctuation],
            reportingOptions: [.volatileResults, .frequentFinalization],
            attributeOptions: [.audioTimeRange])
    }
}

func resolveLocale() async -> Locale? {
    let want = Locale(identifier: args.locale)
    switch args.module {
    case .speech: return await SpeechTranscriber.supportedLocale(equivalentTo: want)
    case .dictation: return await DictationTranscriber.supportedLocale(equivalentTo: want)
    }
}

func ensureAssets(_ module: any SpeechModule) async throws {
    if let req = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
        log("downloading model for \(args.locale)")
        try await req.downloadAndInstall()
        log("model installed")
    }
}

func probe() async {
    log("SpeechTranscriber.isAvailable=\(SpeechTranscriber.isAvailable)")
    let sup = await SpeechTranscriber.supportedLocales.map(\.identifier).filter { $0.hasPrefix("en") }
    log("SpeechTranscriber en locales: \(sup)")
    let inst = await SpeechTranscriber.installedLocales.map(\.identifier)
    log("SpeechTranscriber installed: \(inst)")
    let dsup = await DictationTranscriber.supportedLocales.map(\.identifier).filter { $0.hasPrefix("en") }
    log("DictationTranscriber en locales: \(dsup)")
    guard let loc = await resolveLocale() else { log("locale \(args.locale) unsupported"); return }
    let m = makeModule(loc)
    log("resolved locale \(loc.identifier); asset status \(await AssetInventory.status(forModules: [m]))")
    let natural = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true)
    let best = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [m], considering: natural)
    log("best format \(String(describing: best))")
    log("reserved locales \(await AssetInventory.reservedLocales.map(\.identifier)) max \(AssetInventory.maximumReservedLocales)")
}

/// Reads stdin on its own thread and feeds the analyzer's input stream.
final class StdinPump: @unchecked Sendable {
    let cont: AsyncStream<AnalyzerInput>.Continuation
    let inFormat: AVAudioFormat
    let outFormat: AVAudioFormat
    let converter: AVAudioConverter?
    var endpointer: Endpointer?
    let onEndpoint: (Int) -> Void
    var samples: Int64 = 0

    init(cont: AsyncStream<AnalyzerInput>.Continuation, outFormat: AVAudioFormat, endpointMs: Int, onEndpoint: @escaping (Int) -> Void) {
        self.cont = cont
        self.inFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true)!
        self.outFormat = outFormat
        self.converter = outFormat == inFormat ? nil : AVAudioConverter(from: inFormat, to: outFormat)
        self.endpointer = endpointMs > 0 ? Endpointer(rate: Int(rate), silenceMs: endpointMs, maxUtteranceMs: args.maxUtteranceMs) : nil
        self.onEndpoint = onEndpoint
    }

    func run() {
        let cap = 6400
        var buf = [UInt8](repeating: 0, count: cap)
        var carry: UInt8? = nil
        while true {
            let n = buf.withUnsafeMutableBytes { read(0, $0.baseAddress, cap) }
            if n <= 0 { break }
            var bytes = Array(buf[0..<n])
            if let c = carry { bytes.insert(c, at: 0); carry = nil }
            if bytes.count % 2 == 1 { carry = bytes.removeLast() }
            let count = bytes.count / 2
            if count == 0 { continue }
            var pcm = [Int16](repeating: 0, count: count)
            _ = pcm.withUnsafeMutableBytes { bytes.copyBytes(to: $0) }
            push(pcm)
        }
        cont.finish()
    }

    func push(_ pcm: [Int16]) {
        let start = CMTime(value: samples, timescale: CMTimeScale(rate))
        samples += Int64(pcm.count)
        guard let b = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: AVAudioFrameCount(pcm.count)) else { return }
        b.frameLength = AVAudioFrameCount(pcm.count)
        pcm.withUnsafeBufferPointer { src in
            b.int16ChannelData![0].update(from: src.baseAddress!, count: pcm.count)
        }
        if let conv = converter {
            let outCap = AVAudioFrameCount(Double(pcm.count) * outFormat.sampleRate / rate) + 64
            guard let o = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: outCap) else { return }
            var fed = false
            var err: NSError?
            conv.convert(to: o, error: &err) { _, status in
                if fed { status.pointee = .noDataNow; return nil }
                fed = true
                status.pointee = .haveData
                return b
            }
            if let err { log("convert: \(err)") }
            cont.yield(AnalyzerInput(buffer: o, bufferStartTime: start))
        } else {
            cont.yield(AnalyzerInput(buffer: b, bufferStartTime: start))
        }
        if var e = endpointer {
            if let at = e.feed(pcm) { onEndpoint(at) }
            endpointer = e
        }
    }
}

func main() async -> Int32 {
    if args.probe {
        await probe()
        return 0
    }
    guard SpeechTranscriber.isAvailable || args.module == .dictation else {
        emit(.error("SpeechTranscriber not available on this Mac"))
        return 3
    }
    guard let locale = await resolveLocale() else {
        emit(.error("locale \(args.locale) not supported"))
        return 3
    }
    let module = makeModule(locale)
    do {
        try await ensureAssets(module)
    } catch {
        emit(.error("model install failed: \(error)"))
        return 4
    }
    if args.install { return 0 }

    let natural = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true)
    guard let fmt = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module], considering: natural) else {
        emit(.error("no compatible audio format"))
        return 5
    }
    log("locale \(locale.identifier), module \(args.module.rawValue), format \(fmt), hints \(args.hints.count), endpoint \(args.endpointMs) ms")

    let analyzer = SpeechAnalyzer(modules: [module], options: .init(priority: .userInitiated, modelRetention: .processLifetime))
    do {
        try await analyzer.prepareToAnalyze(in: fmt)
        if !args.hints.isEmpty {
            let ctx = AnalysisContext()
            ctx.contextualStrings = [.general: args.hints]
            try await analyzer.setContext(ctx)
        }
    } catch {
        emit(.error("prepare failed: \(error)"))
        return 6
    }

    let results = Task {
        do {
            if let t = module as? SpeechTranscriber {
                for try await r in t.results { handle(text: r.text, isFinal: r.isFinal) }
            } else if let t = module as? DictationTranscriber {
                for try await r in t.results { handle(text: r.text, isFinal: r.isFinal) }
            }
        } catch {
            emit(.error("results: \(error)"))
        }
    }

    let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream()
    let pump = StdinPump(cont: cont, outFormat: fmt, endpointMs: args.endpointMs) { endMs in
        // a pause after speech: finalize up to a little past where speech ended
        Task {
            do { try await analyzer.finalize(through: CMTime(value: Int64(endMs + args.padMs), timescale: 1000)) }
            catch { log("finalize: \(error)") }
        }
    }
    do {
        try await analyzer.start(inputSequence: stream)
    } catch {
        emit(.error("start failed: \(error)"))
        return 7
    }
    emit(.ready)

    let reader = Thread { pump.run() }
    reader.start()

    // wait for stdin to close (the pump finishes the stream), then flush finals
    while !reader.isFinished { try? await Task.sleep(nanoseconds: 50_000_000) }
    do {
        try await analyzer.finalizeAndFinishThroughEndOfInput()
    } catch {
        log("finish: \(error)")
    }
    _ = await results.result
    return 0
}

exit(await main())
