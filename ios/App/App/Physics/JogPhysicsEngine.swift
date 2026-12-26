import Foundation

// MARK: - Touch Zones & Mechanical Events (Stage 4 -> Stage 5 Hooks)

/// Dual-zone physical touch classification matching the visual platter geometry.
public enum JogTouchZone: UInt32, Equatable, Sendable {
    /// Inner vinyl platter (`r <= 0.82 * R`): 1:1 direct kinematic lock, zero LERP lag.
    case vinylScratch = 0
    /// Outer metallic rim (`0.82 * R < r <= 1.05 * R`): temporary ±8% pitch bend without stopping playback.
    case pitchBendRim = 1
}

/// Zero-allocation value-type mechanical event stream for Stage 5 CoreAudio & CoreHaptics.
public enum JogMechanicalEvent: Equatable, Sendable {
    case platterGrabbed
    case platterReleased
    /// Emitted when the platter crosses the 12 o'clock cue marker (`2π` boundary). `direction`: `+1` CW, `-1` CCW.
    case cueMarkerCrossed(direction: Int)
    /// Emitted on delicate grid detents during slow manual scrubbing (`0.05 < |omega| < 2.2 rad/s`).
    case slowScrubBeatTick(stepIndex: Int)
    /// Emitted when pitch bend or rim nudge snaps cleanly back to `0.0`.
    case pitchBendZeroDetent
}

/// Immutable, value-type physics snapshot consumed by `MetalJogRenderer` (GPU) and Stage 5 audio/haptics.
public struct JogPhysicsSnapshot: Equatable, Sendable {
    /// Continuous unwrapped platter angle in radians.
    public let platterAngle: Double
    /// Presentation angle in radians (`platterAngle + predictedAngleOffset` during 1:1 scratch,
    /// or projected to the latest host time during free spin).
    public let renderAngle: Double
    /// Wrapped presentation angle strictly in `[0, 2π)`.
    public let normalizedAngle: Double
    /// Instantaneous angular velocity in `rad/s` (clamped to `[-85.0, +85.0]`).
    public let angularVelocity: Double
    /// Effective playback rate ratio (`angularVelocity / omega0`); negative in reverse, `0.0` at full stop.
    public let effectivePlaybackRate: Double
    /// Combined pitch delta (`pitchFactor + pitchBendDelta`).
    public let pitchDelta: Double
    /// Active touch zone if a finger is currently captured on this deck.
    public let activeZone: JogTouchZone?
    /// True when the direct-drive motor is energized (deck playing).
    public let isPlaying: Bool
    /// True while a finger is captured in either `.vinylScratch` or `.pitchBendRim`.
    public let isTouching: Bool
    /// True only while a finger holds the inner `.vinylScratch` platter.
    public let isScratching: Bool
    /// Last host timestamp stepped by the integrator.
    public let hostTimeSeconds: Double

    public init(
        platterAngle: Double,
        renderAngle: Double,
        normalizedAngle: Double,
        angularVelocity: Double,
        effectivePlaybackRate: Double,
        pitchDelta: Double,
        activeZone: JogTouchZone?,
        isPlaying: Bool,
        isTouching: Bool,
        isScratching: Bool,
        hostTimeSeconds: Double
    ) {
        self.platterAngle = platterAngle
        self.renderAngle = renderAngle
        self.normalizedAngle = normalizedAngle
        self.angularVelocity = angularVelocity
        self.effectivePlaybackRate = effectivePlaybackRate
        self.pitchDelta = pitchDelta
        self.activeZone = activeZone
        self.isPlaying = isPlaying
        self.isTouching = isTouching
        self.isScratching = isScratching
        self.hostTimeSeconds = hostTimeSeconds
    }
}

// MARK: - 240 Hz Deterministic Direct-Drive & Slipmat Physics Engine

