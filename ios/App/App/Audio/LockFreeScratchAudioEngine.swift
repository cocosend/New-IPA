import AVFoundation
import Combine
import Foundation
import QuartzCore

// MARK: - Phase Synchronization Snapshot (Audio -> Metal)

/// Phase-locked audio-to-Metal synchronization reading derived from `AVAudioTime` and A2DP offset.
public struct AudioPhaseSyncSample: Equatable, Sendable {
    public let referenceAngle: Double
    public let playheadSample: Double
    public let instantAngularVelocity: Double
    public let rmsEnergy: Float
    public let outputLatencySeconds: Double
    public let bluetoothA2DPOffsetSeconds: Double
    public let isValid: Bool

    public static let invalid = AudioPhaseSyncSample(
        referenceAngle: 0.0,
        playheadSample: 0.0,
        instantAngularVelocity: 0.0,
        rmsEnergy: 0.0,
        outputLatencySeconds: 0.0,
        bluetoothA2DPOffsetSeconds: 0.0,
        isValid: false
    )
}

// MARK: - Lock-Free CoreAudio Dual-Deck Scratch Engine

/// Real-time dual-deck CoreAudio scratch engine backed by `AVAudioEngine` + `AVAudioSourceNode`
/// and the C11 `stdatomic` bridge (`LockFreeAudioBridge.h/.c`).
///
/// Architectural invariants:
/// - **Strictly lock-free render thread:** `AVAudioSourceNode` captures only raw C pointers
///   (`OpaquePointer`) and calls `artss_deck_render_frames(...)`
///   with zero locks, zero ARC traffic, zero heap allocations, and zero logging.
/// - **4-point Cubic Hermite interpolation + 64-sample cosine de-click ramp** in C11.
/// - **Phase sync with Metal:** `AVAudioTime.seconds(forHostTime:)` minus `outputLatency` & A2DP offset.
/// - **Idempotent route/interruption recovery:** survives 50+ rapid consecutive route changes cleanly.
public final class LockFreeScratchAudioEngine: ObservableObject, @unchecked Sendable {
    public static let shared = LockFreeScratchAudioEngine()

    /// Detects XCTest execution (`XCTestConfigurationFilePath` / `XCTestBundlePath`) so headless
    /// `macos-26` Simulator runs never block or SIGABRT on `coreaudiod` / `AudioConverterService` XPC,
    /// while physical iPhone and iPad hardware runs the full real-time `AVAudioSession` + `AVAudioEngine` graph.
    public static var isRunningUnderXCTest: Bool {
        let env = ProcessInfo.processInfo.environment
        return env["XCTestConfigurationFilePath"] != nil
            || env["XCTestBundlePath"] != nil
            || NSClassFromString("XCTestCase") != nil
    }

    public static let preferredSampleRate: Double = 48000.0
    public static let preferredIOBufferDurationSeconds: TimeInterval = 0.005
    public static let ultraLowLatencyIOBufferDurationSeconds: TimeInterval = 0.0029
    public static let maxBluetoothA2DPOffsetMs: Double = 350.0
    public static let bluetoothA2DPPresetMs: Double = 220.0
    private static let a2dpOffsetDefaultsKey = "artss.audio.bluetoothA2DPOffsetMs"
    private static let maxScratchFrames: Int = 4096

    private struct OwnedPcmBuffer {
        let left: UnsafeMutablePointer<Float>
        let right: UnsafeMutablePointer<Float>
        let frameCount: Int
        let sampleRate: Double

        func deallocate() {
            left.deallocate()
            right.deallocate()
        }
    }

    @Published public private(set) var isRunning: Bool = false
    @Published public private(set) var activeSampleRate: Double = 48000.0
    @Published public private(set) var activeIOBufferDuration: Double = 0.005
    @Published public private(set) var activeOutputLatency: Double = 0.006
    @Published public var bluetoothA2DPOffsetMs: Double {
        didSet {
            let clamped = min(max(bluetoothA2DPOffsetMs.isFinite ? bluetoothA2DPOffsetMs : 0.0, 0.0), Self.maxBluetoothA2DPOffsetMs)
            if clamped != bluetoothA2DPOffsetMs {
                bluetoothA2DPOffsetMs = clamped
                return
            }
            userDefaults.set(clamped, forKey: Self.a2dpOffsetDefaultsKey)
            syncSessionTimingToDecks()
        }
    }

    private let userDefaults: UserDefaults
    private let controlQueue = DispatchQueue(label: "com.artss.audio.control", qos: .userInitiated)
    private let fileLoadQueue = DispatchQueue(label: "com.artss.audio.fileLoader", qos: .utility)

    private lazy var audioEngine = AVAudioEngine()
    private var masterSourceNode: AVAudioSourceNode?

    private let deckAPtr: OpaquePointer
    private let deckBPtr: OpaquePointer

