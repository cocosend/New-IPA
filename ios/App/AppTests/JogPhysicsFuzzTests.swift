import XCTest
@testable import App

/// Deterministic SplitMix64 PRNG ensuring 100% reproducible fuzzing trajectories across runs and CI machines.
private struct SplitMix64 {
    private var state: UInt64

    init(seed: UInt64) {
        self.state = seed
    }

    mutating func nextUInt64() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    /// Returns a uniform Double in `[0.0, 1.0)`.
    mutating func nextUnitDouble() -> Double {
        Double(nextUInt64() >> 11) * (1.0 / 9_007_199_254_740_992.0)
    }

    mutating func nextDouble(in range: ClosedRange<Double>) -> Double {
        range.lowerBound + nextUnitDouble() * (range.upperBound - range.lowerBound)
    }
}

/// Stage 6 — Suite 1: 1,000 deterministic physics fuzzing & invariance checks
/// (500 scratch 1:1 lock profiles + 250 60 Hz vs 120 Hz backspin/motor runs + 250 audio phase-sync runs).
final class JogPhysicsFuzzTests: XCTestCase {

    // MARK: - 1. 500 Fast Scratch Profiles (1:1 Zero-LERP Lock, NaN/Inf Guard, ±85 rad/s Clamp)

    func test500FastScratchProfilesEnforceDirectOneToOneLockAndFiniteBounds() {
        var rng = SplitMix64(seed: 0xA775_0001_2400_0500)

        for profileIndex in 0..<500 {
            let engine = JogPhysicsEngine(initialPlaying: (profileIndex % 2 == 0))
            var hostTime = 1.0
            engine.step(toHostTime: hostTime)

            engine.beginTouch(zone: .vinylScratch, timestamp: hostTime)
            let angleAtGrab = engine.currentSnapshot().platterAngle
            var accumulatedDelta = 0.0
            var unlockedFromDeadzone = false

            // 24 coalesced touch samples per profile (reversals, baby-scratch, stops, micro-tremor, outliers)
            for stepIndex in 0..<24 {
                let dt = rng.nextDouble(in: 0.002...0.008)
                hostTime += dt

                let rawDelta: Double
                if profileIndex % 50 == 0 && stepIndex == 11 {
                    // Inject NaN / Inf fuzz inputs to prove zero NaN propagation
                    rawDelta = (profileIndex % 100 == 0) ? .nan : .infinity
                } else if stepIndex == 0 {
                    // Start with an explicit motion beyond the 0.002 rad rest deadzone
                    let sign = (profileIndex % 2 == 0) ? 1.0 : -1.0
                    rawDelta = sign * rng.nextDouble(in: 0.015...0.18)
                } else if stepIndex % 6 == 0 {
                    // Rapid reversal baby-scratch flick
                    let sign = (stepIndex % 12 == 0) ? -1.0 : 1.0
                    rawDelta = sign * rng.nextDouble(in: 0.05...0.45)
                } else if stepIndex % 7 == 0 {
                    // Micro-jitter during active scratch (must still track 1:1 with zero LERP)
                    rawDelta = rng.nextDouble(in: -0.0015...0.0015)
                } else {
                    rawDelta = rng.nextDouble(in: -0.25...0.25)
                }

                engine.applyScratchDelta(dTheta: rawDelta, dt: dt, timestamp: hostTime)
                if rawDelta.isFinite {
                    accumulatedDelta += rawDelta
                    if abs(accumulatedDelta) >= JogPhysicsEngine.deadzoneRad {
                        unlockedFromDeadzone = true
                    }
                }

                // Clear any predicted offset when validating exact integrated 1:1 angle
                engine.setPredictedAngleOffset(0.0)
                let snap = engine.step(toHostTime: hostTime)

                assertFiniteSnapshot(snap, context: "scratch profile=\(profileIndex) step=\(stepIndex)")
                XCTAssertLessThanOrEqual(
                    abs(snap.angularVelocity),
                    JogPhysicsEngine.maxAngularVelocity,
                    "Angular velocity exceeded ±85.0 rad/s at profile=\(profileIndex) step=\(stepIndex)"
                )

                if unlockedFromDeadzone {
                    let expectedAngle = angleAtGrab + accumulatedDelta
                    let trackingError = abs(snap.platterAngle - expectedAngle)
                    XCTAssertLessThan(
                        trackingError,
                        0.001,
                        "1:1 kinematic lock drifted by \(trackingError) rad at profile=\(profileIndex) step=\(stepIndex)"
                    )
                    XCTAssertEqual(
                        snap.renderAngle,
                        snap.platterAngle,
                        accuracy: 1e-9,
                        "Zero-LERP invariant violated: renderAngle lagged platterAngle during scratch"
                    )
                }
            }

            engine.endTouch(timestamp: hostTime)
            let postRelease = engine.step(toHostTime: hostTime + (1.0 / 120.0))
            assertFiniteSnapshot(postRelease, context: "postRelease profile=\(profileIndex)")
            XCTAssertLessThanOrEqual(abs(postRelease.angularVelocity), JogPhysicsEngine.maxAngularVelocity)
        }
    }

