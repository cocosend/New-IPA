import Foundation

/// Clean Architecture UseCases for Deck, Mixer, FX, Skins, and Library.

@MainActor
public final class DeckUseCase {
    private let engine: any DeckEngineProtocol
    public init(engine: any DeckEngineProtocol) { self.engine = engine }
    public func togglePlay(_ side: JogDeckSide) { engine.togglePlay(for: side) }
    public func triggerCue(_ side: JogDeckSide) { engine.triggerCue(for: side) }
    public func phaseAlignment(beatPosA: Double, beatPosB: Double) -> PhaseAlignmentState {
        engine.computePhaseAlignment(beatPosA: beatPosA, beatPosB: beatPosB)
    }
}

@MainActor
public final class MixerUseCase {
    private let engine: any MixerEngineProtocol
    public init(engine: any MixerEngineProtocol) { self.engine = engine }
    public func updateCrossfader(_ position: Float, curve: CrossfaderCurvePreset) {
        engine.setCrossfader(position, curve: curve)
    }
    public func updateEq(side: JogDeckSide, low: Float, mid: Float, high: Float) {
        engine.setDeckEq(side: side, low: low, mid: mid, high: high)
    }
    public func updateFilter(side: JogDeckSide, normalized: Float, resonanceQ: Float = 0.707) {
        engine.setDeckFilter(side: side, normalized: normalized, resonanceQ: resonanceQ)
    }
}

@MainActor
public final class FxUseCase {
    private let engine: any FxEngineProtocol
    public init(engine: any FxEngineProtocol) { self.engine = engine }
    public func triggerFx(_ state: DomainFxRackState, bpm: Float, active: Bool) {
        engine.applyFx(mode: state.activeFx, x: state.padX, y: state.padY, bpm: bpm, freeze: state.freezeTail, active: active)
    }
}

@MainActor
public final class SkinUseCase {
    private let repository: any SkinRepositoryProtocol
    public init(repository: any SkinRepositoryProtocol) { self.repository = repository }
    public func allSkins() -> [ArtssV3VinylSkinId] { repository.availableVinylSkins() }
    public func select(_ skin: ArtssV3VinylSkinId, for side: JogDeckSide) { repository.selectSkin(skin, for: side) }
}

public final class LibraryUseCase: Sendable {
    private let repository: any LibraryRepositoryProtocol
    public init(repository: any LibraryRepositoryProtocol) { self.repository = repository }
    public func supportedExtensions() -> [String] { repository.supportedCrateExtensions() }
}
