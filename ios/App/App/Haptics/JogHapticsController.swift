import AVFoundation
import Combine
import CoreHaptics
import Foundation
import QuartzCore
import UIKit

/// Calibrated Taptic Engine tactile profiles for Performance Pads.
public enum PadHapticStyle: String, CaseIterable, Sendable, Equatable {
    case cue
    case loop
    case jump
    case macro
    case clear
}

/// Mechanical Taptic Engine feedback controller synchronized with `JogPhysicsEngine` events.
///
/// Architectural guarantees:
/// - Shares `AVAudioSession.sharedInstance()` via `CHHapticEngine(audioSession:)` with
///   `isMutedForAudio = true` so haptics NEVER duck or interrupt `AVAudioEngine`.
/// - Rate-limits high-frequency cue/scrub ticks during fast backspins (`>= 28 ms` / `>= 22 ms`)
///   so the Taptic Engine never saturates.
/// - Recovers cleanly via `stoppedHandler`, `resetHandler`, and `didBecomeActiveNotification`.
public final class JogHapticsController: ObservableObject, @unchecked Sendable {
    public static let shared = JogHapticsController()

    public static let baseHapticSharpness: Float = 0.85
    private static let enabledDefaultsKey = "artss.haptics.enabled"
    private static let cueMinIntervalSeconds: CFTimeInterval = 0.028
    private static let slowScrubMinIntervalSeconds: CFTimeInterval = 0.022

    @Published public var isEnabled: Bool {
        didSet {
            userDefaults.set(isEnabled, forKey: Self.enabledDefaultsKey)
            if isEnabled {
                restartEngineIfNeeded()
            }
        }
    }

    public let supportsHaptics: Bool

    private let userDefaults: UserDefaults
    private var engine: CHHapticEngine?
    private var needsRestart: Bool = true
    private var lastCueTimestamp: CFTimeInterval = 0.0
    private var lastScrubTickTimestamp: CFTimeInterval = 0.0
    private var activeObserver: NSObjectProtocol?

    public init(userDefaults: UserDefaults = .standard) {
        self.userDefaults = userDefaults
        if userDefaults.object(forKey: Self.enabledDefaultsKey) == nil {
            self.isEnabled = true
        } else {
            self.isEnabled = userDefaults.bool(forKey: Self.enabledDefaultsKey)
        }
        self.supportsHaptics = CHHapticEngine.capabilitiesForHardware().supportsHaptics

        installLifecycleObserver()
        if supportsHaptics && isEnabled && !LockFreeScratchAudioEngine.isRunningUnderXCTest {
            createAndStartEngine()
        }
    }

    deinit {
        if let observer = activeObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        engine?.stop(completionHandler: nil)
    }

    // MARK: - Mechanical Event Handling (Stage 4 -> Stage 5)

    /// Translates `JogMechanicalEvent` into calibrated mechanical Taptic Engine transients.
    public func handle(_ event: JogMechanicalEvent) {
        guard isEnabled, supportsHaptics else { return }

        let now = CACurrentMediaTime()
        switch event {
        case .platterGrabbed:
            playTransient(intensity: 0.65, sharpness: Self.baseHapticSharpness)

        case .platterReleased:
            playTransient(intensity: 0.42, sharpness: 0.80)

        case .cueMarkerCrossed:
            guard (now - lastCueTimestamp) >= Self.cueMinIntervalSeconds else { return }
            lastCueTimestamp = now
            playTransient(intensity: 0.52, sharpness: 0.90)

        case .slowScrubBeatTick:
            guard (now - lastScrubTickTimestamp) >= Self.slowScrubMinIntervalSeconds else { return }
            lastScrubTickTimestamp = now
            playTransient(intensity: 0.32, sharpness: Self.baseHapticSharpness)

        case .pitchBendZeroDetent:
            playTransient(intensity: 0.72, sharpness: 0.92)
        }
    }

