import SwiftUI

/// Presentation Layer ViewModels & Pure-White SwiftUI Ergonomic Controls for ARTSS DJ v3.0.0.
@MainActor
public final class ArtssV3PresentationViewModel: ObservableObject {
    @Published public var deckAState = DomainDeckState(side: .deckA, vinylSkin: .classicObsidianVinyl)
    @Published public var deckBState = DomainDeckState(side: .deckB, vinylSkin: .transparentNeonIce)
    @Published public var mixerState = DomainMixerState()
    @Published public var fxState = DomainFxRackState()
    @Published public var phaseState = PhaseAlignmentState()

    private let deckUseCase: DeckUseCase
    private let mixerUseCase: MixerUseCase
    private let fxUseCase: FxUseCase
    private let skinUseCase: SkinUseCase

    public init(container: StudioDIContainer? = nil) {
        let resolved = container ?? .shared
        self.deckUseCase = DeckUseCase(engine: resolved.deckEngine)
        self.mixerUseCase = MixerUseCase(engine: resolved.mixerEngine)
        self.fxUseCase = FxUseCase(engine: resolved.fxEngine)
        self.skinUseCase = SkinUseCase(repository: resolved.skinRepository)
    }

    public func selectSkin(_ skin: ArtssV3VinylSkinId, for side: JogDeckSide) {
        skinUseCase.select(skin, for: side)
        if side == .deckA {
            deckAState = DomainDeckState(
                side: .deckA,
                isPlaying: deckAState.isPlaying,
                bpm: deckAState.bpm,
                pitchRange: deckAState.pitchRange,
                pitchNormalized: deckAState.pitchNormalized,
                eqLow: deckAState.eqLow,
                eqMid: deckAState.eqMid,
                eqHigh: deckAState.eqHigh,
                filterNormalized: deckAState.filterNormalized,
                filterResonanceQ: deckAState.filterResonanceQ,
                vinylSkin: skin
            )
        } else {
            deckBState = DomainDeckState(
                side: .deckB,
                isPlaying: deckBState.isPlaying,
                bpm: deckBState.bpm,
                pitchRange: deckBState.pitchRange,
                pitchNormalized: deckBState.pitchNormalized,
                eqLow: deckBState.eqLow,
                eqMid: deckBState.eqMid,
                eqHigh: deckBState.eqHigh,
                filterNormalized: deckBState.filterNormalized,
                filterResonanceQ: deckBState.filterResonanceQ,
                vinylSkin: skin
            )
        }
    }

    public func updateCrossfader(_ pos: Float) {
        mixerState = DomainMixerState(
            crossfaderPosition: pos,
            crossfaderCurve: mixerState.crossfaderCurve,
            masterCeilingDbfs: mixerState.masterCeilingDbfs,
            autoGainEnabled: mixerState.autoGainEnabled
        )
        mixerUseCase.updateCrossfader(pos, curve: mixerState.crossfaderCurve)
    }

    public func updatePhase(beatPosA: Double, beatPosB: Double) {
        phaseState = deckUseCase.phaseAlignment(beatPosA: beatPosA, beatPosB: beatPosB)
    }

    public func updateFxPad(x: Float, y: Float, active: Bool) {
        fxState = DomainFxRackState(
            activeFx: fxState.activeFx,
            padX: x,
            padY: y,
            holdEnabled: fxState.holdEnabled,
            freezeTail: fxState.freezeTail
        )
        fxUseCase.triggerFx(fxState, bpm: Float(deckAState.bpm), active: active)
    }
}
