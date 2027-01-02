import AVFoundation
import Foundation
import XCTest
@testable import App

/// Stage 6 — Suite 5: Lock-free CoreAudio scratch stress tests (1,000 rapid direction reversals
/// + seeks across Deck A & Deck B) and 50-notification `AVAudioSession.routeChangeNotification`
/// reconfiguration resilience audit.
final class AudioLockFreeStressTests: XCTestCase {

    // MARK: - 1. 1,000 Rapid Scratch Direction Reversals & Seeks Across Deck A & Deck B

    func test1000RapidScratchReversalsProduceZeroNaNAndBoundedPCM() {
        let suiteName = "com.artss.tests.audio.stress.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let engine = LockFreeScratchAudioEngine(userDefaults: defaults, autoStart: false)

        let ratePattern: [Double] = [1.0, -3.5, 0.0, 6.0, -1.2]
        let framesPerIteration = 128
        let iterations = 1000

        let outLeftA = UnsafeMutablePointer<Float>.allocate(capacity: framesPerIteration)
        let outRightA = UnsafeMutablePointer<Float>.allocate(capacity: framesPerIteration)
        let outLeftB = UnsafeMutablePointer<Float>.allocate(capacity: framesPerIteration)
        let outRightB = UnsafeMutablePointer<Float>.allocate(capacity: framesPerIteration)
        let ringBuffer = UnsafeMutablePointer<Float>.allocate(capacity: Int(ARTSS_WAVEFORM_RING_COUNT))
        defer {
            outLeftA.deallocate()
            outRightA.deallocate()
            outLeftB.deallocate()
            outRightB.deallocate()
            ringBuffer.deallocate()
        }

        var totalSamplesA = 0
        var totalSamplesB = 0
        var peakAbsA: Float = 0.0
        var peakAbsB: Float = 0.0
        var hostTick: UInt64 = 1_000_000

        for i in 0..<iterations {
            let rateA = ratePattern[i % ratePattern.count]
            let rateB = ratePattern[(i + 2) % ratePattern.count]

            let cmdA = ArtssAudioInputCommand(
                targetRate: rateA,
                targetPlatterAngle: Double(i) * 0.25,
                gain: 1.0,
                isPlaying: 1,
                isScratching: 1,
                isTouching: 1
            )
            let cmdB = ArtssAudioInputCommand(
                targetRate: rateB,
                targetPlatterAngle: -Double(i) * 0.19,
                gain: 1.0,
                isPlaying: 1,
                isScratching: 1,
                isTouching: 1
            )

            engine.publishDirectCommand(cmdA, for: .deckA)
            engine.publishDirectCommand(cmdB, for: .deckB)

            // Inject periodic seeks (including boundary wrap points) to exercise 64-sample cosine de-click ramp
            if i % 10 == 0 {
                let seekPosA = Double((i * 1997) % 350_000)
                let seekPosB = Double((i * 3181) % 350_000)
                engine.requestSeek(samplePosition: seekPosA, for: .deckA)
                engine.requestSeek(samplePosition: seekPosB, for: .deckB)
            }

            hostTick &+= 2_666_667
            engine.renderOfflineTestFrames(
                deck: .deckA,
                frameCount: framesPerIteration,
                hostTimeAnchor: hostTick,
                outLeft: outLeftA,
                outRight: outRightA
            )
            engine.renderOfflineTestFrames(
                deck: .deckB,
                frameCount: framesPerIteration,
                hostTimeAnchor: hostTick,
                outLeft: outLeftB,
                outRight: outRightB
            )

            for s in 0..<framesPerIteration {
                let la = outLeftA[s]
                let ra = outRightA[s]
                let lb = outLeftB[s]
                let rb = outRightB[s]

                XCTAssertTrue(la.isFinite && ra.isFinite, "Deck A emitted NaN/Inf at iter=\(i) sample=\(s)")
                XCTAssertTrue(lb.isFinite && rb.isFinite, "Deck B emitted NaN/Inf at iter=\(i) sample=\(s)")
                XCTAssertGreaterThanOrEqual(la, -1.0, "Deck A L clipped below -1.0 at iter=\(i)")
                XCTAssertLessThanOrEqual(la, 1.0, "Deck A L clipped above +1.0 at iter=\(i)")
                XCTAssertGreaterThanOrEqual(ra, -1.0, "Deck A R clipped below -1.0 at iter=\(i)")
                XCTAssertLessThanOrEqual(ra, 1.0, "Deck A R clipped above +1.0 at iter=\(i)")
                XCTAssertGreaterThanOrEqual(lb, -1.0, "Deck B L clipped below -1.0 at iter=\(i)")
                XCTAssertLessThanOrEqual(lb, 1.0, "Deck B L clipped above +1.0 at iter=\(i)")
                XCTAssertGreaterThanOrEqual(rb, -1.0, "Deck B R clipped below -1.0 at iter=\(i)")
                XCTAssertLessThanOrEqual(rb, 1.0, "Deck B R clipped above +1.0 at iter=\(i)")

                peakAbsA = max(peakAbsA, max(abs(la), abs(ra)))
                peakAbsB = max(peakAbsB, max(abs(lb), abs(rb)))
            }

            totalSamplesA += framesPerIteration
            totalSamplesB += framesPerIteration
        }

        XCTAssertGreaterThanOrEqual(totalSamplesA, 128_000, "Must audit >= 128,000 samples on Deck A")
        XCTAssertGreaterThanOrEqual(totalSamplesB, 128_000, "Must audit >= 128,000 samples on Deck B")
        XCTAssertGreaterThan(peakAbsA, 0.05, "Deck A demo loop must produce real non-silent PCM signal")
        XCTAssertGreaterThan(peakAbsB, 0.05, "Deck B demo loop must produce real non-silent PCM signal")

        // Verify 64-bin circular waveform ring telemetry for both decks
        for deck in [JogDeckSide.deckA, JogDeckSide.deckB] {
            let copied = engine.copyWaveformRing(for: deck, into: ringBuffer)
            XCTAssertTrue(copied, "Failed to read lock-free 64-bin waveformRing for \(deck.label)")
            var maxBin: Float = 0.0
            for idx in 0..<Int(ARTSS_WAVEFORM_RING_COUNT) {
                let bin = ringBuffer[idx]
                XCTAssertTrue(bin.isFinite, "waveformRing[\(idx)] is NaN/Inf on \(deck.label)")
                XCTAssertGreaterThanOrEqual(bin, 0.0, "waveformRing[\(idx)] negative on \(deck.label)")
                XCTAssertLessThanOrEqual(bin, 1.0, "waveformRing[\(idx)] exceeded 1.0 on \(deck.label)")
                maxBin = max(maxBin, bin)
            }
            XCTAssertGreaterThan(maxBin, 0.01, "waveformRing should carry non-zero audio energy on \(deck.label)")
        }
    }