/// Deterministic 240 Hz turntable & CDJ platter physics engine:
/// - **Zero LERP lag during scratch:** direct 1:1 kinematic lock (`platterAngle += dTheta`) on `.vinylScratch`.
/// - **Fixed 240 Hz timestep (`fixedDt = 1/240`):** identical trajectories across 60 Hz & 120 Hz screens.
/// - **Direct-drive motor (`tauMotor = 0.1167 s`):** crisp 0 → 95% spin-up in ~350 ms with zero overshoot.
/// - **Slipmat backspin (`tauBackspin = 0.65 s`) + Coulomb stiction (`|omega| < 0.08 rad/s`).**
/// - **Zero heap allocations** in touch & frame hot paths, full `isFinite` NaN/Inf sanitization.
public final class JogPhysicsEngine {
    // MARK: - Physical Constants

    /// Fixed physics step: 240 Hz (`4.1667 ms`).
    public static let fixedDt: Double = 1.0 / 240.0
    /// Maximum frame delta clamp to prevent spiral-of-death jumps after app backgrounding.
    public static let maxFrameDt: Double = 0.05
    /// Nominal 33⅓ RPM angular velocity (`2π / 1.8 s = 3.490658503988659 rad/s`).
    public static let omega0: Double = 3.490658503988659
    /// Direct-drive motor time constant (`0.1167 s` → 95% spin-up in ~350 ms).
    public static let tauMotor: Double = 0.1167
    /// Direct-drive motor gain (`kMotor = 1 / tauMotor ≈ 8.56898 s⁻¹`).
    public static let kMotor: Double = 1.0 / tauMotor
    /// Slipmat free-coast decay constant (`0.65 s`).
    public static let tauBackspin: Double = 0.65
    /// Viscous slipmat drag coefficient (`muSlip = 1 / tauBackspin ≈ 1.53846 s⁻¹`).
    public static let muSlip: Double = 1.0 / tauBackspin
    /// Coulomb dry-friction stop threshold when unpowered (`0.08 rad/s`).
    public static let coulombStopThreshold: Double = 0.08
    /// Coulomb dry deceleration applied below `coulombStopThreshold` to guarantee crisp `0.0` rest.
    public static let coulombDeceleration: Double = 1.6
    /// Hard safety clamp for angular velocity (`±85.0 rad/s`).
    public static let maxAngularVelocity: Double = 85.0
    /// Micro-tremor deadzone when finger is stationary at rest (`0.002 rad`).
    public static let deadzoneRad: Double = 0.002
    /// Maximum temporary pitch bend delta from outer rim (`±8%`).
    public static let maxPitchBendDelta: Double = 0.08
    /// Maximum allowed pitch fader range (`±50%`, default club range `±8%`).
    public static let maxPitchFactor: Double = 0.50
    /// Sliding coalesced velocity window for clean backspin release (`16 ms`, strictly in 12–18 ms).
    public static let releaseWindowSeconds: Double = 0.016
    /// Backspin detection threshold above/below motor target (`6.0 rad/s`).
    public static let backspinThreshold: Double = 6.0
    /// Reverse throw threshold triggering slipmat coast even while motor is energized (`-2.0 rad/s`).
    public static let reverseBackspinThreshold: Double = -2.0
    /// Re-engagement band where motor smoothly catches a decelerating backspin.
    public static let motorCatchBand: Double = 4.5
    /// Safety clamp on UIKit predicted touch angle offset (`±0.35 rad`).
    public static let maxPredictedOffsetRad: Double = 0.35
    /// Slow-scrub beat tick grid resolution (16 tactile detents per revolution).
    public static let slowScrubStepsPerRev: Double = 16.0

    private static let twoPi: Double = Double.pi * 2.0
    private static let ringCapacity: Int = 16

    private struct VelocitySample {
        var dTheta: Double = 0.0
        var dt: Double = 0.0
        var timestamp: Double = 0.0
    }

    // MARK: - Mechanical Event & Lock-Free Audio Sinks (Stage 5 Hooks)

    /// Synchronous value-type event callback invoked with zero heap allocations.
    public var onMechanicalEvent: ((JogMechanicalEvent) -> Void)?

    /// Synchronous lock-free physics snapshot callback triggered on touch/transport updates
    /// so coalesced 120–240 Hz input reaches `LockFreeScratchAudioEngine` immediately.
    public var onPhysicsStateChanged: ((JogPhysicsSnapshot) -> Void)?

