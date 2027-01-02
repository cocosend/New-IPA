import Foundation
import Metal
import UIKit

/// Immutable build identity parsed from `Bundle.main.infoDictionary`.
/// Displays exact `ARTSS DJ v<shortVersion> · Build <buildNumber> · #<shortSha>` inside Setup & About.
public struct BuildFingerprint: Equatable, Sendable {
    public static let localFallback = "dev-local"
    public static let defaultShortVersion = "4.2.0"
    public static let defaultBuildNumber = "1"

    public let shortVersion: String
    public let buildNumber: String
    public let fingerprint: String
    public let bundleId: String

    public init(infoDictionary: [String: Any]? = Bundle.main.infoDictionary) {
        let rawShort = (infoDictionary?["CFBundleShortVersionString"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawBuild = (infoDictionary?["CFBundleVersion"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawFingerprint = (infoDictionary?["AppBuildFingerprint"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawBundleId = (infoDictionary?["CFBundleIdentifier"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)

        self.shortVersion = Self.sanitizedValue(rawShort, fallback: Self.defaultShortVersion)
        self.buildNumber = Self.sanitizedValue(rawBuild, fallback: Self.defaultBuildNumber)
        self.fingerprint = Self.sanitizedValue(rawFingerprint, fallback: Self.localFallback)
        self.bundleId = Self.sanitizedValue(rawBundleId, fallback: "com.artss.djcreator")
    }

    public static var current: BuildFingerprint {
        BuildFingerprint(infoDictionary: Bundle.main.infoDictionary)
    }

    public var shortCommitSha: String {
        let parts = fingerprint.split(separator: "-")
        if parts.count >= 2, parts[1].count >= 6 {
            return String(parts[1].prefix(7))
        }
        return fingerprint == Self.localFallback ? "local" : String(fingerprint.prefix(7))
    }

    public var metalBackendLabel: String {
        MetalBackendPreferences.supportsMetal4(device: MTLCreateSystemDefaultDevice()) ? "Metal 4" : "Metal 3"
    }

    @MainActor
    public var displayFpsLabel: String {
        UIScreen.main.maximumFramesPerSecond >= 120 ? "120Hz" : "60Hz"
    }

    /// Exact build badge required in Setup / About UI.
    public var formattedExactBadge: String {
        "ARTSS DJ v\(shortVersion) · Build \(buildNumber) · #\(shortCommitSha)"
    }

    /// Compact non-intrusive version pill inside Setup header.
    public var formattedCompactPill: String {
        "v\(shortVersion) · #\(shortCommitSha)"
    }

    /// Monospace build identity string rendered at the footer of Settings.
    public var formattedBuildIdLine: String {
        "BUILD_ID: \(fingerprint)"
    }

    /// Compact release version string paired with the build fingerprint.
    public var formattedVersionLine: String {
        "v\(shortVersion) (\(buildNumber))"
    }

    @MainActor
    public var fullPassportSummary: String {
        [
            formattedExactBadge,
            "AppBuildFingerprint: \(fingerprint)",
            "Metal Backend: \(metalBackendLabel) (\(displayFpsLabel))",
            "Audio Engine: C++20 · 48kHz",
            "Bundle ID: \(bundleId)",
        ].joined(separator: "\n")
    }

    private static func sanitizedValue(_ raw: String?, fallback: String) -> String {
        guard let value = raw, !value.isEmpty else {
            return fallback
        }
        if value.hasPrefix("$(") && value.hasSuffix(")") {
            return fallback
        }
        return value
    }
}
