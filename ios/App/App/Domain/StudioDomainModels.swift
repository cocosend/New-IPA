import Foundation

/// Immutable Domain Models for ARTSS DJ v3.0.0 Clean Architecture.

public enum ArtssV3VinylSkinId: String, CaseIterable, Identifiable, Sendable, Codable {
    case classicObsidianVinyl = "obsidian_vinyl"
    case transparentNeonIce = "neon_ice"
    case cyberSplatter = "cyber_splatter"
    case brushedTitanium = "brushed_titanium"
    case forgedCarbonFiber = "forged_carbon"
    case holographicMiniDisc = "holo_minidisc"
    case matteGoldCollector = "matte_gold"
    case minimalistPureWhite = "pure_white_studio"

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .classicObsidianVinyl: return "Classic Obsidian Vinyl"
        case .transparentNeonIce: return "Transparent Neon Ice"
        case .cyberSplatter: return "Cyber Splatter Vinyl"
        case .brushedTitanium: return "Brushed Titanium"
        case .forgedCarbonFiber: return "Forged Carbon Fiber"
        case .holographicMiniDisc: return "Holographic MiniDisc"
        case .matteGoldCollector: return "Matte Gold Collector"
        case .minimalistPureWhite: return "Pure White Studio"
        }
    }

    public var mappedMetalFamily: JogSkinFamily {
        switch self {
        case .classicObsidianVinyl, .minimalistPureWhite:
            return .miniDiscObsidian
        case .transparentNeonIce, .cyberSplatter, .holographicMiniDisc:
            return .miniDiscCollector
        case .brushedTitanium, .forgedCarbonFiber:
            return .silverCarbon
        case .matteGoldCollector:
            return .silkFlow
        }
    }
}

public enum ArtssV3FxMode: UInt32, CaseIterable, Identifiable, Sendable, Codable {
    case none = 0
    case echoTapeDelay = 1
    case flanger = 2
    case phaser = 3
    case washOutReverb = 4
    case bitcrusher = 5
    case gateTrans = 6
    case slipRoll = 7
    case vinylBrake = 8

    public var id: UInt32 { rawValue }

    public var title: String {
        switch self {
        case .none: return "BYPASS"
        case .echoTapeDelay: return "ECHO DUB"
        case .flanger: return "FLANGER"
        case .phaser: return "PHASER"
        case .washOutReverb: return "WASH VERB"
        case .bitcrusher: return "CRUSHER"
        case .gateTrans: return "GATE"
        case .slipRoll: return "SLIP ROLL"
        case .vinylBrake: return "VINYL BRAKE"
        }
    }
}

public enum CrossfaderCurvePreset: String, CaseIterable, Identifiable, Sendable, Codable {
    case smoothBlend = "blend"
    case powerCut = "power"
    case sharpScratch = "cut"

    public var id: String { rawValue }
}

public enum PitchRangePreset: Int, CaseIterable, Identifiable, Sendable, Codable {
    case standard8 = 8
    case wide16 = 16
    case ultra50 = 50

    public var id: Int { rawValue }
}

public struct DomainDeckState: Equatable, Sendable {
    public let side: JogDeckSide
    public let isPlaying: Bool
    public let bpm: Double
    public let pitchRange: PitchRangePreset
    public let pitchNormalized: Double
    public let eqLow: Float
    public let eqMid: Float
    public let eqHigh: Float
    public let filterNormalized: Float
    public let filterResonanceQ: Float
    public let vinylSkin: ArtssV3VinylSkinId

    public init(
        side: JogDeckSide,
        isPlaying: Bool = false,
        bpm: Double = 128.0,
        pitchRange: PitchRangePreset = .standard8,
        pitchNormalized: Double = 0.0,
        eqLow: Float = 1.0,
        eqMid: Float = 1.0,
        eqHigh: Float = 1.0,
        filterNormalized: Float = 0.0,
        filterResonanceQ: Float = 0.707,
        vinylSkin: ArtssV3VinylSkinId = .classicObsidianVinyl
    ) {
        self.side = side
        self.isPlaying = isPlaying
        self.bpm = bpm
        self.pitchRange = pitchRange
        self.pitchNormalized = pitchNormalized
        self.eqLow = eqLow
        self.eqMid = eqMid
        self.eqHigh = eqHigh
        self.filterNormalized = filterNormalized
        self.filterResonanceQ = filterResonanceQ
        self.vinylSkin = vinylSkin
    }
}

public struct DomainMixerState: Equatable, Sendable {
    public let crossfaderPosition: Float
    public let crossfaderCurve: CrossfaderCurvePreset
    public let masterCeilingDbfs: Float
    public let autoGainEnabled: Bool

    public init(
        crossfaderPosition: Float = 0.5,
        crossfaderCurve: CrossfaderCurvePreset = .smoothBlend,
        masterCeilingDbfs: Float = -0.3,
        autoGainEnabled: Bool = true
    ) {
        self.crossfaderPosition = crossfaderPosition
        self.crossfaderCurve = crossfaderCurve
        self.masterCeilingDbfs = masterCeilingDbfs
        self.autoGainEnabled = autoGainEnabled
    }
}

public struct DomainFxRackState: Equatable, Sendable {
    public let activeFx: ArtssV3FxMode
    public let padX: Float
    public let padY: Float
    public let holdEnabled: Bool
    public let freezeTail: Bool

    public init(
        activeFx: ArtssV3FxMode = .echoTapeDelay,
        padX: Float = 0.5,
        padY: Float = 0.5,
        holdEnabled: Bool = false,
        freezeTail: Bool = false
    ) {
        self.activeFx = activeFx
        self.padX = padX
        self.padY = padY
        self.holdEnabled = holdEnabled
        self.freezeTail = freezeTail
    }
}

public struct PhaseAlignmentState: Equatable, Sendable {
    public let phaseErrorNormalized: Double
    public let isPhaseLocked: Bool

    public init(phaseErrorNormalized: Double = 0.0) {
        self.phaseErrorNormalized = phaseErrorNormalized
        self.isPhaseLocked = abs(phaseErrorNormalized) < 0.04
    }
}
