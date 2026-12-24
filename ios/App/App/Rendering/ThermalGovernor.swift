import Foundation
import Metal
import QuartzCore

/// Render quality profile governed by thermal state and Low Power Mode.
public struct ThermalRenderProfile: Equatable, Sendable {
    public enum Mode: String, Equatable, Sendable {
        case nominal
        case throttled
    }

    public let mode: Mode
    public let maxFrameRate: Float
    public let preferredSampleCount: Int
    public let preferredPixelFormat: MTLPixelFormat
    public let edrCap: Float
    public let isLowPower: Bool

    public static let nominal = ThermalRenderProfile(
        mode: .nominal,
        maxFrameRate: 120,
        preferredSampleCount: 4,
        preferredPixelFormat: .rgba16Float,
        edrCap: 2.2,
        isLowPower: false
    )

    public static func throttled(isLowPower: Bool) -> ThermalRenderProfile {
        #if targetEnvironment(simulator)
        let format: MTLPixelFormat = .rgba16Float
        #else
        let format: MTLPixelFormat = .bgr10_xr
        #endif
        return ThermalRenderProfile(
            mode: .throttled,
            maxFrameRate: 60,
            preferredSampleCount: 2,
            preferredPixelFormat: format,
            edrCap: 1.35,
            isLowPower: isLowPower
        )
    }
}

/// Adaptive thermal & power governor with >= 10.0 s recovery hysteresis to prevent
/// rapid 120 Hz <-> 60 Hz / MSAA oscillation at thermal boundaries.
public final class ThermalGovernor {
    public static let shared = ThermalGovernor()
    public static let recoveryHysteresisSeconds: TimeInterval = 10.0

    private let lock = NSLock()
    private var _currentProfile: ThermalRenderProfile = .nominal
    private var coolDownStartedAt: CFTimeInterval?
    private var recoveryTimer: DispatchSourceTimer?
    private var listeners: [UUID: (ThermalRenderProfile) -> Void] = [:]

    private let processInfo: ProcessInfo
    private let notificationCenter: NotificationCenter
    private var observers: [NSObjectProtocol] = []

    public init(
        processInfo: ProcessInfo = .processInfo,
        notificationCenter: NotificationCenter = .default
    ) {
        self.processInfo = processInfo
        self.notificationCenter = notificationCenter
        evaluateImmediate(initialBoot: true)

        let thermalObs = notificationCenter.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.evaluateImmediate(initialBoot: false)
        }

        let powerObs = notificationCenter.addObserver(
            forName: Notification.Name.NSProcessInfoPowerStateDidChange,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.evaluateImmediate(initialBoot: false)
        }

        observers = [thermalObs, powerObs]
    }

    deinit {
        for obs in observers {
            notificationCenter.removeObserver(obs)
        }
        cancelRecoveryTimerLocked()
    }

    public var currentProfile: ThermalRenderProfile {
        lock.lock()
        defer { lock.unlock() }
        return _currentProfile
    }

    @discardableResult
    public func addObserver(_ handler: @escaping (ThermalRenderProfile) -> Void) -> UUID {
        let token = UUID()
        lock.lock()
        listeners[token] = handler
        let snapshot = _currentProfile
        lock.unlock()
        handler(snapshot)
        return token
    }

    public func removeObserver(_ token: UUID) {
        lock.lock()
        listeners.removeValue(forKey: token)
        lock.unlock()
    }

    private func evaluateImmediate(initialBoot: Bool) {
        let thermalState = processInfo.thermalState
        let lowPower = processInfo.isLowPowerModeEnabled
        let needsThrottle = (thermalState == .serious || thermalState == .critical || lowPower)

        var profileToBroadcast: ThermalRenderProfile?
        var snapshotListeners: [(ThermalRenderProfile) -> Void] = []

        lock.lock()
        if needsThrottle {
            coolDownStartedAt = nil
            cancelRecoveryTimerLocked()
            let next = ThermalRenderProfile.throttled(isLowPower: lowPower)
            if _currentProfile != next {
                _currentProfile = next
                profileToBroadcast = next
                snapshotListeners = Array(listeners.values)
            }
        } else if initialBoot {
            coolDownStartedAt = nil
            cancelRecoveryTimerLocked()
            _currentProfile = .nominal
        } else if _currentProfile.mode == .throttled {
            // Require continuous >= 10.0 s in nominal/fair + non-LowPower before upgrading back.
            let now = CACurrentMediaTime()
            if let started = coolDownStartedAt {
                if now - started >= Self.recoveryHysteresisSeconds {
                    coolDownStartedAt = nil
                    cancelRecoveryTimerLocked()
                    _currentProfile = .nominal
                    profileToBroadcast = .nominal
                    snapshotListeners = Array(listeners.values)
                }
            } else {
                coolDownStartedAt = now
                scheduleRecoveryCheckLocked()
            }
        }
        lock.unlock()

        if let next = profileToBroadcast {
            DispatchQueue.main.async {
                for cb in snapshotListeners {
                    cb(next)
                }
            }
        }
    }

    private func scheduleRecoveryCheckLocked() {
        cancelRecoveryTimerLocked()
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(
            deadline: .now() + Self.recoveryHysteresisSeconds + 0.05,
            leeway: .milliseconds(250)
        )
        timer.setEventHandler { [weak self] in
            self?.evaluateImmediate(initialBoot: false)
        }
        recoveryTimer = timer
        timer.resume()
    }

    private func cancelRecoveryTimerLocked() {
        recoveryTimer?.cancel()
        recoveryTimer = nil
    }
}
