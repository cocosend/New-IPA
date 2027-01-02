import Foundation
import AVFoundation
import QuartzCore
import Capacitor

/// Dual-circuit `AVAudioSession` host plugin preventing collisions with `WebKit.GPU`.
///
/// Key invariants:
/// - All `AVAudioSession` mutations run strictly on a dedicated serial `DispatchQueue`.
/// - Passive `.ambient` parking NEVER calls `setActive(true)` (eliminates false self-interruptions).
/// - `beginPlayback` transitions to exclusive `.playback` (options `[]`, no `.mixWithOthers`)
///   and calls `setActive(true)` BEFORE JS starts Web Audio playback.
/// - Background `pausePlayback` uses a token-guarded 4-second delayed release with
///   `.notifyOthersOnDeactivation` (cancelled automatically if playback resumes within 4 s).
@objc(ArtssAudioSessionPlugin)
public final class ArtssAudioSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ArtssAudioSessionPlugin"
    public let jsName = "ArtssAudioSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "parkAmbient", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "beginPlayback", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pausePlayback", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
    ]

    private let sessionQueue = DispatchQueue(label: "artss.audio.session", qos: .userInitiated)
    private var generationToken: UInt64 = 0
    private var currentState: String = "ambient_parked"
    private var isActive: Bool = false
    private var foregroundHandoverUntil: CFTimeInterval = 0
    private var observers: [NSObjectProtocol] = []

    public override func load() {
        super.load()
        registerObservers()
        // Passively park in .ambient without setActive(true) at startup
        sessionQueue.async { [weak self] in
            self?.parkAmbientInternal()
        }
    }

    deinit {
        for token in observers {
            NotificationCenter.default.removeObserver(token)
        }
        observers.removeAll()
    }

    private func registerObservers() {
        let nc = NotificationCenter.default
        let interruptToken = nc.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: nil
        ) { [weak self] notification in
            self?.handleInterruption(notification)
        }

        let routeToken = nc.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance(),
            queue: nil
        ) { [weak self] notification in
            self?.handleRouteChange(notification)
        }

        let resetToken = nc.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.handleMediaServicesReset()
        }

        observers = [interruptToken, routeToken, resetToken]
    }

    private func configurePlaybackSessionInternal(activate: Bool) throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, options: [.allowBluetoothA2DP])
        try session.setPreferredSampleRate(48000.0)
        try session.setPreferredIOBufferDuration(0.005)
        if activate {
            try session.setActive(true)
        }
    }

    private func parkAmbientInternal() {
        if LockFreeScratchAudioEngine.isRunningUnderXCTest {
            currentState = "ambient_parked"
            isActive = false
            return
        }
        let session = AVAudioSession.sharedInstance()
        if session.category == .playback && isActive {
            return
        }
        do {
            // Prepare .playback route with 48 kHz / 0.005 s without forcing activation until playback starts
            try configurePlaybackSessionInternal(activate: false)
            currentState = "ambient_parked"
            isActive = false
        } catch {
            // Preserve current state cleanly without throwing across the bridge
        }
    }

    @objc public func parkAmbient(_ call: CAPPluginCall) {
        sessionQueue.async { [weak self] in
            guard let self = self else {
                call.resolve(["state": "ambient_parked", "active": false])
                return
            }
            self.generationToken &+= 1
            self.parkAmbientInternal()
            call.resolve([
                "state": self.currentState,
                "active": self.isActive,
                "token": Int(self.generationToken & 0x7FFF_FFFF),
            ])
        }
    }

    @objc public func beginPlayback(_ call: CAPPluginCall) {
        sessionQueue.async { [weak self] in
            guard let self = self else {
                call.resolve(["state": "error", "active": false])
                return
            }
            self.generationToken &+= 1
            // Guard brief WebKit.GPU handover window so startup buffering never fires false pause
            self.foregroundHandoverUntil = CACurrentMediaTime() + 2.5
            let session = AVAudioSession.sharedInstance()
            if self.currentState == "playback_active" && self.isActive && session.category == .playback {
                call.resolve([
                    "state": self.currentState,
                    "active": true,
                    "token": Int(self.generationToken & 0x7FFF_FFFF),
                ])
                return
            }
            do {
                try self.configurePlaybackSessionInternal(activate: true)
                self.currentState = "playback_active"
                self.isActive = true
                call.resolve([
                    "state": self.currentState,
                    "active": true,
                    "token": Int(self.generationToken & 0x7FFF_FFFF),
                ])
            } catch {
                self.currentState = "error"
                self.isActive = false
                call.reject("AVAudioSession beginPlayback failed: \(error.localizedDescription)")
            }
        }
    }

    @objc public func pausePlayback(_ call: CAPPluginCall) {
        let inBackground = call.getBool("inBackground") ?? false
        sessionQueue.async { [weak self] in
            guard let self = self else {
                call.resolve(["state": "paused_warm", "active": false])
                return
            }
            self.generationToken &+= 1
            let scheduledToken = self.generationToken

            if !inBackground {
                // Keep session warm in foreground so rapid play/pause never self-interrupts
                self.currentState = "playback_warm"
                call.resolve([
                    "state": self.currentState,
                    "active": self.isActive,
                    "token": Int(scheduledToken & 0x7FFF_FFFF),
                ])
                return
            }

            self.currentState = "background_release_pending"
            call.resolve([
                "state": self.currentState,
                "active": self.isActive,
                "token": Int(scheduledToken & 0x7FFF_FFFF),
            ])

            // Delayed 4-second release (cancelled if beginPlayback increments generationToken)
            self.sessionQueue.asyncAfter(deadline: .now() + 4.0) { [weak self] in
                guard let self = self, self.generationToken == scheduledToken else { return }
                let session = AVAudioSession.sharedInstance()
                do {
                    try session.setActive(false, options: .notifyOthersOnDeactivation)
                } catch {
                    // Best-effort deactivation
                }
                self.parkAmbientInternal()
            }
        }
    }

    @objc public func getStatus(_ call: CAPPluginCall) {
        sessionQueue.async { [weak self] in
            guard let self = self else {
                call.resolve(["state": "ambient_parked", "active": false])
                return
            }
            call.resolve([
                "state": self.currentState,
                "active": self.isActive,
                "category": AVAudioSession.sharedInstance().category.rawValue,
                "token": Int(self.generationToken & 0x7FFF_FFFF),
            ])
        }
    }

    private func handleInterruption(_ notification: Notification) {
        guard
            let userInfo = notification.userInfo,
            let rawType = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: rawType)
        else {
            return
        }

        sessionQueue.async { [weak self] in
            guard let self = self else { return }
            switch type {
            case .began:
                // Ignore transient WebKit.GPU handover interruption during foreground startup
                if CACurrentMediaTime() < self.foregroundHandoverUntil && self.currentState == "playback_active" {
                    return
                }
                self.generationToken &+= 1
                self.isActive = false
                self.currentState = "interrupted"
                self.notifyListeners("interruption", data: [
                    "type": "began",
                    "shouldResume": false,
                ])
            case .ended:
                let rawOpts = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                let opts = AVAudioSession.InterruptionOptions(rawValue: rawOpts)
                let shouldResume = opts.contains(.shouldResume) || self.currentState == "interrupted"
                if shouldResume && !LockFreeScratchAudioEngine.isRunningUnderXCTest {
                    try? self.configurePlaybackSessionInternal(activate: true)
                    self.isActive = true
                    self.currentState = "playback_active"
                    LockFreeScratchAudioEngine.shared.reconfigureAndRestartEngine()
                } else {
                    self.currentState = shouldResume ? "playback_warm" : "ambient_parked"
                }
                self.notifyListeners("interruption", data: [
                    "type": "ended",
                    "shouldResume": shouldResume,
                ])
            @unknown default:
                break
            }
        }
    }

    private func handleRouteChange(_ notification: Notification) {
        guard
            let userInfo = notification.userInfo,
            let rawReason = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
            let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason)
        else {
            return
        }

        sessionQueue.async { [weak self] in
            guard let self = self else { return }
            self.generationToken &+= 1
            if !LockFreeScratchAudioEngine.isRunningUnderXCTest && (self.isActive || self.currentState == "playback_active" || self.currentState == "playback_warm") {
                try? self.configurePlaybackSessionInternal(activate: true)
                LockFreeScratchAudioEngine.shared.reconfigureAndRestartEngine()
            }
            if reason == .oldDeviceUnavailable {
                self.notifyListeners("routeChange", data: [
                    "reason": "oldDeviceUnavailable",
                    "shouldPause": false,
                ])
            } else if reason == .newDeviceAvailable || reason == .override || reason == .categoryChange {
                self.notifyListeners("routeChange", data: [
                    "reason": "routeChanged",
                    "shouldPause": false,
                ])
            }
        }
    }

    private func handleMediaServicesReset() {
        sessionQueue.async { [weak self] in
            guard let self = self else { return }
            self.generationToken &+= 1
            self.isActive = false
            self.currentState = "ambient_parked"
            if !LockFreeScratchAudioEngine.isRunningUnderXCTest {
                try? self.configurePlaybackSessionInternal(activate: true)
                LockFreeScratchAudioEngine.shared.reconfigureAndRestartEngine()
            }
            self.notifyListeners("mediaServicesReset", data: [:])
        }
    }
}
