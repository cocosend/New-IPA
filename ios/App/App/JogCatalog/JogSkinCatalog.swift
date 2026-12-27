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
    case silverCarbon = 0
    case silkFlow = 1
    case miniDiscCollector = 2
    case miniDiscObsidian = 3

    public var id: UInt32 { rawValue }

    public var title: String {
        switch self {
        case .silverCarbon:
            return "Silver Carbon"
        case .silkFlow:
            return "Silk Flow"
        case .miniDiscCollector:
            return "MiniDisc Collector"
        case .miniDiscObsidian:
            return "MiniDisc Obsidian"
        }
    }

    public var summary: String {
        switch self {
        case .silverCarbon:
            return "Карбон 2×2 · радиальное серебро · клубная фазовая шкала A/B"
        case .silkFlow:
            return "Шёлковые диски с +30% P3/EDR · A: Crimson / B: Ultraviolet"
        case .miniDiscCollector:
            return "Коллекционные 72×68 картриджи · 8 оттенков Display P3 · 8-порядковая радуга"
        case .miniDiscObsidian:
            return "Дымчатый монохром · матовая чёрная шторка · матовое стекло и сталь"
        }
    }

    public var badgeText: String {
        switch self {
        case .silverCarbon: return "CARBON 2×2"
        case .silkFlow: return "P3 SILK"
        case .miniDiscCollector: return "8 EDITIONS"
        case .miniDiscObsidian: return "MONO STEEL"
        }
    }

    /// MSL fragment function name inside `JogShaders.metal` for per-frame dynamic pass.
    public var metalFragmentFunctionName: String {
        switch self {
        case .silverCarbon:
            return "jogSilverCarbonFragment"
        case .silkFlow:
            return "jogSilkFlowFragment"
        case .miniDiscCollector:
            return "jogMiniDiscCollectorFragment"
        case .miniDiscObsidian:
            return "jogMiniDiscObsidianFragment"
        }
    }

    /// MSL fragment function name inside `JogShaders.metal` for one-time GPU static baking.
    public var metalBakeFunctionName: String {
        switch self {
        case .silverCarbon:
            return "jogSilverCarbonBakeFragment"
        case .silkFlow:
            return "jogSilkFlowBakeFragment"
        case .miniDiscCollector:
            return "jogMiniDiscCollectorBakeFragment"
        case .miniDiscObsidian:
            return "jogMiniDiscObsidianBakeFragment"
        }
    }
}

// MARK: - Family Sub-Variants

/// 2 paired Silver Carbon club hardware presets (Deck A Ice-Cyan / Deck B Vivid Crimson).
public enum SilverCarbonVariant: UInt32, CaseIterable, Identifiable, Sendable, Equatable, Codable {
    case silverCarbonCyan = 0
    case silverCarbonCrimson = 1

    public var id: UInt32 { rawValue }

    public var title: String {
        switch self {
        case .silverCarbonCyan: return "Ice-Cyan A"
        case .silverCarbonCrimson: return "Crimson B"
        }
    }

    public var subtitle: String {
        switch self {
        case .silverCarbonCyan: return "Карбон 2×2 · 60 рисок · Electric Ice-Cyan"
        case .silverCarbonCrimson: return "Карбон 2×2 · 56 сегментов · Vivid Crimson"
        }
    }
}

/// 2 saved silk presets with boosted Display P3 / EDR radiance.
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

/// Strictly 8 curated collector MiniDisc editions in Display P3.
public enum MiniDiscCollectorEdition: UInt32, CaseIterable, Identifiable, Sendable, Equatable, Codable {
    case crystalFrost = 0
    case goldPro = 1
    case deepCobalt = 2
    case ultraviolet74 = 3
    case cyberCyan = 4
    case acidEmerald = 5
    case solarTangerine = 6
    case rubyCrimson = 7

    public var id: UInt32 { rawValue }

    public var title: String {
        switch self {
        case .crystalFrost: return "Crystal Frost"
        case .goldPro: return "Gold Pro"
        case .deepCobalt: return "Deep Cobalt"
        case .ultraviolet74: return "Ultraviolet 74"
        case .cyberCyan: return "Cyber Cyan"
        case .acidEmerald: return "Acid Emerald"
        case .solarTangerine: return "Solar Tangerine"
        case .rubyCrimson: return "Ruby Crimson"
        }
    }