    // Pre-allocated zero-allocation scratch buffers used exclusively on the real-time render thread.
    private let scratchAL: UnsafeMutablePointer<Float>
    private let scratchAR: UnsafeMutablePointer<Float>
    private let scratchBL: UnsafeMutablePointer<Float>
    private let scratchBR: UnsafeMutablePointer<Float>

    // Retained PCM allocations owned by the control layer (never touched by audio thread after retirement).
    private var deckABuffers: [OwnedPcmBuffer] = []
    private var deckBBuffers: [OwnedPcmBuffer] = []
    private var notificationObservers: [NSObjectProtocol] = []
    private var isInterrupted: Bool = false
    private var isTornDown: Bool = false
    private var hasEverStarted: Bool = false
    private var _routeChangeReconfigurationCount: Int = 0

    // Safe audible launch defaults: Master=0.85, Faders=0.85, Crossfader=0.5 (center), Stemz=1.0
    private var masterVolume: Float = 0.85
    private var deckAFader: Float = 0.85
    private var deckBFader: Float = 0.85
    private var crossfaderGainA: Float = 1.0
    private var crossfaderGainB: Float = 1.0
    private var stemGainA: Float = 1.0
    private var stemGainB: Float = 1.0

    /// Deterministic count of completed `routeChangeNotification` reconfigurations (read safely via controlQueue).
    public var routeChangeReconfigurationCount: Int {
        controlQueue.sync { _routeChangeReconfigurationCount }
    }

    /// Synchronously drains pending control-queue operations (used by XCTest stress harnesses).
    public func waitForPendingControlOperations() {
        controlQueue.sync {}
    }

    public init(userDefaults: UserDefaults = .standard, autoStart: Bool = false) {
        self.userDefaults = userDefaults
        let savedOffset = userDefaults.double(forKey: Self.a2dpOffsetDefaultsKey)
        self.bluetoothA2DPOffsetMs = min(max(savedOffset.isFinite ? savedOffset : 0.0, 0.0), Self.maxBluetoothA2DPOffsetMs)

        let initialRate: Double = Self.preferredSampleRate
        guard let ptrA = artss_deck_create(initialRate),
              let ptrB = artss_deck_create(initialRate) else {
            fatalError("Failed to allocate lock-free audio deck bridge")
        }
        self.deckAPtr = ptrA
        self.deckBPtr = ptrB

        self.scratchAL = UnsafeMutablePointer<Float>.allocate(capacity: Self.maxScratchFrames)
        self.scratchAR = UnsafeMutablePointer<Float>.allocate(capacity: Self.maxScratchFrames)
        self.scratchBL = UnsafeMutablePointer<Float>.allocate(capacity: Self.maxScratchFrames)
        self.scratchBR = UnsafeMutablePointer<Float>.allocate(capacity: Self.maxScratchFrames)
        self.scratchAL.initialize(repeating: 0.0, count: Self.maxScratchFrames)
        self.scratchAR.initialize(repeating: 0.0, count: Self.maxScratchFrames)
        self.scratchBL.initialize(repeating: 0.0, count: Self.maxScratchFrames)
        self.scratchBR.initialize(repeating: 0.0, count: Self.maxScratchFrames)

        artss_v4_init_engine(Float(initialRate))
        artss_deck_set_eq_gains(ptrA, 1.0, 1.0, 1.0)
        artss_deck_set_eq_gains(ptrB, 1.0, 1.0, 1.0)
        artss_deck_set_tone_filter(ptrA, 0.0)
        artss_deck_set_tone_filter(ptrB, 0.0)

        installProceduralDemoLoop(for: .deckA, sampleRate: initialRate, harmonicShift: 0.0)
        installProceduralDemoLoop(for: .deckB, sampleRate: initialRate, harmonicShift: 1.0)
        syncSessionTimingToDecks()
        installNotifications()

        if autoStart {
            start()
        }
    }

    deinit {
        isTornDown = true
        for observer in notificationObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        notificationObservers.removeAll()
        if !Self.isRunningUnderXCTest && hasEverStarted {
            audioEngine.stop()
        }
        artss_deck_destroy(deckAPtr)
        artss_deck_destroy(deckBPtr)
        scratchAL.deallocate()
        scratchAR.deallocate()
        scratchBL.deallocate()
        scratchBR.deallocate()
        for buf in deckABuffers { buf.deallocate() }
        for buf in deckBBuffers { buf.deallocate() }
    }

    // MARK: - Engine Lifecycle & AVAudioSession Setup

    public func start() {
        controlQueue.async { [weak self] in
            guard let self = self else { return }
            self.hasEverStarted = true
            self.configureSessionAndStartInternal()
        }
    }

    public func stop() {
        controlQueue.async { [weak self] in
            guard let self = self else { return }
            if !Self.isRunningUnderXCTest && self.hasEverStarted {
                self.audioEngine.stop()
            }
            DispatchQueue.main.async {
                self.isRunning = false
            }
        }
    }

