import SwiftUI
import UIKit

// MARK: - UIColor / Color Exact Hex & Display P3 Extensions

public extension UIColor {
    /// Parses a 6-digit RGB hex string (e.g. `#E5E5EA` or `E5E5EA`) with strictly opaque alpha `1.0`.
    convenience init(hex: String, displayP3: Bool = false) {
        let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var value: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&value)

        let r = CGFloat((value >> 16) & 0xFF) / 255.0
        let g = CGFloat((value >> 8) & 0xFF) / 255.0
        let b = CGFloat(value & 0xFF) / 255.0

        if displayP3 {
            self.init(displayP3Red: r, green: g, blue: b, alpha: 1.0)
        } else {
            self.init(red: r, green: g, blue: b, alpha: 1.0)
        }
    }
}

public extension Color {
    /// Creates an opaque sRGB SwiftUI Color (opacity strictly 1.0).
    init(srgbHex: String) {
        let cleaned = srgbHex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var value: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&value)

        let r = Double((value >> 16) & 0xFF) / 255.0
        let g = Double((value >> 8) & 0xFF) / 255.0
        let b = Double(value & 0xFF) / 255.0

        self.init(.sRGB, red: r, green: g, blue: b, opacity: 1.0)
    }

    /// Creates an opaque wide-gamut Display P3 SwiftUI Color (opacity strictly 1.0).
    init(displayP3Hex: String) {
        let cleaned = displayP3Hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var value: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&value)

        let r = Double((value >> 16) & 0xFF) / 255.0
        let g = Double((value >> 8) & 0xFF) / 255.0
        let b = Double(value & 0xFF) / 255.0

        self.init(.displayP3, red: r, green: g, blue: b, opacity: 1.0)
    }
}

// MARK: - Swiss Minimalism Pure White Design Tokens

/// Strict Swiss-minimalist Pure White Studio design tokens.
/// Every background surface enforces opacity 1.0 to block iOS 15–26 Dark Mode
/// and Liquid Glass material refraction.
public enum AppShellDesignTokens {
    // Opaque Pure White Surfaces
    public static let canvasPrimaryHex = "#FFFFFF"
    public static let surfaceElevatedHex = "#FAFAFA"
    public static let surfacePressedHex = "#F2F2F7"
    public static let surfacePillActiveHex = "#0A0A0C"
    public static let hairlineStrokeHex = "#E5E5EA"
    public static let inkPrimaryHex = "#0A0A0C"
    public static let inkSecondaryHex = "#6E6E73"

    // Display P3 Accents
    public static let accentDeckAHex = "#00C2FF"
    public static let accentDeckBCrimsonHex = "#FF1744"
    public static let accentDeckBVioletHex = "#A200FF"

    // Display P3 Performance Pad LED Strip Accents
    public static let accentCueHex = "#FF9500"
    public static let accentLoopHex = "#00C853"
    public static let accentBeatJumpHex = "#00B0FF"
    public static let accentFxHex = "#9D00FF"

    // SwiftUI Colors (opacity 1.0 enforced)
    public static let canvasPrimary = Color.white.opacity(1.0)
    public static let surfaceElevated = Color(srgbHex: surfaceElevatedHex)
    public static let surfacePressed = Color(srgbHex: surfacePressedHex)
    public static let surfacePillActive = Color(srgbHex: surfacePillActiveHex)
    public static let surfacePillActiveInk = Color.white.opacity(1.0)
    public static let hairlineStroke = Color(srgbHex: hairlineStrokeHex)
    public static let inkPrimary = Color(srgbHex: inkPrimaryHex)
    public static let inkSecondary = Color(srgbHex: inkSecondaryHex)

    /// Display P3 Electric Cyan (`#00C2FF` in `.displayP3`)
    public static let accentDeckA = Color(displayP3Hex: accentDeckAHex)
    /// Display P3 Vivid Crimson (`#FF1744` in `.displayP3`)
    public static let accentDeckB = Color(displayP3Hex: accentDeckBCrimsonHex)
    /// Display P3 Electric Violet (`#A200FF` in `.displayP3`)
    public static let accentDeckBViolet = Color(displayP3Hex: accentDeckBVioletHex)

    /// Display P3 Performance Pad Accents (Hot Cue / Auto Loop / Beat Jump / FX Macro)
    public static let accentCue = Color(displayP3Hex: accentCueHex)
    public static let accentLoop = Color(displayP3Hex: accentLoopHex)
    public static let accentBeatJump = Color(displayP3Hex: accentBeatJumpHex)
    public static let accentFx = Color(displayP3Hex: accentFxHex)

    // Display P3 RGB Waveform Frequency Bands (High-contrast on #FFFFFF)
    public static let waveformLowP3 = Color(displayP3Hex: "#FF1744")
    public static let waveformMidP3 = Color(displayP3Hex: "#A200FF")
    public static let waveformHighP3 = Color(displayP3Hex: "#00C2FF")