    public var swatchHexP3: String {
        switch self {
        case .crystalFrost: return "#D8ECFF"
        case .goldPro: return "#F5B82E"
        case .deepCobalt: return "#0E52FF"
        case .ultraviolet74: return "#9B1BFF"
        case .cyberCyan: return "#00DFC8"
        case .acidEmerald: return "#00E65A"
        case .solarTangerine: return "#FF6600"
        case .rubyCrimson: return "#F0082E"
        }
    }

    public var swatchColor: Color {
        Color(displayP3Hex: swatchHexP3)
    }

    /// Translucent polycarbonate shell tint (linear Display P3).
    public var shellColorP3: SIMD3<Float> {
        switch self {
        case .crystalFrost:
            return SIMD3<Float>(0.76, 0.84, 0.94)
        case .goldPro:
            return SIMD3<Float>(0.96, 0.62, 0.06)
        case .deepCobalt:
            return SIMD3<Float>(0.03, 0.22, 0.98)
        case .ultraviolet74:
            return SIMD3<Float>(0.50, 0.04, 0.98)
        case .cyberCyan:
            return SIMD3<Float>(0.00, 0.78, 0.74)
        case .acidEmerald:
            return SIMD3<Float>(0.03, 0.86, 0.20)
        case .solarTangerine:
            return SIMD3<Float>(1.00, 0.28, 0.01)
        case .rubyCrimson:
            return SIMD3<Float>(0.96, 0.02, 0.12)
        }
    }

    /// Optical disc tint & transmission filter (linear Display P3).
    public var discTintP3: SIMD3<Float> {
        switch self {
        case .crystalFrost:
            return SIMD3<Float>(0.92, 0.96, 1.00)
        case .goldPro:
            return SIMD3<Float>(1.00, 0.80, 0.22)
        case .deepCobalt:
            return SIMD3<Float>(0.18, 0.58, 1.00)
        case .ultraviolet74:
            return SIMD3<Float>(0.80, 0.30, 1.00)
        case .cyberCyan:
            return SIMD3<Float>(0.12, 0.98, 0.92)
        case .acidEmerald:
            return SIMD3<Float>(0.24, 1.00, 0.38)
        case .solarTangerine:
            return SIMD3<Float>(1.00, 0.52, 0.10)
        case .rubyCrimson:
            return SIMD3<Float>(1.00, 0.16, 0.22)
        }
    }

    /// Metallic/anodized left-side shutter tint (linear Display P3).
    public var shutterColorP3: SIMD3<Float> {
        switch self {
        case .crystalFrost:
            return SIMD3<Float>(0.84, 0.87, 0.91)
        case .goldPro:
            return SIMD3<Float>(0.92, 0.74, 0.34)
        case .deepCobalt:
            return SIMD3<Float>(0.16, 0.30, 0.58)
        case .ultraviolet74:
            return SIMD3<Float>(0.72, 0.66, 0.84)
        case .cyberCyan:
            return SIMD3<Float>(0.68, 0.84, 0.86)
        case .acidEmerald:
            return SIMD3<Float>(0.22, 0.58, 0.32)
        case .solarTangerine:
            return SIMD3<Float>(0.88, 0.84, 0.80)
        case .rubyCrimson:
            return SIMD3<Float>(0.54, 0.14, 0.18)
        }
    }

    /// Wide-gamut Display P3 emissive accent for prism peaks & acrylic edges.
    public var emissiveAccentP3: SIMD3<Float> {
        switch self {
        case .crystalFrost:
            return SIMD3<Float>(0.14, 0.88, 1.00)
        case .goldPro:
            return SIMD3<Float>(1.00, 0.80, 0.10)
        case .deepCobalt:
            return SIMD3<Float>(0.05, 0.44, 1.00)
        case .ultraviolet74:
            return SIMD3<Float>(0.76, 0.10, 1.00)
        case .cyberCyan:
            return SIMD3<Float>(0.00, 1.00, 0.94)
        case .acidEmerald:
            return SIMD3<Float>(0.06, 1.00, 0.34)
        case .solarTangerine:
            return SIMD3<Float>(1.00, 0.40, 0.02)
        case .rubyCrimson:
            return SIMD3<Float>(1.00, 0.05, 0.18)
        }
    }

