# ARTSS DJ CREATOR — Native iOS Audio Setup & WebKit Runtime Guide (Step 3 of 15)

Canonical native iOS configuration reference for running ARTSS DJ CREATOR in Capacitor WKWebView on iOS 16–27 with hardware Silent Switch bypass, background audio survival, and resilience against WebKit GPU-process audio regressions.

---

## 1. Repository `ios/` Audit Snapshot

Current state verified directly in the repository (`ios/App/App/`):

| File | Present | Current Status | Notes |
| --- | --- | --- | --- |
| `ios/App/App/Info.plist` | Yes | Has `UIBackgroundModes` (`audio`), `UIViewControllerBasedStatusBarAppearance` (`true`), `CADisableMinimumFrameDurationOnPhone` (`true`), no `WKAppBoundDomains` | Add `UIStatusBarStyle` -> `UIStatusBarStyleLightContent` when finalizing `#0A0A0C` chrome polish. |
| `ios/App/App/AppDelegate.swift` | Yes | Minimal `SceneDelegate`-based Capacitor lifecycle delegate | Audio session lifecycle is currently coordinated by `ArtssAudioSessionPlugin.swift` (serial queue `.ambient` park + `.playback` activation + interruption/routeChange/mediaServicesReset observers). |
| `ios/App/App/ArtssAudioSessionPlugin.swift` | Yes | Dedicated `AVAudioSession` Capacitor plugin on serial `DispatchQueue` | Works alongside JS `AudioContextHost` (`navigator.audioSession.type = 'playback'` + `#323104` heal). |

---

## 2. Canonical `ios/App/App/Info.plist` Audio & Chrome Keys

Ensure the following keys remain present in `ios/App/App/Info.plist`:

```xml
<!-- Allow continuous DJ playback when screen locks or app enters background -->
<key>UIBackgroundModes</key>
<array>
  <string>audio</string>
</array>

<!-- Lock status bar appearance to light text over #0A0A0C obsidian surface -->
<key>UIViewControllerBasedStatusBarAppearance</key>
<true/>
<key>UIStatusBarStyle</key>
<string>UIStatusBarStyleLightContent</string>
```

### CRITICAL WARNING — `WKAppBoundDomains`

**DO NOT** add `WKAppBoundDomains` to `Info.plist` unless you explicitly configure `limitsNavigationsToAppBoundDomains: true` and validate every Capacitor scheme (`capacitor://localhost`, `artss-crate://`). Adding `WKAppBoundDomains` without `limitsNavigationsToAppBoundDomains: true` breaks Capacitor's native script injection bridge (`window.Capacitor.Plugins` fails to initialize, leaving `Filesystem`, `Preferences`, `App`, and `ArtssAudioSession` unreachable).

---

## 3. Canonical `ios/App/App/AppDelegate.swift` `AVAudioSession` Template

If bootstrapping without `ArtssAudioSessionPlugin` (or adding early-launch `.playback` activation before the WebView mounts), configure `AVAudioSession` in `AppDelegate.swift`:

```swift
import UIKit
import AVFoundation
import Capacitor

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    private var audioObservers: [NSObjectProtocol] = []

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        configureAudioSession()
        registerAudioSessionObservers()
        return true
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            // Exclusive .playback bypasses the physical iPhone Silent Switch
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
        } catch {
            NSLog("[ARTSS] AVAudioSession activation failed: \(error.localizedDescription)")
        }
    }

    private func registerAudioSessionObservers() {
        let nc = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()

        let interruptionObserver = nc.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: session,
            queue: .main
        ) { [weak self] notification in
            guard
                let userInfo = notification.userInfo,
                let rawType = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
                let type = AVAudioSession.InterruptionType(rawValue: rawType)
            else { return }

            if type == .ended {
                let rawOptions = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                let options = AVAudioSession.InterruptionOptions(rawValue: rawOptions)
                if options.contains(.shouldResume) {
                    self?.configureAudioSession()
                }
            }
        }

        let routeObserver = nc.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: session,
            queue: .main
        ) { notification in
            guard
                let userInfo = notification.userInfo,
                let rawReason = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
                let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason)
            else { return }

            if reason == .oldDeviceUnavailable {
                // Headphones / Bluetooth output disconnected — JS layer pauses decks cleanly
                NotificationCenter.default.post(name: Notification.Name("ArtssRouteOldDeviceUnavailable"), object: nil)
            }
        }

        audioObservers = [interruptionObserver, routeObserver]
    }
}
```

> **Note:** When `ArtssAudioSessionPlugin.swift` is registered (current repository default), keep all `AVAudioSession` mutations coordinated through its serial `DispatchQueue` so `WebKit.GPU` and `AppDelegate` never race on category activation.

---

## 4. WebKit Bug #323104 — GPU Process Audio Session Desync

- **Root Cause (iOS 18+):** When the system `WebKit.GPU` process restarts in background or under memory pressure, `RemoteAudioSessionProxy` resets its native category to `AVAudioSessionCategoryAmbient` (muted whenever the physical iPhone Silent Switch is enabled). However, the WebContent process retains its cached `m_category = 'playback'` value and silently drops redundant `navigator.audioSession.type = 'playback'` assignments without sending IPC to `WebKit.GPU`.
- **Software Fix (`AudioContextHost.healIosAudioSession()`):**
  1. Debounced (`250 ms`, bypassable with `{ force: true }`) and triggered automatically on foreground return (`appStateChange(isActive: true)` and `visibilitychange -> visible`, unless `suspendByApp()` is active).
  2. Writes `navigator.audioSession.type = 'ambient'` synchronously, yields a macrotask (`setTimeout(..., 0)`), then writes `navigator.audioSession.type = 'playback'`, forcing two `SetCategory` IPC transitions and re-syncing `RemoteAudioSessionProxy`.
  3. Calls `ctx.resume()` and triggers a 1-sample zero-amplitude `AudioBufferSourceNode` (`onended -> disconnect()`) to wake the hardware render pipeline.

---

## 5. Engineering Note: iOS/iPadOS 26.x RunningBoard Freeze (WebKit Bugzilla #321511)

- **Reference:** WebKit Bugzilla **#321511** / Capacitor Discussion **#8569** (RunningBoard / WKWebView suspend-resume freeze on iOS/iPadOS 26.x).
- **Behavior:** After multi-hour background suspension, RunningBoard can leave the `WKWebView` WebContent process frozen upon foreground return **without** firing `webViewWebContentProcessDidTerminate`, rendering in-page JavaScript self-recovery impossible until the OS kills or the user relaunches the app.
- **Architectural Mitigation:** Never rely exclusively on in-memory session state across long background suspensions. Crash-Safe session checkpoint persistence (Step 13, backed by `NativeFileStore` in `Directory.Data` + atomic `Preferences`) guarantees instant deck/track/cue/crossfader restoration on relaunch.