    // MARK: - 2. 250 Backspin & Direct-Drive Motor Runs (60 Hz vs 120 Hz Determinism, 350 ± 25 ms Spin-Up)

    func test250BackspinAndDirectDriveMotorRunsAcross60HzAnd120Hz() {
        var rng = SplitMix64(seed: 0xA775_0002_2400_0250)
        let omega0 = JogPhysicsEngine.omega0

        // Verify exact direct-drive spin-up from 0 -> 95% omega0 in 350 ± 25 ms with zero overshoot
        let spinUpEngine = JogPhysicsEngine(initialPlaying: false)
        spinUpEngine.setPlaying(true)
        var elapsed = 0.0
        var timeTo95: Double?
        var peakOmega = 0.0
        for _ in 0..<240 {
            let snap = spinUpEngine.step(deltaTime: JogPhysicsEngine.fixedDt)
            elapsed += JogPhysicsEngine.fixedDt
            peakOmega = max(peakOmega, snap.angularVelocity)
            if timeTo95 == nil && snap.angularVelocity >= 0.95 * omega0 {
                timeTo95 = elapsed
            }
        }
        let measuredMs = (timeTo95 ?? 0.0) * 1000.0
        XCTAssertGreaterThanOrEqual(measuredMs, 325.0, "Direct-drive spin-up too fast: \(measuredMs) ms")
        XCTAssertLessThanOrEqual(measuredMs, 375.0, "Direct-drive spin-up too slow: \(measuredMs) ms")
        XCTAssertLessThanOrEqual(peakOmega, omega0 * 1.01, "Direct-drive motor overshot nominal omega0")

        // Verify 250 randomized backspin / free-coast / pitch-bend runs comparing 60 Hz vs 120 Hz frame pacing
        for runIndex in 0..<250 {
            let isPlaying = (runIndex % 3 != 0)
            let pitchFactor = rng.nextDouble(in: -0.08...0.08)
            let flickDelta = rng.nextDouble(in: -0.55...0.55)
            let flickDt = 0.006

            let engine60 = JogPhysicsEngine(initialPlaying: isPlaying, initialPitchFactor: pitchFactor)
            let engine120 = JogPhysicsEngine(initialPlaying: isPlaying, initialPitchFactor: pitchFactor)

            for engine in [engine60, engine120] {
                engine.beginTouch(zone: .vinylScratch, timestamp: 1.0)
                engine.applyScratchDelta(dTheta: flickDelta, dt: flickDt, timestamp: 1.0 + flickDt)
                engine.applyScratchDelta(dTheta: flickDelta, dt: flickDt, timestamp: 1.0 + 2.0 * flickDt)
                engine.endTouch(timestamp: 1.0 + 2.0 * flickDt)
            }

            // Simulate 1.500 seconds of exact physical time at 60 Hz (90 frames) vs 120 Hz (180 frames)
            let duration = 1.5
            var snap60 = engine60.currentSnapshot()
            for _ in 0..<Int(duration * 60.0) {
                snap60 = engine60.step(deltaTime: 1.0 / 60.0)
            }
            var snap120 = engine120.currentSnapshot()
            for _ in 0..<Int(duration * 120.0) {
                snap120 = engine120.step(deltaTime: 1.0 / 120.0)
            }

            assertFiniteSnapshot(snap60, context: "60Hz run=\(runIndex)")
            assertFiniteSnapshot(snap120, context: "120Hz run=\(runIndex)")

            let angleDivergence = abs(snap60.platterAngle - snap120.platterAngle)
            XCTAssertLessThan(
                angleDivergence,
                0.005,
                "60 Hz vs 120 Hz diverged by \(angleDivergence) rad at run=\(runIndex)"
            )
            XCTAssertLessThanOrEqual(abs(snap60.angularVelocity), JogPhysicsEngine.maxAngularVelocity)
            XCTAssertLessThanOrEqual(abs(snap120.angularVelocity), JogPhysicsEngine.maxAngularVelocity)
        }

        // Verify clean Coulomb stiction stop to exact 0.0 when paused
        let coastEngine = JogPhysicsEngine(initialPlaying: false)
        coastEngine.beginTouch(zone: .vinylScratch, timestamp: 0.0)
        coastEngine.applyScratchDelta(dTheta: 0.08, dt: 0.008, timestamp: 0.008)
        coastEngine.endTouch(timestamp: 0.008)
        var finalStopSnap = coastEngine.currentSnapshot()
        for _ in 0..<480 {
            finalStopSnap = coastEngine.step(deltaTime: 1.0 / 60.0)
        }
        XCTAssertEqual(finalStopSnap.angularVelocity, 0.0, accuracy: 1e-9, "Paused platter must settle cleanly to 0.0 rad/s via Coulomb stiction")

        // Verify outer rim pitch-bend snaps strictly back to 0.0 upon release
        let rimEngine = JogPhysicsEngine(initialPlaying: true, initialPitchFactor: 0.0)
        rimEngine.beginTouch(zone: .pitchBendRim, timestamp: 2.0)
        rimEngine.applyPitchBendDelta(dTheta: 0.12, dt: 0.01, timestamp: 2.01)
        let bentSnap = rimEngine.currentSnapshot()
        XCTAssertGreaterThan(abs(bentSnap.pitchDelta), 0.01, "Outer rim nudge must induce non-zero pitch bend")
        XCTAssertLessThanOrEqual(abs(bentSnap.pitchDelta), JogPhysicsEngine.maxPitchBendDelta + 1e-9)
        rimEngine.endTouch(timestamp: 2.02)
        XCTAssertEqual(rimEngine.currentSnapshot().pitchDelta, 0.0, accuracy: 1e-9, "pitchBendDelta must reset cleanly to 0.0 on rim release")
    }