    /// Translucent acrylic shell optical density `[0.25..0.85]`.
    public var shellOpacity: Float {
        switch self {
        case .crystalFrost: return 0.34
        case .goldPro: return 0.52
        case .deepCobalt: return 0.62
        case .ultraviolet74: return 0.58
        case .cyberCyan: return 0.50
        case .acidEmerald: return 0.54
        case .solarTangerine: return 0.56
        case .rubyCrimson: return 0.64
        }
    }

    /// Adaptive EDR boost cap consumed by `MetalJogRenderer` and `JogShaders.metal`.
    public var edrBoost: Float {
        switch self {
        case .crystalFrost: return 2.02
        case .goldPro: return 2.12
        case .deepCobalt: return 2.12
        case .ultraviolet74: return 2.16
        case .cyberCyan: return 2.14
        case .acidEmerald: return 2.14
        case .solarTangerine: return 2.15
        case .rubyCrimson: return 2.18
        }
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
    public var silverCarbonVariant: SilverCarbonVariant
    public var silkVariant: SilkFlowVariant
    public var miniDiscEdition: MiniDiscCollectorEdition

    public init(
        family: JogSkinFamily,
        silverCarbonVariant: SilverCarbonVariant = .silverCarbonCyan,
        silkVariant: SilkFlowVariant = .silkCrimson,
        miniDiscEdition: MiniDiscCollectorEdition = .cyberCyan
    ) {
        self.family = family
        self.silverCarbonVariant = silverCarbonVariant
        self.silkVariant = silkVariant
        self.miniDiscEdition = miniDiscEdition
    }

    public var variantId: UInt32 {
        switch family {
        case .silverCarbon:
            return silverCarbonVariant.rawValue
        case .silkFlow:
            return silkVariant.rawValue
        case .miniDiscCollector:
            return miniDiscEdition.rawValue
        case .miniDiscObsidian:
            return 0
        }
    }

    public var displayName: String {
        switch family {
        case .silverCarbon:
            return "Silver Carbon · \(silverCarbonVariant.title)"
        case .silkFlow:
            return silkVariant.title
        case .miniDiscCollector:
            return "MD · \(miniDiscEdition.title)"
        case .miniDiscObsidian:
            return "MiniDisc Obsidian"
        }
    }

    public var palette: JogSkinLinearP3Palette {
        JogSkinCatalog.palette(for: self)
    }

    public var previewSwatchColor: Color {
        switch family {
        case .silverCarbon:
            return silverCarbonVariant == .silverCarbonCyan
                ? Color(displayP3Hex: "#00D4FF")
                : Color(displayP3Hex: "#FF1744")
        case .silkFlow:
            return silkVariant == .silkCrimson
                ? Color(displayP3Hex: "#FF1744")
                : Color(displayP3Hex: "#A200FF")
        case .miniDiscCollector:
            return miniDiscEdition.swatchColor
        case .miniDiscObsidian:
            return Color(srgbHex: "#1C1C1E")
        }
    }
}

// MARK: - Canonical Catalog (Strictly 4 Families)

public enum JogSkinCatalog {
    /// Strictly 4 canonical families (`allFamilies.count == 4`).
    public static let allFamilies: [JogSkinFamily] = [
        .silverCarbon,
        .silkFlow,
        .miniDiscCollector,
        .miniDiscObsidian
    ]

    /// Strictly 8 collector MiniDisc editions (`allMiniDiscCollectorEditions.count == 8`).
    public static let allMiniDiscCollectorEditions: [MiniDiscCollectorEdition] = MiniDiscCollectorEdition.allCases

    /// Returns the canonical paired selection for Deck A or Deck B when selecting a family.
    public static func pairedSelection(
        for family: JogSkinFamily,
        deck: JogDeckSide,
        miniDiscEditionOverride: MiniDiscCollectorEdition? = nil
    ) -> JogSkinSelection {
        let defaultCarbon: SilverCarbonVariant = (deck == .deckA) ? .silverCarbonCyan : .silverCarbonCrimson
        let defaultSilk: SilkFlowVariant = (deck == .deckA) ? .silkCrimson : .silkUltraviolet
        let defaultCollector: MiniDiscCollectorEdition = miniDiscEditionOverride
            ?? ((deck == .deckA) ? .cyberCyan : .rubyCrimson)

        return JogSkinSelection(
            family: family,
            silverCarbonVariant: defaultCarbon,
            silkVariant: defaultSilk,
            miniDiscEdition: defaultCollector
        )
    }

