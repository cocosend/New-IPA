import Foundation
import simd

/// Expanded 14-Skin PBR Vinyl, MiniDisc & Custom Cover Collection for ARTSS DJ v4.0.0.
public enum ArtssV4VinylSkinId: String, CaseIterable, Identifiable, Sendable, Codable {
    case classicObsidianVinyl = "obsidian_vinyl"
    case pureWhiteStudio = "pure_white_studio"
    case transparentNeonIce = "neon_ice"
    case cyberPaintSplatter = "cyber_splatter"
    case brushedTitanium = "brushed_titanium"
    case forgedObsidianCarbon = "forged_carbon"
    case holographicMiniDisc = "holo_minidisc"
    case matteGold24k = "matte_gold"
    case liquidCrimsonChrome = "crimson_chrome"
    case electricCobalt = "electric_cobalt"
    case acidLimeMiniDisc = "acid_lime"
    case vaporwaveSunset = "vaporwave_sunset"
    case brushedEmerald = "brushed_emerald"
    case customCoverArt = "custom_cover_art"

    public var id: String { rawValue }

    public var variantIndex: UInt32 {
        switch self {
        case .classicObsidianVinyl: return 0
        case .pureWhiteStudio: return 1
        case .transparentNeonIce: return 2
        case .cyberPaintSplatter: return 3
        case .brushedTitanium: return 4
        case .forgedObsidianCarbon: return 5
        case .holographicMiniDisc: return 6
        case .matteGold24k: return 7
        case .liquidCrimsonChrome: return 8
        case .electricCobalt: return 9
        case .acidLimeMiniDisc: return 10
        case .vaporwaveSunset: return 11
        case .brushedEmerald: return 12
        case .customCoverArt: return 13
        }
    }

    public var displayName: String {
        switch self {
        case .classicObsidianVinyl: return "Classic Obsidian Vinyl"
        case .pureWhiteStudio: return "Pure White Studio"
        case .transparentNeonIce: return "Transparent Neon Ice"
        case .cyberPaintSplatter: return "Cyber Paint Splatter"
        case .brushedTitanium: return "Brushed Titanium"
        case .forgedObsidianCarbon: return "Forged Carbon"
        case .holographicMiniDisc: return "Holographic MiniDisc"
        case .matteGold24k: return "Matte 24K Gold"
        case .liquidCrimsonChrome: return "Liquid Crimson Chrome"
        case .electricCobalt: return "Electric Cobalt"
        case .acidLimeMiniDisc: return "Acid Lime MiniDisc"
        case .vaporwaveSunset: return "Vaporwave Sunset"
        case .brushedEmerald: return "Brushed Emerald"
        case .customCoverArt: return "Custom Cover Vinyl"
        }
    }

    public var materialBadge: String {
        switch self {
        case .holographicMiniDisc, .acidLimeMiniDisc:
            return "MiniDisc"
        case .brushedTitanium, .forgedObsidianCarbon:
            return "Carbon"
        case .customCoverArt:
            return "Custom Cover"
        default:
            return "PBR Vinyl"
        }
    }
}

public struct VinylSkinPipelineV4: Sendable, Equatable {
    public let id: ArtssV4VinylSkinId
    public let shaderFragmentName: String
    public let bakeShaderName: String

    public static let allV4Skins: [VinylSkinPipelineV4] = ArtssV4VinylSkinId.allCases.map {
        VinylSkinPipelineV4(
            id: $0,
            shaderFragmentName: "jogV4StudioVinylFragment",
            bakeShaderName: "jogV4StudioVinylBakeFragment"
        )
    }
}