    /// Idempotent, thread-safe route/configuration recovery.
    /// Survives 50+ rapid consecutive `routeChangeNotification` bursts without crashes or leaks.
    public func handleRouteChange(_ notification: Notification) {
        controlQueue.async { [weak self] in
            guard let self = self, !self.isTornDown else { return }
            self._routeChangeReconfigurationCount += 1
            // On physical hardware, never hijack AVAudioSession or spin up AVAudioEngine if start() was never invoked.
            if !Self.isRunningUnderXCTest && !self.hasEverStarted {
                return
            }
            if let reasonRaw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
               let reason = AVAudioSession.RouteChangeReason(rawValue: reasonRaw),
               reason == .oldDeviceUnavailable {
                // Keep engine armed & clean on unplug while refreshing session latencies.
                self.reconfigureAndRestartEngineInternal()
                return
            }
            self.reconfigureAndRestartEngineInternal()
        }
    }

    public func reconfigureAndRestartEngine() {
        controlQueue.async { [weak self] in
            guard let self = self, !self.isTornDown else { return }
            if !Self.isRunningUnderXCTest && !self.hasEverStarted {
                return
            }
            self.reconfigureAndRestartEngineInternal()
        }
    }

    // MARK: - Lock-Free Physics Input Publishing (Zero Blocking)

    /// Publishes the latest 240 Hz physics snapshot lock-free into the real-time audio thread.
    public func publishPhysicsState(
        _ snapshot: JogPhysicsSnapshot,
        for deck: JogDeckSide,
        gain: Float = 1.0
    ) {
        let xfGain = (deck == .deckA) ? crossfaderGainA : crossfaderGainB
        let fader = (deck == .deckA) ? deckAFader : deckBFader
        let stem = (deck == .deckA) ? stemGainA : stemGainB
        let effectiveGain = min(max(gain * xfGain * fader * stem, 0.0), 1.5)
        let cmd = ArtssAudioInputCommand(
            targetRate: snapshot.effectivePlaybackRate,
            targetPlatterAngle: snapshot.platterAngle,
            gain: effectiveGain,
            isPlaying: snapshot.isPlaying ? 1 : 0,
            isScratching: snapshot.isScratching ? 1 : 0,
            isTouching: snapshot.isTouching ? 1 : 0
        )
        artss_deck_publish_command(deckPointer(for: deck), cmd)
    }

    /// Publishes an explicit rate/angle command directly (used by offline stress tests & cue jumps).
    public func publishDirectCommand(_ command: ArtssAudioInputCommand, for deck: JogDeckSide) {
        artss_deck_publish_command(deckPointer(for: deck), command)
    }

    public func setMasterVolume(_ volume: Float) {
        masterVolume = min(max(volume.isFinite ? volume : 0.85, 0.0), 1.5)
    }

    public func setDeckFader(_ fader: Float, for deck: JogDeckSide) {
        let clamped = min(max(fader.isFinite ? fader : 0.85, 0.0), 1.5)
        if deck == .deckA {
            deckAFader = clamped
        } else {
            deckBFader = clamped
        }
    }

    public func setStemGains(drums: Float, harmonic: Float, vocals: Float, for deck: JogDeckSide) {
        let d = min(max(drums.isFinite ? drums : 1.0, 0.0), 1.5)
        let h = min(max(harmonic.isFinite ? harmonic : 1.0, 0.0), 1.5)
        let v = min(max(vocals.isFinite ? vocals : 1.0, 0.0), 1.5)
        let combined = min(max((d + h + v) / 3.0, 0.0), 1.5)
        if deck == .deckA {
            stemGainA = combined
        } else {
            stemGainB = combined
        }
    }

    /// Atomically requests a playhead seek with automatic 64-sample cosine de-click crossfade.
    public func requestSeek(samplePosition: Double, for deck: JogDeckSide) {
        artss_deck_request_seek(deckPointer(for: deck), samplePosition)
    }

    /// Reads the current lock-free playhead sample position for Hot Cue capture & Auto Loop anchoring.
    public func currentPlayheadSample(for deck: JogDeckSide) -> Double {
        var telemetry = ArtssAudioDeckTelemetry()
        guard artss_deck_read_telemetry(deckPointer(for: deck), &telemetry),
              telemetry.playheadSample.isFinite else {
            return 0.0
        }
        return telemetry.playheadSample
    }

    /// Reads the active source PCM sample rate for sample-accurate beat length conversion.
    public func currentBufferSampleRate(for deck: JogDeckSide) -> Double {
        var telemetry = ArtssAudioDeckTelemetry()
        guard artss_deck_read_telemetry(deckPointer(for: deck), &telemetry),
              telemetry.bufferSampleRate > 8000.0 else {
            return max(activeSampleRate, 48000.0)
        }
        return telemetry.bufferSampleRate
    }

    /// Atomically engages or disengages a seamless Auto Loop on the target deck.
    public func setLoop(enabled: Bool, startSample: Double, lengthSamples: Double, for deck: JogDeckSide) {
        artss_deck_set_loop(deckPointer(for: deck), enabled, startSample, lengthSamples)
    }

