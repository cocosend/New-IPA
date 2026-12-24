import SwiftUI
import simd

// MARK: - Deck Side

public enum JogDeckSide: UInt32, CaseIterable, Identifiable, Sendable, Equatable, Codable {
    case deckA = 0
    case deckB = 1

    public var id: UInt32 { rawValue }

    public var label: String {
        switch self {
        case .deckA: return "A"
        case .deckB: return "B"
        }
    }
}

// MARK: - Strictly 4 Canonical Jog Families

/// Canonical catalog of strictly 4 jog skin families.
/// Integer `rawValue` maps 1:1 to `JogFrameUniforms.skinFamilyId` in `JogShaders.metal`.
public enum JogSkinFamily: UInt32, CaseIterable, Identifiable, Sendable, Equatable, Codable {
    case silkFlow = 0
    case autoCluster = 1
    case miniDiscNeon = 2
    case miniDiscObsidian = 3

    public var id: UInt32 { rawValue }

    public var title: String {
        switch self {
        case .silkFlow:
            return "Silk Flow"
        case .autoCluster:
            return "Auto Cluster"
        case .miniDiscNeon:
            return "MiniDisc Neon Prism"
        case .miniDiscObsidian:
            return "MiniDisc Obsidian Mono"
        }
    }

    public var summary: String {
        switch self {
        case .silkFlow:
            return "Шёлковые диски с P3/EDR бустом · A: Crimson / B: Ultraviolet"
        case .autoCluster:
            return "Приборные шкалы + карбон 2×2 · A: Eco Pro / B: Sport"
        case .miniDiscNeon:
            return "Полупрозрачные неоновые картриджи · 7 цветов Display P3"
        case .miniDiscObsidian:
            return "Дымчатый монохром · чёрная шторка · радиальная сталь"
        }
    }

    public var badgeText: String {
        switch self {
        case .silkFlow: return "P3 SILK"
        case .autoCluster: return "CARBON 2×2"
        case .miniDiscNeon: return "7 NEON P3"
        case .miniDiscObsidian: return "MONO STEEL"
        }
    }

    /// MSL fragment function name inside `JogShaders.metal` for per-frame dynamic pass.
    public var metalFragmentFunctionName: String {
        switch self {
        case .silkFlow:
            return "jogSilkFlowFragment"
        case .autoCluster:
            return "jogAutoClusterFragment"
        case .miniDiscNeon:
            return "jogMiniDiscNeonFragment"
        case .miniDiscObsidian:
            return "jogMiniDiscObsidianFragment"
        }
    }

    /// MSL fragment function name inside `JogShaders.metal` for one-time GPU static baking.
    public var metalBakeFunctionName: String {
        switch self {
        case .silkFlow:
            return "jogBakeSilkFlowFragment"
        case .autoCluster:
            return "jogBakeAutoClusterFragment"
        case .miniDiscNeon:
            return "jogBakeMiniDiscNeonFragment"
        case .miniDiscObsidian:
            return "jogBakeMiniDiscObsidianFragment"
        }
    }
}

// MARK: - Family Sub-Variants

/// 2 saved silk presets with Display P3 / EDR boost.
public enum SilkFlowVariant: UInt32, CaseIterable, Identifiable, Sendable, Equatable, Codable {
    case silkCrimson = 0
    case silkUltraviolet = 1

    public var id: UInt32 { rawValue }

    public var title: String {
        switch self {
        case .silkCrimson: return "Silk Crimson"
        case .silkUltraviolet: return "Silk Ultraviolet"
        }
    }

    public var subtitle: String {
        switch self {
        case .silkCrimson: return "Рубиново-огненный шёлк · голубой центр A"
        case .silkUltraviolet: return "Ультрафиолетово-маджентовый шёлк · оранжевый центр B"
        }
    }
}

/// 2 automotive gauge cluster presets.
public enum AutoClusterVariant: UInt32, CaseIterable, Identifiable, Sendable, Equatable, Codable {
    case autoEcoPro = 0
    case autoSport = 1