    // MARK: - Internal State (Single-Threaded / Synchronized)

    private var platterAngle: Double = 0.0
    private var previousPlatterAngle: Double = 0.0
    private var predictedAngleOffset: Double = 0.0
    private var angularVelocity: Double = 0.0

    private var isPlaying: Bool = false
    private var pitchFactor: Double = 0.0
    private var pitchBendDelta: Double = 0.0

    private var activeZone: JogTouchZone?
    private var isScratchResting: Bool = true
    private var restingAccumulatedDelta: Double = 0.0
    private var isInBackspinCoast: Bool = false

    private var accumulator: Double = 0.0
    private var lastStepHostTime: Double?
    private var latestHostTime: Double = 0.0
    private var lastScratchSampleTimestamp: Double = 0.0
    private var lastRimSampleTimestamp: Double = 0.0

    // Fixed-capacity stack-like ring buffer (zero heap allocations on touch events)
    private var releaseSamples: [VelocitySample]
    private var releaseSampleCount: Int = 0
    private var releaseSampleWriteIndex: Int = 0

    // Mechanical event tracking
    private var lastCueRevolutionIndex: Int = 0
    private var lastSlowScrubStepIndex: Int = 0

    public init(initialPlaying: Bool = false, initialPitchFactor: Double = 0.0) {
        self.releaseSamples = Array(repeating: VelocitySample(), count: Self.ringCapacity)
        self.isPlaying = initialPlaying
        self.pitchFactor = Self.clamp(Self.sanitize(initialPitchFactor), -Self.maxPitchFactor, Self.maxPitchFactor)
        if initialPlaying {
            self.angularVelocity = Self.omega0 * (1.0 + self.pitchFactor)
        }
    }

    // MARK: - Transport & Pitch Controls

    public func setPlaying(_ playing: Bool) {
        isPlaying = playing
        if !playing {
            isInBackspinCoast = false
        }
        onPhysicsStateChanged?(makeSnapshot())
    }

    public func setPitchFactor(_ factor: Double) {
        let sanitized = Self.clamp(Self.sanitize(factor), -Self.maxPitchFactor, Self.maxPitchFactor)
        let crossedZero = (pitchFactor != 0.0 && sanitized == 0.0)
            || (pitchFactor < 0.0 && sanitized > 0.0)
            || (pitchFactor > 0.0 && sanitized < 0.0)
        pitchFactor = sanitized
        if crossedZero && abs(sanitized) < 1e-4 {
            onMechanicalEvent?(.pitchBendZeroDetent)
        }
        onPhysicsStateChanged?(makeSnapshot())
    }

    /// Gently aligns the free-spinning presentation phase to the `AVAudioTime` reference angle (< 0.5 ms drift).
    /// Strictly ignored during active touch, 1:1 scratch, or backspin coasting.
    public func nudgePhaseTowardAudio(referenceAngle: Double, maxCorrectionRad: Double = 0.012) {
        guard isPlaying, activeZone == nil, !isInBackspinCoast, referenceAngle.isFinite else { return }
        let targetOmega = currentMotorTargetOmega()
        guard abs(angularVelocity - targetOmega) < 0.15 else { return }

        var diff = (referenceAngle - currentPresentationAngle()).truncatingRemainder(dividingBy: Self.twoPi)
        if diff > Double.pi { diff -= Self.twoPi }
        if diff < -Double.pi { diff += Self.twoPi }
        guard diff.isFinite else { return }

        let correction = Self.clamp(diff * 0.25, -maxCorrectionRad, maxCorrectionRad)
        platterAngle += correction
        previousPlatterAngle += correction
    }

    /// Resets integrator timing baseline (e.g. after returning from app background).
    public func resetClockBaseline() {
        lastStepHostTime = nil
        accumulator = 0.0
    }

    /// Engages a realistic turntable vinyl brake: cuts motor drive so the platter smoothly coasts
    /// to a stop under slipmat drag (`tauBackspin = 0.65 s`) and Coulomb dry stiction.
    public func triggerVinylBrake() {
        isPlaying = false
        isInBackspinCoast = false
        if abs(angularVelocity) < 0.25 {
            angularVelocity = Self.omega0 * 0.65
        }
        onPhysicsStateChanged?(makeSnapshot())
    }