    /// Atomically jumps playhead forward or backward by `deltaSamples` with a 64-sample de-click ramp.
    public func jumpSamples(_ deltaSamples: Double, for deck: JogDeckSide) {
        artss_deck_jump_samples(deckPointer(for: deck), deltaSamples)
    }

    /// Atomically updates the bipolar deck tone filter (`-1.0` = LPF, `0.0` = bypass, `+1.0` = HPF).
    public func setToneFilter(_ normalized: Float, for deck: JogDeckSide) {
        let clamped = min(max(normalized.isFinite ? normalized : 0.0, -1.0), 1.0)
        artss_deck_set_tone_filter(deckPointer(for: deck), clamped)
    }

    /// Atomically updates 3-band DJ EQ gains (`[0.0, 2.0]`, unity `1.0`).
    public func setEQGains(low: Float, mid: Float, high: Float, for deck: JogDeckSide) {
        artss_deck_set_eq_gains(deckPointer(for: deck), low, mid, high)
    }

    /// Updates club crossfader curve (`0.0` = full Deck A, `0.5` = 1.0/1.0 unity both, `1.0` = full Deck B).
    public func setCrossfaderPosition(_ position: Float) {
        let x = min(max(position.isFinite ? position : 0.5, 0.0), 1.0)
        crossfaderGainA = min(1.0, (1.0 - x) * 2.0)
        crossfaderGainB = min(1.0, x * 2.0)
    }

    // MARK: - Phase Synchronization & Zero-Allocation Metal Telemetry

    /// Computes phase-synchronized turntable angle at `targetPresentationTimestamp` using
    /// `AVAudioTime.seconds(forHostTime:)`, hardware `outputLatency`, and user `bluetoothA2DPOffsetMs`.
    public func audioSynchronizedAngle(
        for deck: JogDeckSide,
        targetPresentationTimestamp: CFTimeInterval
    ) -> AudioPhaseSyncSample {
        let ptr = deckPointer(for: deck)
        var telemetry = ArtssAudioDeckTelemetry()
        guard artss_deck_read_telemetry(ptr, &telemetry),
              telemetry.bufferSampleRate > 0.0 else {
            return .invalid
        }

        let timing = artss_deck_get_session_timing(ptr)
        let anchorSeconds: Double
        if telemetry.hostTimeAnchor > 0 {
            anchorSeconds = AVAudioTime.seconds(forHostTime: telemetry.hostTimeAnchor)
        } else {
            anchorSeconds = targetPresentationTimestamp
        }

        let dtRaw = (targetPresentationTimestamp - timing.outputLatency - timing.bluetoothA2DPOffsetSeconds) - anchorSeconds
        let clampedDt = min(max(dtRaw.isFinite ? dtRaw : 0.0, -0.4), 0.4)

        let baseAngle = (telemetry.playheadSample / telemetry.bufferSampleRate) * JogPhysicsEngine.omega0
        let predictedAngle = baseAngle + telemetry.instantAngularVelocity * clampedDt

        return AudioPhaseSyncSample(
            referenceAngle: predictedAngle.isFinite ? predictedAngle : 0.0,
            playheadSample: telemetry.playheadSample,
            instantAngularVelocity: telemetry.instantAngularVelocity,
            rmsEnergy: telemetry.rmsEnergy,
            outputLatencySeconds: timing.outputLatency,
            bluetoothA2DPOffsetSeconds: timing.bluetoothA2DPOffsetSeconds,
            isValid: true
        )
    }

    /// Copies the latest 64-sample audio waveform envelope directly into a pre-allocated Metal buffer pointer
    /// with zero heap allocations.
    @discardableResult
    public func copyWaveformRing(
        for deck: JogDeckSide,
        into destination: UnsafeMutablePointer<Float>
    ) -> Bool {
        let ptr = deckPointer(for: deck)
        var telemetry = ArtssAudioDeckTelemetry()
        guard artss_deck_read_telemetry(ptr, &telemetry) else {
            return false
        }
        withUnsafePointer(to: telemetry.waveformRing) { tuplePtr in
            tuplePtr.withMemoryRebound(to: Float.self, capacity: Int(ARTSS_WAVEFORM_RING_COUNT)) { floatPtr in
                destination.update(from: floatPtr, count: Int(ARTSS_WAVEFORM_RING_COUNT))
            }
        }
        return true
    }

    // MARK: - Background Track Loading (Atomic Swap, Zero Audio-Thread Stalls)