    // UIKit Colors (strictly opaque)
    public static let uiCanvasPrimary = UIColor.white
    public static let uiSurfaceElevated = UIColor(hex: surfaceElevatedHex)
    public static let uiSurfacePressed = UIColor(hex: surfacePressedHex)
    public static let uiHairlineStroke = UIColor(hex: hairlineStrokeHex)
    public static let uiInkPrimary = UIColor(hex: inkPrimaryHex)
    public static let uiInkSecondary = UIColor(hex: inkSecondaryHex)
    public static let uiAccentDeckA = UIColor(hex: accentDeckAHex, displayP3: true)
    public static let uiAccentDeckB = UIColor(hex: accentDeckBCrimsonHex, displayP3: true)
    public static let uiAccentDeckBViolet = UIColor(hex: accentDeckBVioletHex, displayP3: true)
    public static let uiAccentCue = UIColor(hex: accentCueHex, displayP3: true)
    public static let uiAccentLoop = UIColor(hex: accentLoopHex, displayP3: true)
    public static let uiAccentBeatJump = UIColor(hex: accentBeatJumpHex, displayP3: true)
    public static let uiAccentFx = UIColor(hex: accentFxHex, displayP3: true)

    // Geometry
    public static let hairlineWidth: CGFloat = 0.5
    public static let capsuleCornerRadius: CGFloat = 14.0
    public static let cardCornerRadius: CGFloat = 16.0
    public static let horizontalPadding: CGFloat = 16.0
}

// MARK: - Typography (SF Pro Display / SF Mono + monospacedDigit)

public enum AppShellTypography {
    public static let screenTitle = Font.system(size: 16, weight: .semibold, design: .default)
    public static let sectionLabel = Font.system(size: 11, weight: .semibold, design: .default)
    public static let segmentLabel = Font.system(size: 12, weight: .semibold, design: .default)
    public static let bodyPrimary = Font.system(size: 14, weight: .medium, design: .default)
    public static let technicalCaption = Font.system(size: 11, weight: .regular, design: .monospaced)
    public static let bpmReadout = Font.system(size: 15, weight: .semibold, design: .monospaced)
    public static let timecodeReadout = Font.system(size: 11, weight: .medium, design: .monospaced)
    public static let pitchReadout = Font.system(size: 11, weight: .semibold, design: .monospaced)
    public static let buildFingerprint = Font.system(size: 11, weight: .medium, design: .monospaced)
}

// MARK: - AppShellTheme (Pure White Studio Variants Only)

/// Outer shell theme identity.
/// Strictly Pure White (`#FFFFFF`) studio variants only — zero dark, grey, or mixed themes.
/// Architecturally isolated from `JogSkin`.
public enum AppShellThemeVariant: String, CaseIterable, Identifiable, Sendable, Equatable {
    case pureWhiteMinimal = "pure_white_minimal"
    case pureWhiteTechnicalGrid = "pure_white_technical_grid"
    case pureWhiteMonoInk = "pure_white_mono_ink"

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .pureWhiteMinimal:
            return "Pure White Studio"
        case .pureWhiteTechnicalGrid:
            return "Pure White Technical Grid"
        case .pureWhiteMonoInk:
            return "Pure White Mono Ink"
        }
    }

    public var subtitle: String {
        switch self {
        case .pureWhiteMinimal:
            return "#FFFFFF · Чистая студия · P3 Cyan / Crimson"
        case .pureWhiteTechnicalGrid:
            return "#FFFFFF · Сетка 0.5pt · P3 Cyan / Violet"
        case .pureWhiteMonoInk:
            return "#FFFFFF · Монохромный инк · #0A0A0C"
        }
    }

    /// Always strictly opaque `#FFFFFF`.
    public var canvasColor: Color {
        AppShellDesignTokens.canvasPrimary
    }

    /// Always strictly opaque `#FAFAFA`.
    public var elevatedSurfaceColor: Color {
        AppShellDesignTokens.surfaceElevated
    }

    public var showsTechnicalGrid: Bool {
        self == .pureWhiteTechnicalGrid
    }

    public var deckAAccent: Color {
        switch self {
        case .pureWhiteMinimal, .pureWhiteTechnicalGrid:
            return AppShellDesignTokens.accentDeckA
        case .pureWhiteMonoInk:
            return AppShellDesignTokens.inkPrimary
        }
    }

    public var deckBAccent: Color {
        switch self {
        case .pureWhiteMinimal:
            return AppShellDesignTokens.accentDeckB
        case .pureWhiteTechnicalGrid:
            return AppShellDesignTokens.accentDeckBViolet
        case .pureWhiteMonoInk:
            return AppShellDesignTokens.inkPrimary
        }
    }
}

/// Single source of truth for the outer application shell theme.
/// Has zero coupling to `JogSkin` state or platter rendering.
@MainActor
public final class AppShellThemeStore: ObservableObject {
    private static let storageKey = "artss.appShell.themeVariant.v1"

    @Published public private(set) var activeVariant: AppShellThemeVariant

    private let userDefaults: UserDefaults