    /// Injects a crisp reverse backspin impulse onto the slipmat while preserving all 240 Hz constants.
    public func triggerBackspinImpulse(impulseVelocity: Double = -38.0) {
        let safeImpulse = Self.clamp(Self.sanitize(impulseVelocity, fallback: -38.0), -Self.maxAngularVelocity, -12.0)
        angularVelocity = safeImpulse
        previousPlatterAngle = platterAngle
        accumulator = 0.0
        isInBackspinCoast = isPlaying
        onMechanicalEvent?(.platterReleased)
        onPhysicsStateChanged?(makeSnapshot())
    }

    // MARK: - High-Precision Touch Input API

    public func beginTouch(zone: JogTouchZone, timestamp: Double) {
        let safeTime = Self.sanitize(timestamp, fallback: latestHostTime)
        activeZone = zone
        predictedAngleOffset = 0.0

        switch zone {
        case .vinylScratch:
            isInBackspinCoast = false
            isScratchResting = true
            restingAccumulatedDelta = 0.0
            angularVelocity = 0.0
            previousPlatterAngle = platterAngle
            accumulator = 0.0
            clearReleaseWindow()
            lastScratchSampleTimestamp = safeTime
            onMechanicalEvent?(.platterGrabbed)

        case .pitchBendRim:
            lastRimSampleTimestamp = safeTime
        }
        onPhysicsStateChanged?(makeSnapshot())
    }

    /// Direct 1:1 kinematic vinyl scratch delta (ZERO LERP smoothing, ZERO algorithmic lag).
    public func applyScratchDelta(dTheta: Double, dt: Double, timestamp: Double) {
        guard activeZone == .vinylScratch else { return }

        let safeDelta = Self.sanitize(dTheta)
        let safeDt = max(Self.sanitize(dt, fallback: Self.fixedDt), 1e-5)
        let safeTime = Self.sanitize(timestamp, fallback: lastScratchSampleTimestamp + safeDt)

        // Every real coalesced sample invalidates any previous frame's predicted offset.
        predictedAngleOffset = 0.0

        if isScratchResting {
            restingAccumulatedDelta += safeDelta
            if abs(restingAccumulatedDelta) < Self.deadzoneRad {
                angularVelocity = 0.0
                onPhysicsStateChanged?(makeSnapshot())
                return
            }
            // Apply full accumulated delta 1:1 so zero phase is lost when exiting rest.
            let unlockedDelta = restingAccumulatedDelta
            restingAccumulatedDelta = 0.0
            isScratchResting = false
            applyDirectPlatterDelta(unlockedDelta, dt: safeDt, timestamp: safeTime)
            onPhysicsStateChanged?(makeSnapshot())
            return
        }

        // Direct 1:1 kinematic lock: exact finger delta with zero smoothing.
        applyDirectPlatterDelta(safeDelta, dt: safeDt, timestamp: safeTime)
        onPhysicsStateChanged?(makeSnapshot())
    }

    /// Outer rim pitch-bend nudge (`±8%` max) without interrupting platter playback.
    public func applyPitchBendDelta(dTheta: Double, dt: Double, timestamp: Double) {
        guard activeZone == .pitchBendRim else { return }

        let safeDelta = Self.sanitize(dTheta)
        let safeDt = max(Self.sanitize(dt, fallback: Self.fixedDt), 1e-5)
        let safeTime = Self.sanitize(timestamp, fallback: lastRimSampleTimestamp + safeDt)
        lastRimSampleTimestamp = safeTime

        let rimOmega = Self.clamp(safeDelta / safeDt, -Self.maxAngularVelocity, Self.maxAngularVelocity)
        // Map comfortable finger rim speed smoothly into [-0.08, +0.08] (±8%).
        let targetBend = Self.clamp(rimOmega / (Self.omega0 * 4.5), -Self.maxPitchBendDelta, Self.maxPitchBendDelta)
        pitchBendDelta = targetBend
        onPhysicsStateChanged?(makeSnapshot())
    }