    /// Loads a real audio file (`WAV`, `MP3`, `M4A`, `AAC`, `FLAC`, `AIFF`) off the main/audio threads,
    /// copies security-scoped external URLs into `Documents/Tracks/`, decodes to stereo Float32 PCM,
    /// and atomically publishes the buffer to the target deck.
    public func loadAudioFile(
        url: URL,
        for deck: JogDeckSide,
        completion: ((Result<Int, Error>) -> Void)? = nil
    ) {
        fileLoadQueue.async { [weak self] in
            guard let self = self else { return }
            let didAccess = url.startAccessingSecurityScopedResource()
            defer {
                if didAccess {
                    url.stopAccessingSecurityScopedResource()
                }
            }
            do {
                let readableURL = try Self.copyIntoSandboxTracksIfNeeded(sourceURL: url)
                let file = try AVAudioFile(forReading: readableURL)
                let frameLength = Int(file.length)
                guard frameLength >= 4 else {
                    throw NSError(domain: "ARTSS.Audio", code: -1, userInfo: [NSLocalizedDescriptionKey: "Audio file too short"])
                }
                let processingFormat = file.processingFormat
                let sampleRate = processingFormat.sampleRate > 0 ? processingFormat.sampleRate : Self.preferredSampleRate
                guard let pcm = AVAudioPCMBuffer(
                    pcmFormat: processingFormat,
                    frameCapacity: AVAudioFrameCount(frameLength)
                ) else {
                    throw NSError(domain: "ARTSS.Audio", code: -2, userInfo: [NSLocalizedDescriptionKey: "Unable to allocate PCM buffer"])
                }
                try file.read(into: pcm)
                let actualFrames = Int(pcm.frameLength)
                guard actualFrames >= 4, let channelData = pcm.floatChannelData else {
                    throw NSError(domain: "ARTSS.Audio", code: -3, userInfo: [NSLocalizedDescriptionKey: "No readable PCM frames"])
                }

                let leftPtr = UnsafeMutablePointer<Float>.allocate(capacity: actualFrames)
                let rightPtr = UnsafeMutablePointer<Float>.allocate(capacity: actualFrames)
                leftPtr.initialize(from: channelData[0], count: actualFrames)
                if processingFormat.channelCount >= 2 {
                    rightPtr.initialize(from: channelData[1], count: actualFrames)
                } else {
                    rightPtr.initialize(from: channelData[0], count: actualFrames)
                }

                let owned = OwnedPcmBuffer(
                    left: leftPtr,
                    right: rightPtr,
                    frameCount: actualFrames,
                    sampleRate: sampleRate
                )

                self.controlQueue.async { [weak self] in
                    guard let self = self else {
                        owned.deallocate()
                        return
                    }
                    self.installOwnedBuffer(owned, for: deck)
                    self.requestSeek(samplePosition: 0.0, for: deck)
                    DispatchQueue.main.async {
                        completion?(.success(actualFrames))
                    }
                }
            } catch {
                DispatchQueue.main.async {
                    completion?(.failure(error))
                }
            }
        }
    }

