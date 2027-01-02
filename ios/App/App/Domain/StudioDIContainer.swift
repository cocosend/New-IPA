import Accelerate
import Foundation

/// Dependency Injection Container & UseCases for ARTSS DJ v3.0.0 Clean Architecture.

@MainActor
public final class StudioAudioDomainAdapter: DeckEngineProtocol, MixerEngineProtocol, FxEngineProtocol {
    private let audioEngine: LockFreeScratchAudioEngine
    private var isPlayingA: Bool = false
    private var isPlayingB: Bool = false

    public init(audioEngine: LockFreeScratchAudioEngine? = nil) {
        self.audioEngine = audioEngine ?? .shared
        _ = artss_v4_engine_signature()
        artss_v4_init_engine(48000.0)
        self.audioEngine.setMasterVolume(0.85)
        self.audioEngine.setDeckFader(0.85, for: .deckA)
        self.audioEngine.setDeckFader(0.85, for: .deckB)
        self.audioEngine.setCrossfaderPosition(0.5)
        self.audioEngine.setEQGains(low: 1.0, mid: 1.0, high: 1.0, for: .deckA)
        self.audioEngine.setEQGains(low: 1.0, mid: 1.0, high: 1.0, for: .deckB)
        self.audioEngine.setToneFilter(0.0, for: .deckA)
        self.audioEngine.setToneFilter(0.0, for: .deckB)
        self.audioEngine.setStemGains(drums: 1.0, harmonic: 1.0, vocals: 1.0, for: .deckA)
        self.audioEngine.setStemGains(drums: 1.0, harmonic: 1.0, vocals: 1.0, for: .deckB)
    }

    public func togglePlay(for side: JogDeckSide) {
        if !audioEngine.isRunning {
            audioEngine.start()
        }
        let playing: Bool
        if side == .deckA {
            isPlayingA.toggle()
            playing = isPlayingA
        } else {
            isPlayingB.toggle()
            playing = isPlayingB
        }
        artss_v4_trigger_transition(playing ? 0 : 1)
        let cmd = ArtssAudioInputCommand(
            targetRate: playing ? 1.0 : 0.0,
            targetPlatterAngle: 0.0,
            gain: 0.85,
            isPlaying: playing ? 1 : 0,
            isScratching: 0,
            isTouching: 0
        )
        audioEngine.publishDirectCommand(cmd, for: side)
    }

    public func triggerCue(for side: JogDeckSide) {
        artss_v4_trigger_transition(2)
        audioEngine.requestSeek(samplePosition: 0.0, for: side)
    }

    public func setPitchRange(_ range: PitchRangePreset, for side: JogDeckSide) {
        _ = range
        _ = side
    }

    public func computePhaseAlignment(beatPosA: Double, beatPosB: Double) -> PhaseAlignmentState {
        let err = artss_v4_phase_error(beatPosA, beatPosB)
        return PhaseAlignmentState(phaseErrorNormalized: err)
    }

    public func setCrossfader(_ position: Float, curve: CrossfaderCurvePreset) {
        let clamped = min(max(position, 0.0), 1.0)
        let shaped: Float
        switch curve {
        case .smoothBlend:
            shaped = clamped
        case .powerCut:
            shaped = clamped < 0.5 ? (2.0 * clamped * clamped) : (1.0 - 2.0 * (1.0 - clamped) * (1.0 - clamped))
        case .sharpScratch:
            shaped = clamped < 0.1 ? 0.0 : (clamped > 0.9 ? 1.0 : clamped)
        }
        audioEngine.setCrossfaderPosition(shaped)
    }

    public func setDeckEq(side: JogDeckSide, low: Float, mid: Float, high: Float) {
        audioEngine.setEQGains(low: low, mid: mid, high: high, for: side)
    }

    public func setDeckFilter(side: JogDeckSide, normalized: Float, resonanceQ: Float) {
        _ = resonanceQ
        audioEngine.setToneFilter(normalized, for: side)
    }

    public func applyFx(mode: ArtssV3FxMode, x: Float, y: Float, bpm: Float, freeze: Bool, active: Bool) {
        artss_v4_set_fx(mode.rawValue, x, y, bpm, freeze, false, active)
    }

    public func processMasterLimiterBlock(
        left: UnsafeMutablePointer<Float>,
        right: UnsafeMutablePointer<Float>,
        frameCount: UInt32,
        autoGainDb: Float
    ) {
        artss_v4_process_master(left, right, frameCount, autoGainDb)
    }
}

@MainActor
public final class StudioSkinRepository: SkinRepositoryProtocol {
    private var deckASkin: ArtssV3VinylSkinId = .classicObsidianVinyl
    private var deckBSkin: ArtssV3VinylSkinId = .transparentNeonIce

    public init() {}

    public func availableVinylSkins() -> [ArtssV3VinylSkinId] {
        ArtssV3VinylSkinId.allCases
    }

    public func activeSkin(for side: JogDeckSide) -> ArtssV3VinylSkinId {
        side == .deckA ? deckASkin : deckBSkin
    }

    public func selectSkin(_ skin: ArtssV3VinylSkinId, for side: JogDeckSide) {
        if side == .deckA {
            deckASkin = skin
        } else {
            deckBSkin = skin
        }
    }
}

public struct StudioLibraryRepository: LibraryRepositoryProtocol {
    public init() {}
    public func supportedCrateExtensions() -> [String] {
        ["mp3", "wav", "m4a", "aac", "flac", "aiff"]
    }
}

@MainActor
public final class StudioDIContainer {
    public static let shared = StudioDIContainer()

    public let deckEngine: any DeckEngineProtocol
    public let mixerEngine: any MixerEngineProtocol
    public let fxEngine: any FxEngineProtocol
    public let skinRepository: any SkinRepositoryProtocol
    public let libraryRepository: any LibraryRepositoryProtocol

    public init(
        audioAdapter: StudioAudioDomainAdapter? = nil,
        skinRepository: (any SkinRepositoryProtocol)? = nil,
        libraryRepository: (any LibraryRepositoryProtocol)? = nil
    ) {
        let resolvedAudio = audioAdapter ?? StudioAudioDomainAdapter()
        self.deckEngine = resolvedAudio
        self.mixerEngine = resolvedAudio
        self.fxEngine = resolvedAudio
        self.skinRepository = skinRepository ?? StudioSkinRepository()
        self.libraryRepository = libraryRepository ?? StudioLibraryRepository()
    }
}