    public var id: UInt32 { rawValue }

    public var title: String {
        switch self {
        case .autoEcoPro: return "Auto Eco Pro"
        case .autoSport: return "Auto Sport"
        }
    }

    public var subtitle: String {
        switch self {
        case .autoEcoPro: return "Спидометр 0..160 · Electric Ice-Cyan · карбон 2×2"
        case .autoSport: return "Тахометр 1..7 + отсечка · Crimson Red · карбон 2×2"
        }
    }
}

/// Strictly 7 ultra-bright translucent MiniDisc Neon Prism colors.
public enum MiniDiscNeonColor: UInt32, CaseIterable, Identifiable, Sendable, Equatable, Codable {
    case hotPink = 0
    case electricCyan = 1
    case acidEmerald = 2
    case ultravioletPurple = 3
    case solarYellow = 4
    case crimsonRed = 5
    case tangerineOrange = 6

    public var id: UInt32 { rawValue }

    public var title: String {
        switch self {
        case .hotPink: return "Hot Pink"
        case .electricCyan: return "Electric Cyan"
        case .acidEmerald: return "Acid Emerald"
        case .ultravioletPurple: return "Ultraviolet Purple"
        case .solarYellow: return "Solar Yellow"
        case .crimsonRed: return "Crimson Red"
        case .tangerineOrange: return "Tangerine Orange"
        }
    }

    public var swatchHexP3: String {
        switch self {
        case .hotPink: return "#FF1493"
        case .electricCyan: return "#00E5FF"
        case .acidEmerald: return "#00F57A"
        case .ultravioletPurple: return "#A200FF"
        case .solarYellow: return "#FFE600"
        case .crimsonRed: return "#FF1744"
        case .tangerineOrange: return "#FF6D00"
        }
    }

    public var swatchColor: Color {
        Color(displayP3Hex: swatchHexP3)
    }
}

// MARK: - Linear Extended Display P3 Material Parameters

/// Linear-space Display P3 colors & EDR multiplier consumed directly by `JogFrameUniforms`.
public struct JogSkinLinearP3Palette: Equatable, Sendable {
    public let primaryColorP3: SIMD4<Float>
    public let secondaryColorP3: SIMD4<Float>
    public let emissiveAccentP3: SIMD4<Float>
    public let edrMultiplier: Float

    public init(
        primaryColorP3: SIMD4<Float>,
        secondaryColorP3: SIMD4<Float>,
        emissiveAccentP3: SIMD4<Float>,
        edrMultiplier: Float
    ) {
        self.primaryColorP3 = primaryColorP3
        self.secondaryColorP3 = secondaryColorP3
        self.emissiveAccentP3 = emissiveAccentP3
        self.edrMultiplier = edrMultiplier
    }
}

// MARK: - Per-Deck Selection Value

/// Complete resolved selection for a single deck's jog skin.
public struct JogSkinSelection: Equatable, Sendable, Codable {
    public var family: JogSkinFamily
    public var silkVariant: SilkFlowVariant
    public var autoVariant: AutoClusterVariant
    public var miniDiscColor: MiniDiscNeonColor

    public init(
        family: JogSkinFamily,
        silkVariant: SilkFlowVariant = .silkCrimson,
        autoVariant: AutoClusterVariant = .autoEcoPro,
        miniDiscColor: MiniDiscNeonColor = .electricCyan
    ) {
        self.family = family
        self.silkVariant = silkVariant
        self.autoVariant = autoVariant
        self.miniDiscColor = miniDiscColor
    }

    public var variantId: UInt32 {
        switch family {
        case .silkFlow:
            return silkVariant.rawValue
        case .autoCluster:
            return autoVariant.rawValue
        case .miniDiscNeon:
            return miniDiscColor.rawValue
        case .miniDiscObsidian:
            return 0
        }
    }

    public var displayName: String {
        switch family {
        case .silkFlow:
            return silkVariant.title
        case .autoCluster:
            return autoVariant.title
        case .miniDiscNeon:
            return "MiniDisc · \(miniDiscColor.title)"
        case .miniDiscObsidian:
            return "MiniDisc Obsidian"
        }
    }