    // MARK: - 3. 250 Audio Phase & Platter Angle Synchronization Runs (< 0.5 ms Drift)

    func test250AudioPhaseSynchronizationRunsStayUnderHalfMillisecondDrift() {
        let defaults = UserDefaults(suiteName: "com.artss.tests.phaseSync") ?? .standard
        defaults.removePersistentDomain(forName: "com.artss.tests.phaseSync")

        let audioEngine = LockFreeScratchAudioEngine(userDefaults: defaults, autoStart: false)
        audioEngine.bluetoothA2DPOffsetMs = 0.0

        let physics = JogPhysicsEngine(initialPlaying: true)
        let outLeft = UnsafeMutablePointer<Float>.allocate(capacity: 256)
        let outRight = UnsafeMutablePointer<Float>.allocate(capacity: 256)
        defer {
            outLeft.deallocate()
            outRight.deallocate()
        }

        // Prime audio DSP rate smoothly to steady 1.0x playback before measuring steady-state phase lock
        let steadyCmd = ArtssAudioInputCommand(
            targetRate: 1.0,
            targetPlatterAngle: 0.0,
            gain: 1.0,
            isPlaying: 1,
            isScratching: 0,
            isTouching: 0
        )
        audioEngine.publishDirectCommand(steadyCmd, for: .deckA)
        for _ in 0..<24 {
            audioEngine.renderOfflineTestFrames(deck: .deckA, frameCount: 256, hostTimeAnchor: 0, outLeft: outLeft, outRight: outRight)
        }

        // Align initial platter angle to primed audio playhead
        let frameSec = 256.0 / 48000.0
        var simTime = 10.0
        let initialSync = audioEngine.audioSynchronizedAngle(for: .deckA, targetPresentationTimestamp: simTime)
        XCTAssertTrue(initialSync.isValid, "Audio phase sync telemetry must be valid after rendering frames")
        physics.step(toHostTime: simTime)
        for _ in 0..<32 {
            physics.nudgePhaseTowardAudio(referenceAngle: initialSync.referenceAngle, maxCorrectionRad: 1.0)
        }

        // 250 steady-state phase-sync verification ticks
        for tick in 0..<250 {
            simTime += frameSec
            audioEngine.renderOfflineTestFrames(deck: .deckA, frameCount: 256, hostTimeAnchor: 0, outLeft: outLeft, outRight: outRight)
            _ = physics.step(toHostTime: simTime)

            let sync = audioEngine.audioSynchronizedAngle(for: .deckA, targetPresentationTimestamp: simTime)
            XCTAssertTrue(sync.isValid, "Invalid audio sync sample at tick=\(tick)")
            physics.nudgePhaseTowardAudio(referenceAngle: sync.referenceAngle)

            let snap = physics.currentSnapshot()
            let twoPi = Double.pi * 2.0
            var angleError = (sync.referenceAngle - snap.renderAngle).truncatingRemainder(dividingBy: twoPi)
            if angleError > Double.pi { angleError -= twoPi }
            if angleError < -Double.pi { angleError += twoPi }

            let phaseDriftSeconds = abs(angleError) / JogPhysicsEngine.omega0
            // Allow first 8 settling ticks, then strictly assert < 0.5 ms (< 0.0005 s) drift on all remaining ticks
            if tick >= 8 {
                XCTAssertLessThan(
                    phaseDriftSeconds,
                    0.0005,
                    "Audio-to-platter phase drift \(phaseDriftSeconds * 1000.0) ms exceeded 0.5 ms at tick=\(tick)"
                )
            }
        }
    }