    /// Emits a short, crisp mechanical Taptic click for Performance Pads without ducking audio.
    public func triggerPadImpact(style: PadHapticStyle) {
        guard isEnabled, supportsHaptics else { return }

        switch style {
        case .cue:
            playTransient(intensity: 0.68, sharpness: 0.90)
        case .loop:
            playTransient(intensity: 0.64, sharpness: 0.88)
        case .jump:
            playTransient(intensity: 0.68, sharpness: 0.92)
        case .macro:
            playTransient(intensity: 0.72, sharpness: 0.86)
        case .clear:
            playDoubleTransient(intensity: 0.40, sharpness: 0.78, spacing: 0.055)
        }
    }

    public func restartEngineIfNeeded() {
        guard isEnabled, supportsHaptics, !LockFreeScratchAudioEngine.isRunningUnderXCTest else { return }
        if engine == nil {
            createAndStartEngine()
            return
        }
        guard needsRestart else { return }
        do {
            try engine?.start()
            needsRestart = false
        } catch {
            needsRestart = true
        }
    }

    // MARK: - CoreHaptics Engine Setup & Recovery

    private func createAndStartEngine() {
        guard supportsHaptics, !LockFreeScratchAudioEngine.isRunningUnderXCTest else { return }
        do {
            let hapticEngine = try CHHapticEngine(audioSession: AVAudioSession.sharedInstance())
            hapticEngine.isMutedForAudio = true
            hapticEngine.isAutoShutdownEnabled = true

            hapticEngine.stoppedHandler = { [weak self] _ in
                self?.needsRestart = true
            }

            hapticEngine.resetHandler = { [weak self] in
                guard let self = self else { return }
                self.needsRestart = true
                DispatchQueue.main.async { [weak self] in
                    self?.restartEngineIfNeeded()
                }
            }

            try hapticEngine.start()
            self.engine = hapticEngine
            self.needsRestart = false
        } catch {
            self.engine = nil
            self.needsRestart = true
        }
    }

    private func playTransient(intensity: Float, sharpness: Float) {
        if needsRestart || engine == nil {
            restartEngineIfNeeded()
        }
        guard let engine = engine, !needsRestart else { return }

        let safeIntensity = min(max(intensity, 0.0), 1.0)
        let safeSharpness = min(max(sharpness, 0.0), 1.0)

        let intensityParam = CHHapticEventParameter(parameterID: .hapticIntensity, value: safeIntensity)
        let sharpnessParam = CHHapticEventParameter(parameterID: .hapticSharpness, value: safeSharpness)
        let event = CHHapticEvent(
            eventType: .hapticTransient,
            parameters: [intensityParam, sharpnessParam],
            relativeTime: 0.0
        )

        do {
            let pattern = try CHHapticPattern(events: [event], parameters: [])
            let player = try engine.makePlayer(with: pattern)
            try player.start(atTime: CHHapticTimeImmediate)
        } catch {
            needsRestart = true
        }
    }

    private func playDoubleTransient(intensity: Float, sharpness: Float, spacing: TimeInterval) {
        if needsRestart || engine == nil {
            restartEngineIfNeeded()
        }
        guard let engine = engine, !needsRestart else { return }

        let safeIntensity = min(max(intensity, 0.0), 1.0)
        let safeSharpness = min(max(sharpness, 0.0), 1.0)
        let pInt = CHHapticEventParameter(parameterID: .hapticIntensity, value: safeIntensity)
        let pSharp = CHHapticEventParameter(parameterID: .hapticSharpness, value: safeSharpness)

        let first = CHHapticEvent(eventType: .hapticTransient, parameters: [pInt, pSharp], relativeTime: 0.0)
        let second = CHHapticEvent(eventType: .hapticTransient, parameters: [pInt, pSharp], relativeTime: max(spacing, 0.02))

        do {
            let pattern = try CHHapticPattern(events: [first, second], parameters: [])
            let player = try engine.makePlayer(with: pattern)
            try player.start(atTime: CHHapticTimeImmediate)
        } catch {
            needsRestart = true
        }
    }

    private func installLifecycleObserver() {
        activeObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.restartEngineIfNeeded()
        }
    }
}