    public var palette: JogSkinLinearP3Palette {
        JogSkinCatalog.palette(for: self)
    }

    public var previewSwatchColor: Color {
        switch family {
        case .silkFlow:
            return silkVariant == .silkCrimson
                ? Color(displayP3Hex: "#FF1744")
                : Color(displayP3Hex: "#A200FF")
        case .autoCluster:
            return autoVariant == .autoEcoPro
                ? Color(displayP3Hex: "#00C2FF")
                : Color(displayP3Hex: "#FF1744")
        case .miniDiscNeon:
            return miniDiscColor.swatchColor
        case .miniDiscObsidian:
            return Color(srgbHex: "#1C1C1E")
        }
    }
}

// MARK: - Canonical Catalog (Strictly 4 Families)

public enum JogSkinCatalog {
    /// Strictly 4 canonical families (`allFamilies.count == 4`).
    public static let allFamilies: [JogSkinFamily] = [
        .silkFlow,
        .autoCluster,
        .miniDiscNeon,
        .miniDiscObsidian
    ]

    /// Strictly 7 neon MiniDisc colors (`allMiniDiscNeonColors.count == 7`).
    public static let allMiniDiscNeonColors: [MiniDiscNeonColor] = MiniDiscNeonColor.allCases

    /// Returns the canonical paired selection for Deck A or Deck B when selecting a family.
    public static func pairedSelection(
        for family: JogSkinFamily,
        deck: JogDeckSide,
        miniDiscColorOverride: MiniDiscNeonColor? = nil
    ) -> JogSkinSelection {
        let defaultSilk: SilkFlowVariant = (deck == .deckA) ? .silkCrimson : .silkUltraviolet
        let defaultAuto: AutoClusterVariant = (deck == .deckA) ? .autoEcoPro : .autoSport
        let defaultNeon: MiniDiscNeonColor = miniDiscColorOverride
            ?? ((deck == .deckA) ? .electricCyan : .hotPink)

        return JogSkinSelection(
            family: family,
            silkVariant: defaultSilk,
            autoVariant: defaultAuto,
            miniDiscColor: defaultNeon
        )
    }

    /// Default initial setup: Silk Flow paired (`silkCrimson` on Deck A, `silkUltraviolet` on Deck B).
    public static let defaultDeckA = pairedSelection(for: .silkFlow, deck: .deckA)
    public static let defaultDeckB = pairedSelection(for: .silkFlow, deck: .deckB)

