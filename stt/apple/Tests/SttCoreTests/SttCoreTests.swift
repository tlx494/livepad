import Testing
@testable import SttCore

@Test func parsesArguments() throws {
    let a = try Args.parse(["--locale", "en-AU", "--hints", "Reedmen, Meg Berry,,Gardener", "--module", "dictation", "--endpoint-ms", "500", "--pad-ms", "400"])
    #expect(a.locale == "en-AU")
    #expect(a.hints == ["Reedmen", "Meg Berry", "Gardener"])
    #expect(a.module == .dictation)
    #expect(a.endpointMs == 500)
    #expect(a.padMs == 400)
}

@Test func defaults() throws {
    let a = try Args.parse([])
    #expect(a.locale == "en-AU")
    #expect(a.hints.isEmpty)
    #expect(a.module == .speech)
    #expect(a.endpointMs == 0)
    #expect(a.padMs == 300)
    #expect(a.maxUtteranceMs == 0)
    #expect(a.probe == false)
}

@Test func rejectsUnknownFlag() {
    #expect(throws: ArgsError.self) { try Args.parse(["--nope"]) }
}

@Test func mergesRunsIntoWords() {
    let runs = [
        Run(text: "Make", t0: 0.10, t1: 0.30),
        Run(text: " the", t0: 0.30, t1: 0.42),
        Run(text: " Reed", t0: 0.42, t1: 0.70),
        Run(text: "men", t0: 0.70, t1: 0.95),
        Run(text: " taller.", t0: 1.0, t1: 1.4),
    ]
    let w = mergeWords(runs)
    #expect(w.map(\.w) == ["Make", "the", "Reedmen", "taller."])
    #expect(w[2].t0 == 420 && w[2].t1 == 950)
    #expect(w[0].t0 == 100)
}

@Test func runsWithSeveralWordsShareTheirSpan() {
    let w = mergeWords([Run(text: " big toothy", t0: 1.0, t1: 2.0)])
    #expect(w.map(\.w) == ["big", "toothy"])
    #expect(w[0].t0 == 1000 && w[0].t1 == 1500)
    #expect(w[1].t0 == 1500 && w[1].t1 == 2000)
}

@Test func runWithoutTimeTakesNeighbours() {
    let w = mergeWords([Run(text: "a", t0: 0.5, t1: 0.6), Run(text: ",", t0: nil, t1: nil), Run(text: " b", t0: 0.8, t1: 0.9)])
    #expect(w.map(\.w) == ["a,", "b"])
    #expect(w[0].t1 == 600)
}

@Test func encodesLines() {
    #expect(Line.ready.json == #"{"type":"ready"}"#)
    #expect(Line.partial("hi \"there\"").json == #"{"type":"partial","text":"hi \"there\""}"#)
    let f = Line.final("a b", [Word(w: "a", t0: 1, t1: 2), Word(w: "b", t0: 3, t1: 4)]).json
    #expect(f == #"{"type":"final","text":"a b","words":[{"w":"a","t0":1,"t1":2},{"w":"b","t0":3,"t1":4}]}"#)
}

@Test func endpointerFiresAfterSilenceFollowingSpeech() {
    var e = Endpointer(rate: 16000, silenceMs: 400)
    let loud = [Int16](repeating: 4000, count: 1600)   // 100 ms
    let quiet = [Int16](repeating: 0, count: 1600)
    #expect(e.feed(quiet) == nil)
    #expect(e.feed(loud) == nil)
    #expect(e.feed(loud) == nil)
    #expect(e.feed(quiet) == nil)
    #expect(e.feed(quiet) == nil)
    #expect(e.feed(quiet) == nil)
    // 400 ms of silence after speech that ended at 300 ms of stream
    let at = e.feed(quiet)
    #expect(at == 300)
    #expect(e.feed(quiet) == nil)   // fires once per utterance
    #expect(e.feed(loud) == nil)
}

@Test func endpointerSplitsLongTalkAtAShortPause() {
    var e = Endpointer(rate: 16000, silenceMs: 500, maxUtteranceMs: 3000, shortPauseMs: 200)
    let loud = [Int16](repeating: 4000, count: 1600)
    let quiet = [Int16](repeating: 0, count: 1600)
    var fired: [Int] = []
    // talk: 2.0 s loud, 0.3 s pause, then loud for 3 s (never 500 ms of silence)
    for _ in 0..<20 { if let f = e.feed(loud) { fired.append(f) } }
    for _ in 0..<3 { if let f = e.feed(quiet) { fired.append(f) } }
    for _ in 0..<30 { if let f = e.feed(loud) { fired.append(f) } }
    // once the utterance passes 3 s, it is cut at the 300 ms pause that ended speech at 2.0 s
    #expect(fired == [2000])
}