    public init(userDefaults: UserDefaults = .standard) {
        self.userDefaults = userDefaults
        if let savedRaw = userDefaults.string(forKey: Self.storageKey),
           let parsed = AppShellThemeVariant(rawValue: savedRaw) {
            self.activeVariant = parsed
        } else {
            self.activeVariant = .pureWhiteMinimal
        }
    }

    public func select(_ variant: AppShellThemeVariant) {
        guard activeVariant != variant else { return }
        activeVariant = variant
        userDefaults.set(variant.rawValue, forKey: Self.storageKey)
    }
}

// MARK: - UIKit Opaque Pure White Chrome & Window Enforcement

public enum AppShellAppearance {
    /// Enforces opaque `#FFFFFF` backgrounds and `0.5 pt` `#E5E5EA` dividers across
    /// `UINavigationBar` and `UITabBar`, preventing system materials and Liquid Glass.
    @MainActor
    public static func applyOpaquePureWhiteChrome() {
        let navAppearance = UINavigationBarAppearance()
        navAppearance.configureWithOpaqueBackground()
        navAppearance.backgroundColor = AppShellDesignTokens.uiCanvasPrimary
        navAppearance.shadowColor = AppShellDesignTokens.uiHairlineStroke
        navAppearance.titleTextAttributes = [
            .foregroundColor: AppShellDesignTokens.uiInkPrimary
        ]
        navAppearance.largeTitleTextAttributes = [
            .foregroundColor: AppShellDesignTokens.uiInkPrimary
        ]

        let navBar = UINavigationBar.appearance()
        navBar.standardAppearance = navAppearance
        navBar.compactAppearance = navAppearance
        navBar.scrollEdgeAppearance = navAppearance
        if #available(iOS 15.0, *) {
            navBar.compactScrollEdgeAppearance = navAppearance
        }
        navBar.isTranslucent = false
        navBar.barTintColor = AppShellDesignTokens.uiCanvasPrimary
        navBar.tintColor = AppShellDesignTokens.uiInkPrimary
        navBar.overrideUserInterfaceStyle = .light

        let tabAppearance = UITabBarAppearance()
        tabAppearance.configureWithOpaqueBackground()
        tabAppearance.backgroundColor = AppShellDesignTokens.uiCanvasPrimary
        tabAppearance.shadowColor = AppShellDesignTokens.uiHairlineStroke

        let tabBar = UITabBar.appearance()
        tabBar.standardAppearance = tabAppearance
        if #available(iOS 15.0, *) {
            tabBar.scrollEdgeAppearance = tabAppearance
        }
        tabBar.isTranslucent = false
        tabBar.barTintColor = AppShellDesignTokens.uiCanvasPrimary
        tabBar.tintColor = AppShellDesignTokens.uiInkPrimary
        tabBar.unselectedItemTintColor = AppShellDesignTokens.uiInkSecondary
        tabBar.overrideUserInterfaceStyle = .light

        let toolbarAppearance = UIToolbarAppearance()
        toolbarAppearance.configureWithOpaqueBackground()
        toolbarAppearance.backgroundColor = AppShellDesignTokens.uiCanvasPrimary
        toolbarAppearance.shadowColor = AppShellDesignTokens.uiHairlineStroke

        let toolbar = UIToolbar.appearance()
        toolbar.standardAppearance = toolbarAppearance
        toolbar.compactAppearance = toolbarAppearance
        if #available(iOS 15.0, *) {
            toolbar.scrollEdgeAppearance = toolbarAppearance
            toolbar.compactScrollEdgeAppearance = toolbarAppearance
        }
        toolbar.isTranslucent = false
        toolbar.barTintColor = AppShellDesignTokens.uiCanvasPrimary
        toolbar.tintColor = AppShellDesignTokens.uiInkPrimary
        toolbar.overrideUserInterfaceStyle = .light
    }

    /// Forces every connected `UIWindow` to permanent Light Mode and opaque `#FFFFFF`.
    @MainActor
    public static func enforcePureWhiteWindow(_ window: UIWindow) {
        window.overrideUserInterfaceStyle = .light
        window.backgroundColor = .white
        window.isOpaque = true
    }
}

// MARK: - Pure White Root SwiftUI Modifier

public struct PureWhiteShellRootModifier: ViewModifier {
    public init() {}

    public func body(content: Content) -> some View {
        let base = content
            .preferredColorScheme(.light)
            .scrollContentBackground(.hidden)
            .background(AppShellDesignTokens.canvasPrimary.ignoresSafeArea())
            .toolbarBackground(AppShellDesignTokens.canvasPrimary, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.light, for: .navigationBar)
            .toolbarBackground(AppShellDesignTokens.canvasPrimary, for: .bottomBar)
            .toolbarColorScheme(.light, for: .bottomBar)

        if #available(iOS 16.4, *) {
            base.presentationBackground(AppShellDesignTokens.canvasPrimary)
        } else {
            base
        }
    }
}

public extension View {
    /// Applies non-negotiable Pure White (`#FFFFFF`) opacity 1.0, Light Mode lock,
    /// and disables system material / Liquid Glass backgrounds.
    func pureWhiteShellSurface() -> some View {
        modifier(PureWhiteShellRootModifier())
    }
}