    /// Flagship default setup: Silver Carbon Hardware paired (`silverCarbonCyan` Deck A, `silverCarbonCrimson` Deck B).
    public static let defaultDeckA = pairedSelection(for: .silverCarbon, deck: .deckA)
    public static let defaultDeckB = pairedSelection(for: .silverCarbon, deck: .deckB)

    /// Linear Display P3 material parameters and EDR multipliers for each skin.
    public static func palette(for selection: JogSkinSelection) -> JogSkinLinearP3Palette {
        switch selection.family {
        case .silverCarbon:
            switch selection.silverCarbonVariant {
            case .silverCarbonCyan:
                // Matte carbon weave + brushed silver alloy platter + Electric Ice-Cyan Display P3 ring
                return JogSkinLinearP3Palette(
                    primaryColorP3: SIMD4<Float>(0.026, 0.032, 0.042, 1.0),
                    secondaryColorP3: SIMD4<Float>(0.72, 0.76, 0.81, 1.0),
                    emissiveAccentP3: SIMD4<Float>(0.00, 0.84, 1.00, 1.0),
                    edrMultiplier: 2.12
                )
            case .silverCarbonCrimson:
                // Matte carbon weave + cool silver alloy platter + Vivid Crimson Display P3 ring
                return JogSkinLinearP3Palette(
                    primaryColorP3: SIMD4<Float>(0.030, 0.024, 0.028, 1.0),
                    secondaryColorP3: SIMD4<Float>(0.74, 0.75, 0.78, 1.0),
                    emissiveAccentP3: SIMD4<Float>(1.00, 0.03, 0.14, 1.0),
                    edrMultiplier: 2.16
                )
            }

        case .silkFlow:
            switch selection.silkVariant {
            case .silkCrimson:
                // High-chroma Display P3 ruby-crimson silk + electric ice-cyan Deck A center accent
                return JogSkinLinearP3Palette(
                    primaryColorP3: SIMD4<Float>(1.00, 0.015, 0.13, 1.0),
                    secondaryColorP3: SIMD4<Float>(0.46, 0.006, 0.055, 1.0),
                    emissiveAccentP3: SIMD4<Float>(0.00, 0.82, 1.00, 1.0),
                    edrMultiplier: 2.14
                )
            case .silkUltraviolet:
                // High-chroma Display P3 electric ultraviolet silk + vivid tangerine Deck B center accent
                return JogSkinLinearP3Palette(
                    primaryColorP3: SIMD4<Float>(0.72, 0.012, 1.00, 1.0),
                    secondaryColorP3: SIMD4<Float>(0.26, 0.006, 0.48, 1.0),
                    emissiveAccentP3: SIMD4<Float>(1.00, 0.38, 0.008, 1.0),
                    edrMultiplier: 2.18
                )
            }

        case .miniDiscCollector:
            let edition = selection.miniDiscEdition
            // Pack shellOpacity into primary.w and edrBoost into secondary.w to preserve 96-byte uniform layout.
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(
                    edition.shellColorP3.x,
                    edition.shellColorP3.y,
                    edition.shellColorP3.z,
                    edition.shellOpacity
                ),
                secondaryColorP3: SIMD4<Float>(
                    edition.discTintP3.x,
                    edition.discTintP3.y,
                    edition.discTintP3.z,
                    edition.edrBoost
                ),
                emissiveAccentP3: SIMD4<Float>(
                    edition.emissiveAccentP3.x,
                    edition.emissiveAccentP3.y,
                    edition.emissiveAccentP3.z,
                    1.0
                ),
                edrMultiplier: edition.edrBoost
            )

        case .miniDiscObsidian:
            // Strictly monochrome smoky-black shell + matte black shutter + mirror-brushed steel (zero chroma)
            return JogSkinLinearP3Palette(
                primaryColorP3: SIMD4<Float>(0.036, 0.036, 0.036, 1.0),
                secondaryColorP3: SIMD4<Float>(0.26, 0.26, 0.26, 1.0),
                emissiveAccentP3: SIMD4<Float>(0.90, 0.90, 0.90, 1.0),
                edrMultiplier: 1.35
            )
        }
    }
}