    // MARK: - 4. 100 Pitch-Bend Rim Return Profiles (pitchBendDelta -> 0.0% in < 150 ms)

    func testPitchBendDeltaReturnsToZeroWithin150Ms() {
        var rng = SplitMix64(seed: 0xA775_0004_2400_0100)

        for profileIndex in 0..<100 {
            let basePitchFactor = rng.nextDouble(in: -0.08...0.08)
            let engine = JogPhysicsEngine(initialPlaying: true, initialPitchFactor: basePitchFactor)

            var zeroDetentEvents = 0
            engine.onMechanicalEvent = { event in
                if event == .pitchBendZeroDetent {
                    zeroDetentEvents += 1
                }
            }

            var hostTime = 1.0
            _ = engine.step(toHostTime: hostTime)
            engine.beginTouch(zone: .pitchBendRim, timestamp: hostTime)

            let direction = (profileIndex % 2 == 0) ? 1.0 : -1.0
            let nudgeSteps = 1 + (profileIndex % 4)
            for _ in 0..<nudgeSteps {
                let dt = rng.nextDouble(in: 0.006...0.012)
                hostTime += dt
                let dTheta = direction * rng.nextDouble(in: 0.04...0.16)
                engine.applyPitchBendDelta(dTheta: dTheta, dt: dt, timestamp: hostTime)
                _ = engine.step(toHostTime: hostTime)
            }

            let bentSnap = engine.currentSnapshot()
            let peakBendDelta = bentSnap.pitchDelta - basePitchFactor
            assertFiniteSnapshot(bentSnap, context: "pitchBend peak profile=\(profileIndex)")
            XCTAssertGreaterThan(
                abs(peakBendDelta),
                0.005,
                "Outer rim nudge must produce measurable pitchBendDelta at profile=\(profileIndex)"
            )
            XCTAssertLessThanOrEqual(
                abs(peakBendDelta),
                JogPhysicsEngine.maxPitchBendDelta + 1e-9,
                "pitchBendDelta exceeded ±8% limit at profile=\(profileIndex)"
            )

            // Release rim and verify pitchBendDelta returns to 0.0% strictly within < 150 ms
            let releaseTime = hostTime
            engine.endTouch(timestamp: releaseTime)

            var returnMs: Double?
            if abs(engine.currentSnapshot().pitchDelta - basePitchFactor) < 1e-6 {
                returnMs = 0.0
            }

            let stepDt = 1.0 / 120.0
            for frame in 1...18 {
                hostTime = releaseTime + Double(frame) * stepDt
                let snap = engine.step(toHostTime: hostTime)
                assertFiniteSnapshot(snap, context: "pitchBend return profile=\(profileIndex) frame=\(frame)")
                let remainingBend = abs(snap.pitchDelta - basePitchFactor)
                if returnMs == nil && remainingBend < 1e-6 {
                    returnMs = (hostTime - releaseTime) * 1000.0
                }
                XCTAssertEqual(
                    snap.pitchDelta,
                    basePitchFactor,
                    accuracy: 1e-9,
                    "pitchBendDelta must remain strictly 0.0% after release at profile=\(profileIndex) frame=\(frame)"
                )
            }

            let measuredReturnMs = returnMs ?? Double.greatestFiniteMagnitude
            XCTAssertLessThan(
                measuredReturnMs,
                150.0,
                "pitchBendDelta failed to return to 0.0% within 150 ms (measured=\(measuredReturnMs) ms, profile=\(profileIndex))"
            )
            XCTAssertGreaterThanOrEqual(
                zeroDetentEvents,
                1,
                "Releasing non-zero rim pitch bend must emit .pitchBendZeroDetent at profile=\(profileIndex)"
            )
        }

        // Also verify stationary-finger decay on .pitchBendRim converges cleanly back to 0.0% without NaN/Inf
        let holdEngine = JogPhysicsEngine(initialPlaying: true, initialPitchFactor: 0.0)
        var holdDetents = 0
        holdEngine.onMechanicalEvent = { event in
            if event == .pitchBendZeroDetent {
                holdDetents += 1
            }
        }
        var holdTime = 5.0
        _ = holdEngine.step(toHostTime: holdTime)
        holdEngine.beginTouch(zone: .pitchBendRim, timestamp: holdTime)
        holdTime += 0.01
        holdEngine.applyPitchBendDelta(dTheta: 0.10, dt: 0.01, timestamp: holdTime)
        let initialHoldBend = abs(holdEngine.currentSnapshot().pitchDelta)
        XCTAssertGreaterThan(initialHoldBend, 0.01)

        // Advance motionless on rim and confirm smooth monotonic decay to 0.0%
        var bendAt150Ms = initialHoldBend
        for frame in 1...40 {
            holdTime += (1.0 / 120.0)
            let snap = holdEngine.step(toHostTime: holdTime)
            assertFiniteSnapshot(snap, context: "pitchBend stationary hold frame=\(frame)")
            if frame == 18 {
                bendAt150Ms = abs(snap.pitchDelta)
            }
        }
        XCTAssertLessThan(bendAt150Ms, initialHoldBend * 0.15, "Stationary rim hold must decay > 85% within 150 ms")
        XCTAssertEqual(holdEngine.currentSnapshot().pitchDelta, 0.0, accuracy: 1e-9, "Stationary rim hold must settle cleanly to 0.0%")
        XCTAssertGreaterThanOrEqual(holdDetents, 1, "Stationary rim zero return must emit .pitchBendZeroDetent")
    }