    /// Sets temporary predicted angle offset strictly for visual presentation during `.vinylScratch`.
    /// Never modifies the integrated `platterAngle`.
    public func setPredictedAngleOffset(_ offset: Double) {
        guard activeZone == .vinylScratch else {
            predictedAngleOffset = 0.0
            return
        }
        let safeOffset = Self.sanitize(offset)
        if isScratchResting && abs(safeOffset) < Self.deadzoneRad {
            predictedAngleOffset = 0.0
            return
        }
        predictedAngleOffset = Self.clamp(safeOffset, -Self.maxPredictedOffsetRad, Self.maxPredictedOffsetRad)
    }

    public func endTouch(timestamp: Double) {
        let safeTime = Self.sanitize(timestamp, fallback: latestHostTime)
        guard let endedZone = activeZone else {
            predictedAngleOffset = 0.0
            return
        }

        activeZone = nil
        predictedAngleOffset = 0.0

        switch endedZone {
        case .vinylScratch:
            let releaseOmega = computeReleaseVelocity(releaseTimestamp: safeTime)
            angularVelocity = Self.clamp(releaseOmega, -Self.maxAngularVelocity, Self.maxAngularVelocity)
            previousPlatterAngle = platterAngle
            accumulator = 0.0
            clearReleaseWindow()
            isScratchResting = true
            restingAccumulatedDelta = 0.0

            if isPlaying {
                let targetOmega = currentMotorTargetOmega()
                if abs(angularVelocity - targetOmega) > Self.backspinThreshold
                    || angularVelocity < Self.reverseBackspinThreshold {
                    isInBackspinCoast = true
                } else {
                    isInBackspinCoast = false
                }
            } else {
                isInBackspinCoast = false
            }
            onMechanicalEvent?(.platterReleased)

        case .pitchBendRim:
            let hadBend = abs(pitchBendDelta) > 1e-5
            pitchBendDelta = 0.0
            if hadBend {
                onMechanicalEvent?(.pitchBendZeroDetent)
            }
        }
        onPhysicsStateChanged?(makeSnapshot())
    }

    public func cancelTouch(timestamp: Double) {
        // On system touch cancel, zero predicted offset and release cleanly without spurious throw velocity.
        clearReleaseWindow()
        endTouch(timestamp: timestamp)
    }

    // MARK: - Fixed-Timestep 240 Hz Simulation

    /// Advances simulation to `hostTime` (ideally `CAMetalDisplayLink.Update.targetPresentationTimestamp`)
    /// using fixed `1/240 s` sub-steps and returns the current snapshot.
    @discardableResult
    public func step(toHostTime hostTime: Double) -> JogPhysicsSnapshot {
        let safeTime = Self.sanitize(hostTime, fallback: latestHostTime)
        let rawDt: Double
        if let prev = lastStepHostTime {
            rawDt = safeTime - prev
        } else {
            rawDt = 0.0
        }
        lastStepHostTime = safeTime
        latestHostTime = safeTime
        return step(deltaTime: rawDt)
    }

    /// Advances simulation by `deltaTime` seconds using fixed `1/240 s` sub-steps.
    @discardableResult
    public func step(deltaTime: Double) -> JogPhysicsSnapshot {
        let clampedDt = Self.clamp(Self.sanitize(deltaTime), 0.0, Self.maxFrameDt)

        if activeZone == .vinylScratch {
            // In 1:1 scratch mode, platter angle is driven strictly by finger deltas.
            // If the finger holds stationary > 22 ms, report zero instantaneous angular velocity.
            if latestHostTime > 0.0 && (latestHostTime - lastScratchSampleTimestamp) > 0.022 {
                angularVelocity = 0.0
            }
            previousPlatterAngle = platterAngle
            accumulator = 0.0
            return makeSnapshot()
        }

        // If finger rests motionless on pitch-bend rim for > 45 ms, return bend gently to 0.
        if activeZone == .pitchBendRim && latestHostTime > 0.0 && (latestHostTime - lastRimSampleTimestamp) > 0.045 {
            let prevBend = pitchBendDelta
            pitchBendDelta *= exp(-clampedDt * 24.0)
            if abs(pitchBendDelta) < 0.0005 {
                pitchBendDelta = 0.0
                if abs(prevBend) >= 0.0005 {
                    onMechanicalEvent?(.pitchBendZeroDetent)
                }
            }
        }

        accumulator += clampedDt
        while accumulator >= Self.fixedDt {
            previousPlatterAngle = platterAngle
            integrateFixedStep(dt: Self.fixedDt)
            accumulator -= Self.fixedDt
        }

        return makeSnapshot()
    }