    /// Linear Display P3 material parameters and EDR multipliers for each skin.
    public static func palette(for selection: JogSkinSelection) -> JogSkinLinearP3Palette {
        switch selection.family {
        case .silkFlow:
            switch selection.silkVariant {
            case .silkCrimson:
                // Ruby-fire silk primary + warm crimson secondary + electric cyan Deck A hub accent
                return JogSkinLinearP3Palette(
                    primaryColorP3: SIMD4<Float>(0.92, 0.03, 0.14, 1.0),
                    secondaryColorP3: SIMD4<Float>(0.36, 0.01, 0.05, 1.0),
                    emissiveAccentP3: SIMD4<Float>(0.00, 0.68, 1.00, 1.0),
                    edrMultiplier: 1.85
                )
            case .silkUltraviolet:
                // Electric ultraviolet-magenta silk primary + deep violet secondary + vivid orange Deck B hub accent
                return JogSkinLinearP3Palette(
                    primaryColorP3: SIMD4<Float>(0.58, 0.02, 0.96, 1.0),
                    secondaryColorP3: SIMD4<Float>(0.18, 0.01, 0.34, 1.0),
                    emissiveAccentP3: SIMD4<Float>(1.00, 0.34, 0.02, 1.0),
                    edrMultiplier: 1.90
                )
            }

        case .autoCluster:
            switch selection.autoVariant {
            case .autoEcoPro:
                // Matte carbon dial base + dark gunmetal bezel + Electric Ice-Cyan speedometer accent
                return JogSkinLinearP3Palette(
                    primaryColorP3: SIMD4<Float>(0.028, 0.034, 0.044, 1.0),
                    secondaryColorP3: SIMD4<Float>(0.075, 0.095, 0.118, 1.0),
                    emissiveAccentP3: SIMD4<Float>(0.00, 0.72, 1.00, 1.0),
                    edrMultiplier: 1.95
                )
            case .autoSport:
                // Deep carbon dial base + anodized graphite ring + Crimson Red tachometer / redline accent
                return JogSkinLinearP3Palette(
                    primaryColorP3: SIMD4<Float>(0.032, 0.024, 0.028, 1.0),
                    secondaryColorP3: SIMD4<Float>(0.095, 0.055, 0.062, 1.0),
                    emissiveAccentP3: SIMD4<Float>(1.00, 0.04, 0.16, 1.0),
                    edrMultiplier: 2.05
                )
            }

        case .miniDiscNeon:
            return miniDiscNeonPalette(for: selection.miniDiscColor)

        case .miniDiscObsidian:
            // Smoked translucent charcoal body + black metal shutter + cool monochrome steel accent (zero rainbow)
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(0.042, 0.044, 0.048, 1.0),
                secondaryColorP3: SIMD4<Float>(0.24, 0.25, 0.27, 1.0),
                emissiveAccentP3: SIMD4<Float>(0.88, 0.90, 0.94, 1.0),
                edrMultiplier: 1.35
            )
        }
    }

    private static func miniDiscNeonPalette(for color: MiniDiscNeonColor) -> JogSkinLinearP3Palette {
        switch color {
        case .hotPink:
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(1.00, 0.04, 0.42, 1.0),
                secondaryColorP3: SIMD4<Float>(0.42, 0.02, 0.22, 1.0),
                emissiveAccentP3: SIMD4<Float>(1.00, 0.14, 0.62, 1.0),
                edrMultiplier: 2.05
            )
        case .electricCyan:
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(0.00, 0.78, 1.00, 1.0),
                secondaryColorP3: SIMD4<Float>(0.02, 0.24, 0.42, 1.0),
                emissiveAccentP3: SIMD4<Float>(0.05, 0.92, 1.00, 1.0),
                edrMultiplier: 2.00
            )
        case .acidEmerald:
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(0.02, 0.92, 0.34, 1.0),
                secondaryColorP3: SIMD4<Float>(0.01, 0.28, 0.12, 1.0),
                emissiveAccentP3: SIMD4<Float>(0.10, 1.00, 0.46, 1.0),
                edrMultiplier: 2.00
            )
        case .ultravioletPurple:
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(0.54, 0.03, 1.00, 1.0),
                secondaryColorP3: SIMD4<Float>(0.16, 0.01, 0.38, 1.0),
                emissiveAccentP3: SIMD4<Float>(0.72, 0.16, 1.00, 1.0),
                edrMultiplier: 2.05
            )
        case .solarYellow:
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(1.00, 0.84, 0.02, 1.0),
                secondaryColorP3: SIMD4<Float>(0.44, 0.30, 0.01, 1.0),
                emissiveAccentP3: SIMD4<Float>(1.00, 0.94, 0.14, 1.0),
                edrMultiplier: 1.95
            )
        case .crimsonRed:
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(1.00, 0.04, 0.14, 1.0),
                secondaryColorP3: SIMD4<Float>(0.40, 0.01, 0.05, 1.0),
                emissiveAccentP3: SIMD4<Float>(1.00, 0.12, 0.22, 1.0),
                edrMultiplier: 2.05
            )
        case .tangerineOrange:
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(1.00, 0.28, 0.01, 1.0),
                secondaryColorP3: SIMD4<Float>(0.44, 0.10, 0.01, 1.0),
                emissiveAccentP3: SIMD4<Float>(1.00, 0.44, 0.05, 1.0),
                edrMultiplier: 2.00
            )
        }
    }
}