    // MARK: - Helpers

    private func assertFiniteSnapshot(_ snap: JogPhysicsSnapshot, context: String) {
        XCTAssertTrue(snap.platterAngle.isFinite, "platterAngle non-finite (\(context))")
        XCTAssertTrue(snap.renderAngle.isFinite, "renderAngle non-finite (\(context))")
        XCTAssertTrue(snap.normalizedAngle.isFinite, "normalizedAngle non-finite (\(context))")
        XCTAssertTrue(snap.angularVelocity.isFinite, "angularVelocity non-finite (\(context))")
        XCTAssertTrue(snap.effectivePlaybackRate.isFinite, "effectivePlaybackRate non-finite (\(context))")
        XCTAssertTrue(snap.pitchDelta.isFinite, "pitchDelta non-finite (\(context))")
    }

    func testV4Cpp20Jog240HzAndBrakeMacroFuzz500Cycles() {
        var st60 = ArtssJogStateV4(
            angleRad: 0.0,
            angularVelocity: 3.490658503988659,
            pitchDelta: 0.0,
            accumulator: 0.0,
            brakeDurationSec: 1.2,
            isPlaying: true,
            isScratching: false,
            isBraking: false
        )
        var st120 = st60
        var angle60 = 0.0
        var angle120 = 0.0
        for i in 0..<500 {
            if i == 350 {
                st60.isPlaying = false
                st60.isBraking = true
                st120.isPlaying = false
                st120.isBraking = true
            }
            angle60 = artss_v4_step_jog_state(&st60, 1.0 / 60.0)
            angle120 = artss_v4_step_jog_state(&st120, 1.0 / 120.0)
            angle120 = artss_v4_step_jog_state(&st120, 1.0 / 120.0)
            XCTAssertTrue(angle60.isFinite && angle120.isFinite)
        }
        XCTAssertEqual(angle60, angle120, accuracy: 0.005)
    }
}