    // MARK: - 2. 50 Sequential AVAudioSession.routeChangeNotification Stress Test

    func test50SequentialRouteChangeNotificationsRecoverCleanly() {
        let suiteName = "com.artss.tests.audio.route.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let engine = LockFreeScratchAudioEngine(userDefaults: defaults, autoStart: false)
        let physics = JogPhysicsEngine(initialPlaying: true)

        let reasons: [AVAudioSession.RouteChangeReason] = [
            .newDeviceAvailable,
            .oldDeviceUnavailable,
            .categoryChange,
            .override,
        ]

        let burstCount = 50
        let frameBlock = 128
        let outL = UnsafeMutablePointer<Float>.allocate(capacity: frameBlock)
        let outR = UnsafeMutablePointer<Float>.allocate(capacity: frameBlock)
        defer {
            outL.deallocate()
            outR.deallocate()
        }

        for idx in 0..<burstCount {
            let reason = reasons[idx % reasons.count]
            let snap = physics.step(toHostTime: 1.0 + Double(idx) * (1.0 / 60.0))
            engine.publishPhysicsState(snap, for: .deckA)
            engine.publishPhysicsState(snap, for: .deckB)

            NotificationCenter.default.post(
                name: AVAudioSession.routeChangeNotification,
                object: AVAudioSession.sharedInstance(),
                userInfo: [AVAudioSessionRouteChangeReasonKey: reason.rawValue]
            )

            // Concurrently exercise lock-free render kernel while controlQueue reconfigures session
            engine.renderOfflineTestFrames(
                deck: .deckA,
                frameCount: frameBlock,
                hostTimeAnchor: UInt64(idx + 1) * 1_000_000,
                outLeft: outL,
                outRight: outR
            )
            for s in 0..<frameBlock {
                XCTAssertTrue(outL[s].isFinite && outR[s].isFinite, "NaN/Inf during routeChange #\(idx)")
                XCTAssertLessThanOrEqual(abs(outL[s]), 1.0)
                XCTAssertLessThanOrEqual(abs(outR[s]), 1.0)
            }
        }

        // Synchronously drain controlQueue and flush main-thread @Published updates
        engine.waitForPendingControlOperations()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))

        XCTAssertEqual(
            engine.routeChangeReconfigurationCount,
            burstCount,
            "All 50 routeChangeNotification reconfigurations must complete without drops or deadlocks"
        )
        XCTAssertGreaterThan(engine.activeSampleRate, 0.0, "Sample rate must remain valid after 50 route changes")
        XCTAssertGreaterThan(engine.activeIOBufferDuration, 0.0, "activeIOBufferDuration must be > 0")
        XCTAssertGreaterThanOrEqual(engine.activeOutputLatency, 0.0, "activeOutputLatency must be >= 0")

        // Post-recovery 512-frame stereo audit on both decks
        let verifyFrames = 512
        let verifyL = UnsafeMutablePointer<Float>.allocate(capacity: verifyFrames)
        let verifyR = UnsafeMutablePointer<Float>.allocate(capacity: verifyFrames)
        defer {
            verifyL.deallocate()
            verifyR.deallocate()
        }

        let playCmd = ArtssAudioInputCommand(
            targetRate: 1.0,
            targetPlatterAngle: 0.5,
            gain: 1.0,
            isPlaying: 1,
            isScratching: 0,
            isTouching: 0
        )
        for deck in [JogDeckSide.deckA, JogDeckSide.deckB] {
            engine.publishDirectCommand(playCmd, for: deck)
            engine.renderOfflineTestFrames(
                deck: deck,
                frameCount: verifyFrames,
                hostTimeAnchor: 999_000_000,
                outLeft: verifyL,
                outRight: verifyR
            )
            for s in 0..<verifyFrames {
                XCTAssertTrue(verifyL[s].isFinite && verifyR[s].isFinite, "Post-reconfig NaN/Inf on \(deck.label)")
                XCTAssertGreaterThanOrEqual(verifyL[s], -1.0)
                XCTAssertLessThanOrEqual(verifyL[s], 1.0)
                XCTAssertGreaterThanOrEqual(verifyR[s], -1.0)
                XCTAssertLessThanOrEqual(verifyR[s], 1.0)
            }
        }
    }

    // MARK: - 3. Headless XCTest CI Simulator Guard & Phase-Locked Offline DSP Continuity

    func testHeadlessXCTestBootstrapSkipsHardwareAudioRPCAndPreservesOfflineDSP() {
        XCTAssertTrue(
            LockFreeScratchAudioEngine.isRunningUnderXCTest,
            "XCTest harness must engage headless CoreAudio RPC guard to prevent macos-26 AudioConverterService deadlocks"
        )

        let suiteName = "com.artss.tests.audio.headless.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let engine = LockFreeScratchAudioEngine(userDefaults: defaults, autoStart: true)
        engine.bluetoothA2DPOffsetMs = LockFreeScratchAudioEngine.bluetoothA2DPPresetMs
        engine.reconfigureAndRestartEngine()
        engine.waitForPendingControlOperations()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.03))

        XCTAssertFalse(engine.isRunning, "Hardware AVAudioEngine must stay quiescent under headless XCTest")
        XCTAssertEqual(engine.activeSampleRate, 48000.0, accuracy: 1.0)
        XCTAssertEqual(
            engine.activeIOBufferDuration,
            LockFreeScratchAudioEngine.preferredIOBufferDurationSeconds,
            accuracy: 0.0001
        )
        XCTAssertGreaterThanOrEqual(engine.activeOutputLatency, 0.0)

        let frameCount = 256
        let outL = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        let outR = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        defer {
            outL.deallocate()
            outR.deallocate()
        }

        let cmd = ArtssAudioInputCommand(
            targetRate: 1.0,
            targetPlatterAngle: 1.25,
            gain: 1.0,
            isPlaying: 1,
            isScratching: 0,
            isTouching: 0
        )
        engine.publishDirectCommand(cmd, for: .deckA)
        engine.renderOfflineTestFrames(
            deck: .deckA,
            frameCount: frameCount,
            hostTimeAnchor: 5_000_000,
            outLeft: outL,
            outRight: outR
        )

        var peak: Float = 0.0
        for s in 0..<frameCount {
            XCTAssertTrue(outL[s].isFinite && outR[s].isFinite)
            peak = max(peak, max(abs(outL[s]), abs(outR[s])))
        }
        XCTAssertGreaterThan(peak, 0.05, "Offline Hermite DSP kernel must remain active under headless XCTest guard")

        let sync = engine.audioSynchronizedAngle(for: .deckA, targetPresentationTimestamp: 10.0)
        XCTAssertTrue(sync.isValid)
        XCTAssertTrue(sync.referenceAngle.isFinite)
        XCTAssertEqual(sync.bluetoothA2DPOffsetSeconds, 0.220, accuracy: 0.0001)
    }

    // MARK: - 3. v3.0.0 C++20 Lookahead Limiter (-0.3 dBFS), 8 Beat-Synced FX & Phase Sync

    func testCpp20MasterLimiter8FxModesAndPhaseSync() {
        artss_cpp_init_dsp(48000.0)
        let ceiling = artss_cpp_master_ceiling_linear()
        XCTAssertEqual(ceiling, 0.96605084, accuracy: 0.0001)

        let n = 256
        let bufL = UnsafeMutablePointer<Float>.allocate(capacity: n)
        let bufR = UnsafeMutablePointer<Float>.allocate(capacity: n)
        defer {
            bufL.deallocate()
            bufR.deallocate()
        }

        for fxId: UInt32 in 1...8 {
            artss_cpp_set_fx(fxId, 0.65, 0.80, 128.0, fxId == 1, true)
            for i in 0..<n {
                bufL[i] = 2.4 * sin(Float(i) * 0.15)
                bufR[i] = 2.4 * cos(Float(i) * 0.15)
            }
            artss_cpp_process_master_block(bufL, bufR, UInt32(n), 0.0)
            for i in 0..<n {
                XCTAssertTrue(bufL[i].isFinite && bufR[i].isFinite)
                XCTAssertLessThanOrEqual(abs(bufL[i]), ceiling + 0.0005)
                XCTAssertLessThanOrEqual(abs(bufR[i]), ceiling + 0.0005)
            }
        }

        let phaseErr = artss_cpp_compute_phase_error(4.10, 4.10)
        XCTAssertEqual(phaseErr, 0.0, accuracy: 1e-6)
        let wrappedErr = artss_cpp_compute_phase_error(1.95, 2.05)
        XCTAssertEqual(wrappedErr, -0.10, accuracy: 1e-6)
    }

    // MARK: - 4. v4.0.0 C++20 AudioEngineV4, vDSP Auto-Gain, 5ms Transition Ramp & 8 FX Stress

    func testV4Cpp20RealTimeEngineAutoGainLimiterAndAll8FxModes() {
        artss_v4_init_engine(48000.0)
        let ceil = artss_v4_master_ceiling()
        XCTAssertEqual(ceil, 0.96605084, accuracy: 0.0001)

        let n = 256
        let bufL = UnsafeMutablePointer<Float>.allocate(capacity: n)
        let bufR = UnsafeMutablePointer<Float>.allocate(capacity: n)
        defer {
            bufL.deallocate()
            bufR.deallocate()
        }

        for i in 0..<n {
            bufL[i] = 0.5 * sin(Float(i) * 0.12)
            bufR[i] = 0.5 * cos(Float(i) * 0.12)
        }
        let autoGain = artss_v4_compute_autogain_db(bufL, bufR, UInt32(n))
        XCTAssertTrue(autoGain.isFinite)

        for iter in 0..<500 {
            let fxMode = UInt32((iter % 8) + 1)
            artss_v4_trigger_transition(UInt32(iter % 8))
            artss_v4_set_fx(fxMode, Float(iter % 10) * 0.1, 0.75, 128.0, iter % 2 == 0, iter % 3 == 0, true)
            for s in 0..<n {
                bufL[s] = 2.6 * sin(Float(s + iter) * 0.14)
                bufR[s] = 2.6 * cos(Float(s + iter) * 0.14)
            }
            artss_v4_process_master(bufL, bufR, UInt32(n), autoGain)
            for s in 0..<n {
                XCTAssertTrue(bufL[s].isFinite && bufR[s].isFinite)
                XCTAssertLessThanOrEqual(abs(bufL[s]), ceil + 0.0005)
                XCTAssertLessThanOrEqual(abs(bufR[s]), ceil + 0.0005)
            }
        }

        XCTAssertEqual(artss_v4_phase_error(16.25, 16.25), 0.0, accuracy: 1e-6)
        XCTAssertEqual(artss_v4_quantize_beat(3.88, 0.25), 4.0, accuracy: 1e-6)
    }

    // MARK: - 5. P0-BLOCK 01 GATE 01: Production C++20 Master Graph Audible Playback & Sandbox Import

    func testP0Block01ProductionMasterGraphProducesAudibleNonSilentOutputUnderLimiter() {
        let suiteName = "com.artss.tests.audio.p0gate01.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let engine = LockFreeScratchAudioEngine(userDefaults: defaults, autoStart: false)
        engine.setMasterVolume(0.85)
        engine.setDeckFader(0.85, for: .deckA)
        engine.setDeckFader(0.85, for: .deckB)
        engine.setCrossfaderPosition(0.5)
        engine.setEQGains(low: 1.0, mid: 1.0, high: 1.0, for: .deckA)
        engine.setEQGains(low: 1.0, mid: 1.0, high: 1.0, for: .deckB)
        engine.setToneFilter(0.0, for: .deckA)
        engine.setToneFilter(0.0, for: .deckB)
        engine.setStemGains(drums: 1.0, harmonic: 1.0, vocals: 1.0, for: .deckA)
        engine.setStemGains(drums: 1.0, harmonic: 1.0, vocals: 1.0, for: .deckB)

        // Trigger Play on Deck A (128 BPM Tech House demo) and Deck B (130 BPM Peak Techno demo)
        let playCmd = ArtssAudioInputCommand(
            targetRate: 1.0,
            targetPlatterAngle: 0.0,
            gain: 0.85,
            isPlaying: 1,
            isScratching: 0,
            isTouching: 0
        )
        engine.publishDirectCommand(playCmd, for: .deckA)
        engine.publishDirectCommand(playCmd, for: .deckB)

        let frameCount = 4096
        let outL = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        let outR = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        defer {
            outL.deallocate()
            outR.deallocate()
        }

        engine.renderOfflineMasterMix(
            frameCount: frameCount,
            hostTimeAnchor: 12_000_000,
            outLeft: outL,
            outRight: outR
        )

        let ceiling = artss_v4_master_ceiling()
        var sumSq: Double = 0.0
        for i in 0..<frameCount {
            let l = outL[i]
            let r = outR[i]
            XCTAssertTrue(l.isFinite && r.isFinite, "NaN/Inf in production C++20 master mix at frame \(i)")
            XCTAssertLessThanOrEqual(abs(l), ceiling + 0.0005, "Left channel exceeded -0.3 dBFS brickwall ceiling")
            XCTAssertLessThanOrEqual(abs(r), ceiling + 0.0005, "Right channel exceeded -0.3 dBFS brickwall ceiling")
            sumSq += Double(l * l + r * r)
        }

        let rms = sqrt(sumSq / Double(frameCount * 2))
        XCTAssertGreaterThan(rms, 0.01, "GATE 01 FAILED: Production C++20 master graph output RMS must exceed 0.01 (non-silent)")
    }

    func testV41All16FxBeatRollHoldAndStemzPlus() {
        artss_v4_init_engine(48000.0)
        let ceil = artss_v4_master_ceiling()
        let n = 512
        let bufL = UnsafeMutablePointer<Float>.allocate(capacity: n)
        let bufR = UnsafeMutablePointer<Float>.allocate(capacity: n)
        defer {
            bufL.deallocate()
            bufR.deallocate()
        }

        // Exercise all 16+ FX modes + Beat Roll 1/32..4 + Hands-Free Hold + Stemz & Stemz+
        let rollDivs: [Float] = [0.03125, 0.0625, 0.125, 0.25, 0.5, 1.0, 2.0, 4.0]
        for fxId: UInt32 in 1...17 {
            let roll = rollDivs[Int(fxId) % rollDivs.count]
            artss_v4_set_fx(fxId, 0.55, 0.75, 128.0, fxId == 1, true, true)
            artss_v4_set_roll(roll, true, true, true)
            artss_v4_set_stems(1.0, 0.85, 0.90, fxId % 2 == 0)
            for s in 0..<n {
                bufL[s] = 1.4 * sin(Float(s) * 0.11)
                bufR[s] = 1.4 * cos(Float(s) * 0.11)
            }
            artss_v4_process_master(bufL, bufR, UInt32(n), 0.0)
            for s in 0..<n {
                XCTAssertTrue(bufL[s].isFinite && bufR[s].isFinite)
                XCTAssertLessThanOrEqual(abs(bufL[s]), ceil + 0.0005)
                XCTAssertLessThanOrEqual(abs(bufR[s]), ceil + 0.0005)
            }
        }
        artss_v4_release_all_fx()
        artss_v4_set_stems(1.0, 1.0, 1.0, false)
    }

    func testV42DeckTransportFsmDropToImmediateLoopSwitchZeroDeadlock() {
        artss_v4_init_engine(48000.0)
        let ceil = artss_v4_master_ceiling()
        let frameCount = 256
        let deckAL = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        let deckAR = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        let deckBL = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        let deckBR = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        let outL = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        let outR = UnsafeMutablePointer<Float>.allocate(capacity: frameCount)
        defer {
            deckAL.deallocate()
            deckAR.deallocate()
            deckBL.deallocate()
            deckBR.deallocate()
            outL.deallocate()
            outR.deallocate()
        }

        for i in 0..<frameCount {
            let t = Float(i) / 48000.0
            deckAL[i] = 0.55 * sin(2.0 * Float.pi * 110.0 * t)
            deckAR[i] = 0.55 * sin(2.0 * Float.pi * 110.0 * t + 0.35)
            deckBL[i] = 0.50 * sin(2.0 * Float.pi * 220.0 * t)
            deckBR[i] = 0.50 * sin(2.0 * Float.pi * 220.0 * t + 0.55)
        }

        let loopSizes: [Float] = [0.25, 0.5, 1.0, 2.0, 4.0, 8.0, 0.0]
        var sumSq: Double = 0.0

        for deck: UInt32 in 0...1 {
            artss_v4_deck_set_playing(deck, true)
            XCTAssertEqual(artss_v4_deck_state(deck), 1, "Deck \(deck) must enter Playing (1)")

            for cycle in 0..<200 {
                let beat = Double(cycle) * 0.25 + 1.0
                let prevEpoch = artss_v4_deck_unlock_epoch(deck)
                let enteredDrop = artss_v4_deck_trigger_drop_buildup(deck, beat, 0.5)
                XCTAssertTrue(enteredDrop, "DROP buildup must succeed on cycle \(cycle)")
                XCTAssertEqual(artss_v4_deck_state(deck), 4, "Deck \(deck) must enter DropBuildup (4)")

                let snapped = artss_v4_deck_release_drop_atomic(deck, beat + 0.125)
                XCTAssertTrue(snapped.isFinite, "Snapped beat must be finite")
                XCTAssertEqual(artss_v4_deck_active_loop_beats(deck), 0.0, accuracy: 0.0001, "DROP release must atomically clear loop latch")
                XCTAssertEqual(artss_v4_deck_state(deck), 1, "DROP release must return deck atomically to Playing (1)")
                XCTAssertGreaterThan(artss_v4_deck_unlock_epoch(deck), prevEpoch, "Unlock epoch must advance on atomic DROP release")

                // Immediately switch through loops with zero lag/stuck latch
                let targetBeats = loopSizes[cycle % loopSizes.count]
                let loopOk = artss_v4_deck_set_loop(deck, targetBeats, snapped)
                XCTAssertTrue(loopOk, "Immediate loop switch to \(targetBeats) after DROP must succeed")
                XCTAssertEqual(artss_v4_deck_active_loop_beats(deck), targetBeats, accuracy: 0.0001)
                let expectedState: UInt32 = targetBeats > 0.0 ? 2 : 1
                XCTAssertEqual(artss_v4_deck_state(deck), expectedState)

                artss_v4_render_master_mix(
                    deckAL, deckAR, 0.85,
                    deckBL, deckBR, 0.85,
                    outL, outR,
                    UInt32(frameCount),
                    0.85,
                    0.0
                )

                for i in 0..<frameCount {
                    let l = outL[i]
                    let r = outR[i]
                    XCTAssertTrue(l.isFinite && r.isFinite)
                    XCTAssertLessThanOrEqual(abs(l), ceil + 0.0005)
                    XCTAssertLessThanOrEqual(abs(r), ceil + 0.0005)
                    sumSq += Double(l * l + r * r)
                }
            }

            artss_v4_deck_set_loop(deck, 0.0, 0.0)
            artss_v4_deck_set_playing(deck, false)
            XCTAssertEqual(artss_v4_deck_state(deck), 0)
        }

        let rms = sqrt(sumSq / Double(2 * 200 * frameCount * 2))
        XCTAssertGreaterThan(rms, 0.01, "FSM DROP->Loop mix output must be non-silent (RMS > 0.01)")
    }
}
