---
trigger: glob
globs: "*Physics*.swift, *Audio*.swift, *Touch*.swift, *Haptics*.swift, *Scratch*.swift"
description: 1:1 scratch kinematics (zero LERP), 240 Hz integrator, lock-free AVAudioSourceNode, CoreHaptics, and headless CI simulator safety.
---

# 1:1 Scratch Physics, Lock-Free Audio & CoreHaptics Invariants

1. Zero-Lag 1:1 Touch Pipeline (`HighPrecisionJogTouchView`):
   - Handle touches directly in `UIView` (`isMultipleTouchEnabled = true`, `isExclusiveTouch = false`) — NEVER use SwiftUI `DragGesture`.
   - Consume all `event?.coalescedTouches(for: touch)` for exact `dTheta` and `omega = dTheta / dt`; apply `event?.predictedTouches(for: touch)` strictly for current-frame visual compensation and discard on next real touch.
   - Inner platter (`r <= 0.82 * R`, Vinyl Mode): direct 1:1 kinematic lock (`platterAngle += dThetaFinger`, algorithmic lag = 0 ms; static micro-deadband `< 0.002 rad` only when stationary). NEVER apply LERP.
   - Outer rim (`0.82 * R < r <= 1.05 * R`): smooth +/- 8% pitch bend with crisp snap-back on release.
2. Deterministic 240 Hz Integrator (`JogPhysicsEngine`):
   - Fixed substep `dt = 1.0 / 240.0` (`maxDt = 0.05`) ensuring identical trajectories across 60 Hz and 120 Hz displays (`delta < 0.005 rad`).
   - Nominal 33⅓ RPM: `omega0 = 3.490659 rad/s`.
   - Direct-drive motor lock-in: `kMotor = 8.57 s^-1` (`tauMotor = 116.7 ms`, 95% settle ~350 ms).
   - Slipmat backspin decay: `muSlip = 1.54 s^-1` (`tauBackspin = 650 ms`) + Coulomb stop below `|omega| < 0.08 rad/s`.
3. Lock-Free Real-Time Audio (`LockFreeScratchAudioEngine`):
   - Configure `AVAudioSession` (`.playback`, `setPreferredIOBufferDuration(0.0029)` ~128 samples), observe `routeChangeNotification` and `interruptionNotification` for automatic engine recovery.
   - Render bidirectional scratch inside `AVAudioSourceNode` via cubic Hermite spline interpolation + 64-sample de-click ramp.
   - STRICT LOCK-FREE CONTRACT inside render callback: zero locks, zero `DispatchQueue`, zero Swift `actor` hops, zero `Task`, zero ARC/heap allocations. Bridge state via Swift 6 `Synchronization.Atomic` (iOS 18+) or C11 `stdatomic` / pre-allocated SPSC ring buffer.
   - Sync Metal angle to `AVAudioTime.seconds(forHostTime:)` minus `outputLatency` (+ manual Bluetooth A2DP calibration offset).
4. CoreHaptics & Headless Simulator Guard (CRITICAL FOR `macos-26` CI):
   - Always create `CHHapticEngine(audioSession: AVAudioSession.sharedInstance())` with `isMutedForAudio = true` and high-sharpness (`0.80–0.95`) `hapticTransient` detents.
   - ALWAYS check `CHHapticEngine.capabilitiesForHardware().supportsHaptics` before creating/starting haptics.
   - When running under XCTest (`ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil`) or `#if targetEnvironment(simulator)` headless CI, NEVER block app bootstrap with hardware `AVAudioSession.setActive(true)` / `AVAudioEngine.start()` (prevents CoreAudio `AudioConverterService: -302` RPC deadlock `SIGABRT` on `macos-26`).