    /// Copies a security-scoped external URL into `Documents/Tracks/` so permission errors never block playback.
    public static func copyIntoSandboxTracksIfNeeded(sourceURL: URL) throws -> URL {
        let fm = FileManager.default
        guard let docsURL = fm.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return sourceURL
        }
        let tracksDir = docsURL.appendingPathComponent("Tracks", isDirectory: true)
        if !fm.fileExists(atPath: tracksDir.path) {
            try fm.createDirectory(at: tracksDir, withIntermediateDirectories: true)
        }
        if sourceURL.standardizedFileURL.path.hasPrefix(tracksDir.standardizedFileURL.path) {
            return sourceURL
        }
        let destURL = tracksDir.appendingPathComponent(sourceURL.lastPathComponent)
        if fm.fileExists(atPath: destURL.path) {
            try fm.removeItem(at: destURL)
        }
        try fm.copyItem(at: sourceURL, to: destURL)
        return destURL
    }

    // MARK: - Synchronous Offline Render Hook (Stage 6 & P0-Block 01 Stress Tests)

    /// Deterministic synchronous render entry point invoking the exact same C11 real-time DSP kernel.
    public func renderOfflineTestFrames(
        deck: JogDeckSide,
        frameCount: Int,
        hostTimeAnchor: UInt64 = 0,
        outLeft: UnsafeMutablePointer<Float>,
        outRight: UnsafeMutablePointer<Float>
    ) {
        guard frameCount > 0 else { return }
        artss_deck_render_frames(
            deckPointer(for: deck),
            UInt32(frameCount),
            hostTimeAnchor,
            outLeft,
            outRight
        )
    }

    /// Deterministic synchronous master render entry point invoking Deck A + Deck B -> C++20 `CoreEngineCPP` mixer & brickwall limiter.
    public func renderOfflineMasterMix(
        frameCount: Int,
        hostTimeAnchor: UInt64 = 0,
        outLeft: UnsafeMutablePointer<Float>,
        outRight: UnsafeMutablePointer<Float>
    ) {
        guard frameCount > 0 else { return }
        var offset = 0
        while offset < frameCount {
            let chunk = min(frameCount - offset, Self.maxScratchFrames)
            artss_deck_render_frames(deckAPtr, UInt32(chunk), hostTimeAnchor, scratchAL, scratchAR)
            artss_deck_render_frames(deckBPtr, UInt32(chunk), hostTimeAnchor, scratchBL, scratchBR)
            artss_v4_render_master_mix(
                scratchAL, scratchAR, 1.0,
                scratchBL, scratchBR, 1.0,
                outLeft.advanced(by: offset),
                outRight.advanced(by: offset),
                UInt32(chunk),
                masterVolume,
                0.0
            )
            offset += chunk
        }
    }

    // MARK: - Private Session & Graph Construction

    private func deckPointer(for deck: JogDeckSide) -> OpaquePointer {
        deck == .deckA ? deckAPtr : deckBPtr
    }

    private func configureSessionAndStartInternal() {
        guard !isTornDown, !isInterrupted else { return }

        if Self.isRunningUnderXCTest {
            let headlessSampleRate: Double = Self.preferredSampleRate
            let headlessIODuration: Double = Self.preferredIOBufferDurationSeconds
            let headlessLatency: Double = 0.006
            let headlessTiming = ArtssAudioSessionTiming(
                outputSampleRate: headlessSampleRate,
                ioBufferDuration: headlessIODuration,
                outputLatency: headlessLatency,
                bluetoothA2DPOffsetSeconds: bluetoothA2DPOffsetMs / 1000.0
            )
            artss_deck_set_session_timing(deckAPtr, headlessTiming)
            artss_deck_set_session_timing(deckBPtr, headlessTiming)
            artss_v4_init_engine(Float(headlessSampleRate))

            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.activeSampleRate = headlessSampleRate
                self.activeIOBufferDuration = headlessIODuration
                self.activeOutputLatency = headlessLatency
                self.isRunning = false
            }
            return
        }

        let session = AVAudioSession.sharedInstance()
        do {
            // Dedicated club playback route (plays even with hardware mute switch ON); Bluetooth A2DP compatible.
            try session.setCategory(.playback, mode: .default, options: [.allowBluetoothA2DP])
            try session.setPreferredSampleRate(Self.preferredSampleRate)
            try session.setPreferredIOBufferDuration(Self.preferredIOBufferDurationSeconds)
            try session.setActive(true)
        } catch {
            // Continue gracefully in simulator/headless environments where hardware session may fail.
        }

        let hwSampleRate = session.sampleRate > 8000.0 ? session.sampleRate : Self.preferredSampleRate
        let ioDuration = session.ioBufferDuration > 0.0 ? session.ioBufferDuration : Self.preferredIOBufferDurationSeconds
        let outLatency = max(session.outputLatency, 0.0)

        let timing = ArtssAudioSessionTiming(
            outputSampleRate: hwSampleRate,
            ioBufferDuration: ioDuration,
            outputLatency: outLatency,
            bluetoothA2DPOffsetSeconds: bluetoothA2DPOffsetMs / 1000.0
        )
        artss_deck_set_session_timing(deckAPtr, timing)
        artss_deck_set_session_timing(deckBPtr, timing)
        artss_v4_init_engine(Float(hwSampleRate))

        rebuildAudioGraphInternal(sampleRate: hwSampleRate)

        var started = false
        do {
            audioEngine.mainMixerNode.outputVolume = 1.0
            audioEngine.prepare()
            try audioEngine.start()
            started = true
        } catch {
            started = false
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.activeSampleRate = hwSampleRate
            self.activeIOBufferDuration = ioDuration
            self.activeOutputLatency = outLatency
            self.isRunning = started
        }
    }

    private func reconfigureAndRestartEngineInternal() {
        guard !isTornDown else { return }
        if !Self.isRunningUnderXCTest {
            if audioEngine.isRunning {
                audioEngine.stop()
            }
            audioEngine.reset()
        }
        configureSessionAndStartInternal()
    }

    private func rebuildAudioGraphInternal(sampleRate: Double) {
        if let oldMaster = masterSourceNode {
            audioEngine.detach(oldMaster)
            masterSourceNode = nil
        }

        guard let format = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: sampleRate,
            channels: 2,
            interleaved: false
        ) else {
            return
        }

        let nodeMaster = makeLockFreeSourceNode(format: format)
        audioEngine.attach(nodeMaster)
        audioEngine.connect(nodeMaster, to: audioEngine.mainMixerNode, format: format)
        masterSourceNode = nodeMaster
    }

    /// Creates a master `AVAudioSourceNode` whose real-time render block captures ONLY raw C pointers.
    /// Zero Swift object captures, zero ARC operations, zero locks, zero heap allocations.
    private func makeLockFreeSourceNode(format: AVAudioFormat) -> AVAudioSourceNode {
        let rawDeckA = deckAPtr
        let rawDeckB = deckBPtr
        let tmpAL = scratchAL
        let tmpAR = scratchAR
        let tmpBL = scratchBL
        let tmpBR = scratchBR
        let maxChunk = Self.maxScratchFrames
        let masterGain = masterVolume

        return AVAudioSourceNode(format: format) { _, timestamp, frameCount, audioBufferList -> OSStatus in
            let abl = UnsafeMutableAudioBufferListPointer(audioBufferList)
            guard abl.count >= 2,
                  let leftData = abl[0].mData?.assumingMemoryBound(to: Float.self),
                  let rightData = abl[1].mData?.assumingMemoryBound(to: Float.self) else {
                return noErr
            }
            let total = Int(frameCount)
            var offset = 0
            let hostTime = timestamp.pointee.mHostTime
            while offset < total {
                let chunk = min(total - offset, maxChunk)
                artss_deck_render_frames(rawDeckA, UInt32(chunk), hostTime, tmpAL, tmpAR)
                artss_deck_render_frames(rawDeckB, UInt32(chunk), hostTime, tmpBL, tmpBR)
                artss_v4_render_master_mix(
                    tmpAL, tmpAR, 1.0,
                    tmpBL, tmpBR, 1.0,
                    leftData.advanced(by: offset),
                    rightData.advanced(by: offset),
                    UInt32(chunk),
                    masterGain,
                    0.0
                )
                offset += chunk
            }
            return noErr
        }
    }

    private func syncSessionTimingToDecks() {
        let btSeconds = bluetoothA2DPOffsetMs / 1000.0
        for ptr in [deckAPtr, deckBPtr] {
            var timing = artss_deck_get_session_timing(ptr)
            timing.bluetoothA2DPOffsetSeconds = btSeconds
            artss_deck_set_session_timing(ptr, timing)
        }
    }

    private func installOwnedBuffer(_ buffer: OwnedPcmBuffer, for deck: JogDeckSide) {
        var retiredLeft: UnsafePointer<Float>?
        var retiredRight: UnsafePointer<Float>?
        artss_deck_install_buffer(
            deckPointer(for: deck),
            buffer.left,
            buffer.right,
            UInt32(buffer.frameCount),
            buffer.sampleRate,
            &retiredLeft,
            &retiredRight
        )

        switch deck {
        case .deckA:
            deckABuffers.append(buffer)
            if deckABuffers.count > 3 {
                let oldest = deckABuffers.removeFirst()
                oldest.deallocate()
            }
        case .deckB:
            deckBBuffers.append(buffer)
            if deckBBuffers.count > 3 {
                let oldest = deckBBuffers.removeFirst()
                oldest.deallocate()
            }
        }
    }

    /// Generates two crisp, musical, beat-gridded 4-bar built-in demo tracks (-1.5 dBFS peak, 0 NaN):
    /// - Deck A: 128 BPM Tech House (Drums + Rolling Sub/Chords + Vocal/Synth Hook)
    /// - Deck B: 130 BPM Peak Techno (Drums + Rumble/Acid Bass + Resonant Synth Lead)
    private func installProceduralDemoLoop(for deck: JogDeckSide, sampleRate: Double, harmonicShift: Double) {
        let isTechno = (deck == .deckB) || (harmonicShift > 0.5)
        let bpm = isTechno ? 130.0 : 128.0
        let beatsPerBar = 4.0
        let bars = 4.0
        let durationSeconds = (bars * beatsPerBar * 60.0) / bpm
        let frameCount = max(Int(round(durationSeconds * sampleRate)), 4096)

        let left = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        let right = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)

        let beatSec = 60.0 / bpm
        let stepSec = beatSec / 4.0 // 16th-note grid
        let targetPeak: Double = pow(10.0, -1.5 / 20.0) // -1.5 dBFS ≈ 0.8414
        let bassRootHz = isTechno ? 43.654 : 55.0 // F1 Peak Techno vs A1 Tech House
        let stabRootHz = isTechno ? 174.614 : 220.0 // F3 vs A3

        var maxAbs: Double = 1e-6
        var rngState: UInt32 = isTechno ? 0x6D2B79F5 : 0xA511E9B3
        var prevNoise: Double = 0.0

        for i in 0..<frameCount {
            let t = Double(i) / sampleRate
            let beatPos = t / beatSec
            let beatIdx = Int(floor(beatPos))
            let beatFrac = beatPos - Double(beatIdx)
            let beatTime = beatFrac * beatSec

            let stepIndex = Int(floor(t / stepSec))
            let stepTime = t - Double(stepIndex) * stepSec

            // --- Layer 1: Drums (Kick + Clap/Snare + Crisp Hi-Hats) ---
            let kickStartHz = isTechno ? 165.0 : 148.0
            let kickEndHz = isTechno ? 44.0 : 48.0
            let kickDecay = isTechno ? 9.5 : 11.5
            let kickEnv = exp(-beatTime * kickDecay)
            let kickPhase = 2.0 * Double.pi * (kickEndHz * beatTime + ((kickStartHz - kickEndHz) / 32.0) * (1.0 - exp(-32.0 * beatTime)))
            let kick = sin(kickPhase) * kickEnv * 0.68

            rngState = rngState &* 1664525 &+ 1013904223
            let white = (Double(rngState & 0xFFFF) / 32767.5) - 1.0
            let hpNoise = white - prevNoise * 0.65
            prevNoise = white

            let isBackbeatClap = (beatIdx % 2 == 1) && (beatTime < 0.14)
            let clapEnv = isBackbeatClap ? exp(-beatTime * 28.0) : 0.0
            let clap = (hpNoise * 0.7 + sin(2.0 * Double.pi * 195.0 * beatTime) * 0.3) * clapEnv * 0.34

            let isOffbeatHat = (stepIndex % 4 == 2)
            let hatEnv = isOffbeatHat ? exp(-stepTime * (isTechno ? 34.0 : 42.0)) : exp(-stepTime * 85.0) * 0.28
            let hat = hpNoise * hatEnv * 0.26

            // --- Layer 2: Bass & Chords ---
            let bassNoteMul: Double
            if isTechno {
                bassNoteMul = (stepIndex % 16 == 14) ? 1.1892 : ((stepIndex % 8 == 5) ? 1.05946 : 1.0)
            } else {
                bassNoteMul = (stepIndex % 16 == 12 || stepIndex % 16 == 14) ? 1.1892 : ((stepIndex % 16 == 10) ? 1.3348 : 1.0)
            }
            let bassFreq = bassRootHz * bassNoteMul
            let bassEnv = exp(-stepTime * (isTechno ? 6.0 : 7.2)) * ((stepIndex % 2 == 1) ? 0.56 : 0.30)
            let bass = (sin(2.0 * Double.pi * bassFreq * t) + 0.38 * sin(4.0 * Double.pi * bassFreq * t)) * bassEnv

            let isStab = isTechno ? (stepIndex % 8 == 2 || stepIndex % 8 == 6) : (stepIndex % 8 == 0 || stepIndex % 8 == 3 || stepIndex % 8 == 6)
            let stabEnv = isStab ? exp(-stepTime * 14.0) : 0.0
            let chordL = (sin(2.0 * Double.pi * stabRootHz * t) + 0.55 * sin(2.0 * Double.pi * stabRootHz * 1.498 * t)) * stabEnv * 0.22
            let chordR = (sin(2.0 * Double.pi * stabRootHz * 1.189 * t) + 0.55 * sin(2.0 * Double.pi * stabRootHz * 2.0 * t)) * stabEnv * 0.22

            // --- Layer 3: Vocal / Synth Lead Hook ---
            let leadStep = stepIndex % 16
            let leadActive = isTechno ? (leadStep == 3 || leadStep == 7 || leadStep == 11 || leadStep == 15) : (leadStep == 4 || leadStep == 6 || leadStep == 12)
            let leadMul = (leadStep >= 11) ? 1.498 : (leadStep >= 6 ? 1.189 : 1.0)
            let leadHz = stabRootHz * 2.0 * leadMul
            let leadEnv = leadActive ? exp(-stepTime * 11.0) : 0.0
            let leadSignal = (sin(2.0 * Double.pi * leadHz * t) + 0.45 * sin(2.0 * Double.pi * leadHz * 2.0 * t)) * leadEnv * 0.20

            let drums = kick + clap + hat
            let sampleL = drums + bass + chordL + leadSignal * 0.92
            let sampleR = drums + bass + chordR + leadSignal * 1.08

            let safeL = sampleL.isFinite ? sampleL : 0.0
            let safeR = sampleR.isFinite ? sampleR : 0.0
            maxAbs = max(maxAbs, max(abs(safeL), abs(safeR)))

            left[i] = Float(safeL)
            right[i] = Float(safeR)
        }

        let normGain = Float(targetPeak / maxAbs)
        for i in 0..<frameCount {
            left[i] = min(max(left[i] * normGain, -1.0), 1.0)
            right[i] = min(max(right[i] * normGain, -1.0), 1.0)
        }

        let owned = OwnedPcmBuffer(
            left: left,
            right: right,
            frameCount: frameCount,
            sampleRate: sampleRate
        )
        installOwnedBuffer(owned, for: deck)
    }

    private func installNotifications() {
        let center = NotificationCenter.default

        let routeObs = center.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: nil,
            queue: nil
        ) { [weak self] note in
            self?.handleRouteChange(note)
        }

        let interruptObs = center.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: nil
        ) { [weak self] note in
            self?.handleInterruption(note)
        }

        let configObs = center.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.reconfigureAndRestartEngine()
        }

        notificationObservers = [routeObs, interruptObs, configObs]
    }

    private func handleInterruption(_ notification: Notification) {
        controlQueue.async { [weak self] in
            guard let self = self, !self.isTornDown else { return }
            guard let typeRaw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else {
                return
            }

            switch type {
            case .began:
                self.isInterrupted = true
                if self.audioEngine.isRunning {
                    self.audioEngine.pause()
                }
                DispatchQueue.main.async {
                    self.isRunning = false
                }

            case .ended:
                self.isInterrupted = false
                if !Self.isRunningUnderXCTest && !self.hasEverStarted {
                    return
                }
                self.reconfigureAndRestartEngineInternal()

            @unknown default:
                break
            }
        }
    }
}
