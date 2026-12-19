import Foundation
import UIKit
import Capacitor

/// Native Taptic Engine plugin wired to `HapticsService` via `registerNativeHapticsBridge()`.
/// Uses iOS 17.5+ `UIImpactFeedbackGenerator(style:view:)` (replacing deprecated `init(style:)`)
/// with a safe fallback for iOS 15.0–17.4.
@objc(ArtssHapticsPlugin)
public final class ArtssHapticsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ArtssHapticsPlugin"
    public let jsName = "ArtssHaptics"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "prepare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "impact", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isSupported", returnType: CAPPluginReturnPromise),
    ]

    private var generators: [String: UIImpactFeedbackGenerator] = [:]

    private static func mapStyle(_ raw: String) -> UIImpactFeedbackGenerator.FeedbackStyle {
        switch raw {
        case "light":
            return .light
        case "rigid":
            return .rigid
        case "soft":
            return .soft
        default:
            return .medium
        }
    }

    private func generator(for styleKey: String) -> UIImpactFeedbackGenerator {
        if let existing = generators[styleKey] {
            return existing
        }
        let style = Self.mapStyle(styleKey)
        let gen: UIImpactFeedbackGenerator
        if #available(iOS 17.5, *), let targetView = bridge?.webView ?? bridge?.viewController?.view {
            gen = UIImpactFeedbackGenerator(style: style, view: targetView)
        } else {
            gen = UIImpactFeedbackGenerator(style: style)
        }
        generators[styleKey] = gen
        return gen
    }

    @objc public func isSupported(_ call: CAPPluginCall) {
        let supported = UIDevice.current.userInterfaceIdiom == .phone
        call.resolve(["supported": supported])
    }

    @objc public func prepare(_ call: CAPPluginCall) {
        let styleKey = call.getString("style") ?? "medium"
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.resolve()
                return
            }
            self.generator(for: styleKey).prepare()
            call.resolve()
        }
    }

    @objc public func impact(_ call: CAPPluginCall) {
        let styleKey = call.getString("style") ?? "medium"
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.resolve()
                return
            }
            let gen = self.generator(for: styleKey)
            gen.impactOccurred()
            // Re-arm immediately for the next touch event
            gen.prepare()
            call.resolve()
        }
    }
}