    /// Read-only snapshot without advancing time.
    public func currentSnapshot() -> JogPhysicsSnapshot {
        makeSnapshot()
    }

    // MARK: - Private Physics Internals

    private func applyDirectPlatterDelta(_ delta: Double, dt: Double, timestamp: Double) {
        let safeDelta = Self.sanitize(delta)
        let oldAngle = platterAngle
        platterAngle += safeDelta
        previousPlatterAngle = platterAngle

        let instOmega = Self.clamp(safeDelta / max(dt, 1e-5), -Self.maxAngularVelocity, Self.maxAngularVelocity)
        angularVelocity = instOmega
        lastScratchSampleTimestamp = timestamp
        pushReleaseSample(dTheta: safeDelta, dt: dt, timestamp: timestamp)

        emitAngularMechanicalEvents(previousAngle: oldAngle, newAngle: platterAngle, velocity: instOmega)
    }

    private func integrateFixedStep(dt: Double) {
        let oldAngle = platterAngle

        if isPlaying {
            let targetOmega = currentMotorTargetOmega()
            if isInBackspinCoast {
                // Slipmat free deceleration until backspin energy falls into motor capture band.
                angularVelocity += (-Self.muSlip * angularVelocity) * dt
                if abs(angularVelocity - targetOmega) <= Self.motorCatchBand && angularVelocity >= -0.35 {
                    isInBackspinCoast = false
                }
            } else {
                // Direct-drive motor differential equation: dOmega/dt = kMotor * (omegaTarget - omega)
                angularVelocity += Self.kMotor * (targetOmega - angularVelocity) * dt
            }
        } else {
            isInBackspinCoast = false
            // Unpowered platter: viscous slipmat drag + Coulomb dry stiction below 0.08 rad/s.
            angularVelocity += (-Self.muSlip * angularVelocity) * dt
            if abs(angularVelocity) < Self.coulombStopThreshold {
                let sign: Double = angularVelocity >= 0.0 ? 1.0 : -1.0
                let nextMagnitude = abs(angularVelocity) - Self.coulombDeceleration * dt
                angularVelocity = nextMagnitude <= 0.002 ? 0.0 : sign * nextMagnitude
            }
        }

        angularVelocity = Self.clamp(Self.sanitize(angularVelocity), -Self.maxAngularVelocity, Self.maxAngularVelocity)
        platterAngle = Self.sanitize(platterAngle + angularVelocity * dt, fallback: oldAngle)

        emitAngularMechanicalEvents(previousAngle: oldAngle, newAngle: platterAngle, velocity: angularVelocity)
    }

    private func currentMotorTargetOmega() -> Double {
        let totalPitch = Self.clamp(pitchFactor + pitchBendDelta, -0.75, 0.75)
        return Self.omega0 * (1.0 + totalPitch)
    }

    private func emitAngularMechanicalEvents(previousAngle: Double, newAngle: Double, velocity: Double) {
        // 1. Cue marker crossing at 2π boundaries
        let revIndex = Int(floor(newAngle / Self.twoPi))
        if revIndex != lastCueRevolutionIndex {
            let direction = revIndex > lastCueRevolutionIndex ? 1 : -1
            lastCueRevolutionIndex = revIndex
            onMechanicalEvent?(.cueMarkerCrossed(direction: direction))
        }

        // 2. Slow-scrub beat detents only during manual scratching at low angular speed
        let absOmega = abs(velocity)
        let scrubStep = Int(floor((newAngle / Self.twoPi) * Self.slowScrubStepsPerRev))
        if activeZone == .vinylScratch && absOmega > 0.05 && absOmega < 2.2 {
            if scrubStep != lastSlowScrubStepIndex {
                lastSlowScrubStepIndex = scrubStep
                onMechanicalEvent?(.slowScrubBeatTick(stepIndex: scrubStep))
            }
        } else {
            lastSlowScrubStepIndex = scrubStep
        }
    }

