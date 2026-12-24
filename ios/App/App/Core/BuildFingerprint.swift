import Foundation

/// Immutable build identity parsed from `Bundle.main.infoDictionary`.
/// Displays `BUILD_ID: <AppBuildFingerprint>` in Settings so fresh device builds
/// can be verified immediately on physical hardware.
public struct BuildFingerprint: Equatable, Sendable {
    public static let localFallback = "dev-local"
    public static let defaultShortVersion = "1.0"
    public static let defaultBuildNumber = "1"

    public let shortVersion: String
    public let buildNumber: String
    public let fingerprint: String

    public init(infoDictionary: [String: Any]? = Bundle.main.infoDictionary) {
        let rawShort = (infoDictionary?["CFBundleShortVersionString"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawBuild = (infoDictionary?["CFBundleVersion"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawFingerprint = (infoDictionary?["AppBuildFingerprint"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)

        self.shortVersion = Self.sanitizedValue(rawShort, fallback: Self.defaultShortVersion)
        self.buildNumber = Self.sanitizedValue(rawBuild, fallback: Self.defaultBuildNumber)
        self.fingerprint = Self.sanitizedValue(rawFingerprint, fallback: Self.localFallback)
    }

    public static var current: BuildFingerprint {
        BuildFingerprint(infoDictionary: Bundle.main.infoDictionary)
    }

    /// Monospace build identity string rendered at the footer of Settings.
    public var formattedBuildIdLine: String {
        "BUILD_ID: \(fingerprint)"
    }

    /// Compact release version string paired with the build fingerprint.
    public var formattedVersionLine: String {
        "v\(shortVersion) (\(buildNumber))"
    }

    private static func sanitizedValue(_ raw: String?, fallback: String) -> String {
        guard let value = raw, !value.isEmpty else {
            return fallback
        }
        // Guard against unresolved Xcode build-setting placeholders like `$(APP_BUILD_FINGERPRINT)`.
        if value.hasPrefix("$(") && value.hasSuffix(")") {
            return fallback
        }
        return value
    }
}
