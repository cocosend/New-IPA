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

    public static let preferredIOBufferDurationSeconds: TimeInterval = 0.0029
    public static let maxBluetoothA2DPOffsetMs: Double = 350.0
    public static let bluetoothA2DPPresetMs: Double = 220.0
    private static let a2dpOffsetDefaultsKey = "artss.audio.bluetoothA2DPOffsetMs"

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
    @Published public private(set) var activeIOBufferDuration: Double = 0.0029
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
    private var deckASourceNode: AVAudioSourceNode?
    private var deckBSourceNode: AVAudioSourceNode?

    private let deckAPtr: OpaquePointer
    private let deckBPtr: OpaquePointer

    // Retained PCM allocations owned by the control layer (never touched by audio thread after retirement).
    private var deckABuffers: [OwnedPcmBuffer] = []
    private var deckBBuffers: [OwnedPcmBuffer] = []
    private var notificationObservers: [NSObjectProtocol] = []
    private var isInterrupted: Bool = false
    private var isTornDown: Bool = false
    private var hasEverStarted: Bool = false
    private var _routeChangeReconfigurationCount: Int = 0
    private var crossfaderGainA: Float = 1.0
    private var crossfaderGainB: Float = 1.0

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

        let initialRate: Double = 48000.0
        guard let ptrA = artss_deck_create(initialRate),
              let ptrB = artss_deck_create(initialRate) else {
            fatalError("Failed to allocate lock-free audio deck bridge")
        }
        self.deckAPtr = ptrA
        self.deckBPtr = ptrB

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
        let effectiveGain = min(max(gain * xfGain, 0.0), 1.5)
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

    /// Loads a real audio file (`WAV`, `AIFF`, `FLAC`, `M4A`, `MP3`) off the main/audio threads
    /// and atomically publishes its stereo Float32 buffers to the target deck.
    public func loadAudioFile(
        url: URL,
        for deck: JogDeckSide,
        completion: ((Result<Int, Error>) -> Void)? = nil
    ) {
        fileLoadQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let file = try AVAudioFile(forReading: url)
                let frameLength = Int(file.length)
                guard frameLength >= 4 else {
                    throw NSError(domain: "ARTSS.Audio", code: -1, userInfo: [NSLocalizedDescriptionKey: "Audio file too short"])
                }
                let sampleRate = file.processingFormat.sampleRate > 0 ? file.processingFormat.sampleRate : 48000.0
                guard let format = AVAudioFormat(
                    commonFormat: .pcmFormatFloat32,
                    sampleRate: sampleRate,
                    channels: 2,
                    interleaved: false
                ), let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frameLength)) else {
                    throw NSError(domain: "ARTSS.Audio", code: -2, userInfo: [NSLocalizedDescriptionKey: "Unable to allocate stereo PCM buffer"])
                }
                try file.read(into: pcm)
                let actualFrames = Int(pcm.frameLength)
                guard actualFrames >= 4, let channelData = pcm.floatChannelData else {
                    throw NSError(domain: "ARTSS.Audio", code: -3, userInfo: [NSLocalizedDescriptionKey: "No readable PCM frames"])
                }

                let leftPtr = UnsafeMutablePointer<Float>.allocate(capacity: actualFrames)
                let rightPtr = UnsafeMutablePointer<Float>.allocate(capacity: actualFrames)
                leftPtr.initialize(from: channelData[0], count: actualFrames)
                if pcm.format.channelCount >= 2 {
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

    // MARK: - Synchronous Offline Render Hook (Stage 6 Stress Tests)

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

    // MARK: - Private Session & Graph Construction

    private func deckPointer(for deck: JogDeckSide) -> OpaquePointer {
        deck == .deckA ? deckAPtr : deckBPtr
    }

    private func configureSessionAndStartInternal() {
        guard !isTornDown, !isInterrupted else { return }

        if Self.isRunningUnderXCTest {
            let headlessSampleRate: Double = 48000.0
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
            // Dedicated club playback route (NO .mixWithOthers); Bluetooth A2DP compatible.
            try session.setCategory(.playback, mode: .default, options: [.allowBluetoothA2DP])
            try session.setPreferredIOBufferDuration(Self.preferredIOBufferDurationSeconds)
            try session.setActive(true)
        } catch {
            // Continue gracefully in simulator/headless environments where hardware session may fail.
        }

        let hwSampleRate = session.sampleRate > 8000.0 ? session.sampleRate : 48000.0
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

        rebuildAudioGraphInternal(sampleRate: hwSampleRate)

        var started = false
        do {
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
        if let oldA = deckASourceNode {
            audioEngine.detach(oldA)
            deckASourceNode = nil
        }
        if let oldB = deckBSourceNode {
            audioEngine.detach(oldB)
            deckBSourceNode = nil
        }

        guard let format = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: sampleRate,
            channels: 2,
            interleaved: false
        ) else {
            return
        }

        let nodeA = makeLockFreeSourceNode(format: format, deckPtr: deckAPtr)
        let nodeB = makeLockFreeSourceNode(format: format, deckPtr: deckBPtr)

        audioEngine.attach(nodeA)
        audioEngine.attach(nodeB)
        audioEngine.connect(nodeA, to: audioEngine.mainMixerNode, format: format)
        audioEngine.connect(nodeB, to: audioEngine.mainMixerNode, format: format)

        deckASourceNode = nodeA
        deckBSourceNode = nodeB
    }

    /// Creates an `AVAudioSourceNode` whose real-time render block captures ONLY a raw C pointer.
    /// Zero Swift object captures, zero ARC operations, zero locks, zero heap allocations.
    private func makeLockFreeSourceNode(
        format: AVAudioFormat,
        deckPtr: OpaquePointer
    ) -> AVAudioSourceNode {
        let rawDeck = deckPtr
        return AVAudioSourceNode(format: format) { _, timestamp, frameCount, audioBufferList -> OSStatus in
            let abl = UnsafeMutableAudioBufferListPointer(audioBufferList)
            guard abl.count >= 2,
                  let leftData = abl[0].mData?.assumingMemoryBound(to: Float.self),
                  let rightData = abl[1].mData?.assumingMemoryBound(to: Float.self) else {
                return noErr
            }
            artss_deck_render_frames(rawDeck, frameCount, timestamp.pointee.mHostTime, leftData, rightData)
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

    /// Generates a clean 4-bar 128 BPM stereo studio scratch loop (-1.5 dBFS peak, 0 NaN)
    /// directly into pre-allocated PCM buffers so live scratch & backspin sound crisp out-of-the-box.
    private func installProceduralDemoLoop(for deck: JogDeckSide, sampleRate: Double, harmonicShift: Double) {
        let bpm = 128.0
        let beatsPerBar = 4.0
        let bars = 4.0
        let durationSeconds = (bars * beatsPerBar * 60.0) / bpm // 7.500 s exact
        let frameCount = max(Int(round(durationSeconds * sampleRate)), 4096)

        let left = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        let right = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)

        let beatSec = 60.0 / bpm
        let stepSec = beatSec / 4.0 // 16th-note grid
        let targetPeak: Double = pow(10.0, -1.5 / 20.0) // -1.5 dBFS ≈ 0.8414
        let bassRootHz = harmonicShift > 0.5 ? 65.406 : 55.0 // C2 for Deck B, A1 for Deck A
        let stabRootHz = harmonicShift > 0.5 ? 261.626 : 220.0

        var maxAbs: Double = 1e-6
        var rngState: UInt32 = harmonicShift > 0.5 ? 0x6D2B79F5 : 0xA511E9B3

        for i in 0..<frameCount {
            let t = Double(i) / sampleRate
            let beatPos = t / beatSec
            let beatFrac = beatPos - floor(beatPos)
            let beatTime = beatFrac * beatSec

            let stepIndex = Int(floor(t / stepSec))
            let stepTime = t - Double(stepIndex) * stepSec

            // 1. Club four-on-the-floor kick (fast pitch sweep 148 Hz -> 48 Hz)
            let kickEnv = exp(-beatTime * 11.5)
            let kickPhase = 2.0 * Double.pi * (48.0 * beatTime + (100.0 / 32.0) * (1.0 - exp(-32.0 * beatTime)))
            let kick = sin(kickPhase) * kickEnv * 0.72

            // 2. Crisp off-beat hi-hat / scratch transient for clear scratch articulation
            rngState = rngState &* 1664525 &+ 1013904223
            let white = (Double(rngState & 0xFFFF) / 32767.5) - 1.0
            let isOffbeatHat = (stepIndex % 4 == 2)
            let hatEnv = isOffbeatHat ? exp(-stepTime * 42.0) : exp(-stepTime * 85.0) * 0.25
            let hat = white * hatEnv * 0.28

            // 3. Punchy groove sub-bass + harmonic upper overtone
            let bassNoteMul: Double = (stepIndex % 16 == 12 || stepIndex % 16 == 14) ? 1.1892 : 1.0
            let bassFreq = bassRootHz * bassNoteMul
            let bassEnv = exp(-stepTime * 7.0) * ((stepIndex % 2 == 1) ? 0.55 : 0.28)
            let bass = (sin(2.0 * Double.pi * bassFreq * t) + 0.35 * sin(4.0 * Double.pi * bassFreq * t)) * bassEnv

            // 4. Stereo harmonic scratch chord stab on syncopated 16ths
            let isStab = (stepIndex % 8 == 0) || (stepIndex % 8 == 3) || (stepIndex % 8 == 6)
            let stabEnv = isStab ? exp(-stepTime * 16.0) : 0.0
            let chordL = (sin(2.0 * Double.pi * stabRootHz * t) + 0.6 * sin(2.0 * Double.pi * stabRootHz * 1.5 * t)) * stabEnv * 0.26
            let chordR = (sin(2.0 * Double.pi * stabRootHz * 1.25 * t) + 0.6 * sin(2.0 * Double.pi * stabRootHz * 2.0 * t)) * stabEnv * 0.26

            let sampleL = kick + bass + hat * 0.9 + chordL
            let sampleR = kick + bass + hat * 1.05 + chordR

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
