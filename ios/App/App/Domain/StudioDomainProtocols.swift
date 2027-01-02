import Foundation

/// Strict Domain Protocols (Dependency Inversion boundaries) for ARTSS DJ v3.0.0.

@MainActor
public protocol DeckEngineProtocol: AnyObject {
    func togglePlay(for side: JogDeckSide)
    func triggerCue(for side: JogDeckSide)
    func setPitchRange(_ range: PitchRangePreset, for side: JogDeckSide)
    func computePhaseAlignment(beatPosA: Double, beatPosB: Double) -> PhaseAlignmentState
}

@MainActor
public protocol MixerEngineProtocol: AnyObject {
    func setCrossfader(_ position: Float, curve: CrossfaderCurvePreset)
    func setDeckEq(side: JogDeckSide, low: Float, mid: Float, high: Float)
    func setDeckFilter(side: JogDeckSide, normalized: Float, resonanceQ: Float)
}

@MainActor
public protocol FxEngineProtocol: AnyObject {
    func applyFx(mode: ArtssV3FxMode, x: Float, y: Float, bpm: Float, freeze: Bool, active: Bool)
    func processMasterLimiterBlock(left: UnsafeMutablePointer<Float>, right: UnsafeMutablePointer<Float>, frameCount: UInt32, autoGainDb: Float)
}

@MainActor
public protocol SkinRepositoryProtocol: AnyObject {
    func availableVinylSkins() -> [ArtssV3VinylSkinId]
    func activeSkin(for side: JogDeckSide) -> ArtssV3VinylSkinId
    func selectSkin(_ skin: ArtssV3VinylSkinId, for side: JogDeckSide)
}

public enum DeckTransportFsmState: UInt32, Sendable {
    case stopped = 0
    case playing = 1
    case loopActive = 2
    case slipRollActive = 3
    case dropBuildup = 4
    case dropRelease = 5
}

public protocol LibraryRepositoryProtocol: Sendable {
    func supportedCrateExtensions() -> [String]
}