    private func pushReleaseSample(dTheta: Double, dt: Double, timestamp: Double) {
        releaseSamples[releaseSampleWriteIndex] = VelocitySample(
            dTheta: dTheta,
            dt: dt,
            timestamp: timestamp
        )
        releaseSampleWriteIndex = (releaseSampleWriteIndex + 1) % Self.ringCapacity
        if releaseSampleCount < Self.ringCapacity {
            releaseSampleCount += 1
        }
    }

    private func clearReleaseWindow() {
        releaseSampleCount = 0
        releaseSampleWriteIndex = 0
    }

    /// Computes instantaneous release velocity over the recent 16 ms sliding window of real coalesced samples.
    /// Guarantees `0.0` if the finger held stationary before lifting.
    private func computeReleaseVelocity(releaseTimestamp: Double) -> Double {
        guard releaseSampleCount > 0 else { return 0.0 }
        // If finger paused motionless on platter for > 22 ms before lift, release cleanly at 0.0.
        if (releaseTimestamp - lastScratchSampleTimestamp) > 0.022 {
            return 0.0
        }

        let cutoff = releaseTimestamp - Self.releaseWindowSeconds
        var sumTheta = 0.0
        var sumDt = 0.0
        var validCount = 0

        for idx in 0..<releaseSampleCount {
            let sample = releaseSamples[idx]
            if sample.timestamp >= cutoff {
                sumTheta += sample.dTheta
                sumDt += sample.dt
                validCount += 1
            }
        }

        guard validCount > 0, sumDt > 1e-5 else {
            return 0.0
        }
        let velocity = sumTheta / sumDt
        return Self.clamp(Self.sanitize(velocity), -Self.maxAngularVelocity, Self.maxAngularVelocity)
    }

    private func currentPresentationAngle() -> Double {
        if activeZone == .vinylScratch {
            // 1:1 kinematic lock + predicted touch offset (ZERO interpolation lag)
            return Self.sanitize(platterAngle + predictedAngleOffset, fallback: platterAngle)
        }

        // Project the last fixed-step state forward to the requested host timestamp.
        let alpha = Self.clamp(accumulator / Self.fixedDt, 0.0, 1.0)
        return Self.sanitize(
            platterAngle + (platterAngle - previousPlatterAngle) * alpha,
            fallback: platterAngle
        )
    }

    private func makeSnapshot() -> JogPhysicsSnapshot {
        let isScratching = activeZone == .vinylScratch
        let renderAngle = currentPresentationAngle()

        var normalized = renderAngle.truncatingRemainder(dividingBy: Self.twoPi)
        if normalized < 0.0 {
            normalized += Self.twoPi
        }
        if !normalized.isFinite {
            normalized = 0.0
        }

        let safeOmega = Self.clamp(Self.sanitize(angularVelocity), -Self.maxAngularVelocity, Self.maxAngularVelocity)
        let rate = Self.sanitize(safeOmega / Self.omega0)
        let combinedPitch = Self.clamp(Self.sanitize(pitchFactor + pitchBendDelta), -0.75, 0.75)

        return JogPhysicsSnapshot(
            platterAngle: Self.sanitize(platterAngle),
            renderAngle: renderAngle,
            normalizedAngle: normalized,
            angularVelocity: safeOmega,
            effectivePlaybackRate: rate,
            pitchDelta: combinedPitch,
            activeZone: activeZone,
            isPlaying: isPlaying,
            isTouching: activeZone != nil,
            isScratching: isScratching,
            hostTimeSeconds: latestHostTime
        )
    }

    @inline(__always)
    private static func sanitize(_ value: Double, fallback: Double = 0.0) -> Double {
        value.isFinite ? value : fallback
    }

    @inline(__always)
    private static func clamp(_ value: Double, _ lo: Double, _ hi: Double) -> Double {
        min(max(value, lo), hi)
    }
}
