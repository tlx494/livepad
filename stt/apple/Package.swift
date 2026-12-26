// swift-tools-version: 6.2
// livepad-stt: on-device speech-to-text sidecar for the LivePad server.
// Raw 16 kHz mono PCM16 on stdin, JSON lines on stdout (see README.md).
import PackageDescription

let package = Package(
    name: "livepad-stt",
    platforms: [.macOS("26.0")],
    targets: [
        .target(name: "SttCore", path: "Sources/SttCore"),
        .executableTarget(name: "livepad-stt", dependencies: ["SttCore"], path: "Sources/livepad-stt"),
        .testTarget(name: "SttCoreTests", dependencies: ["SttCore"], path: "Tests/SttCoreTests"),
    ],
    swiftLanguageModes: [.v5]
)
