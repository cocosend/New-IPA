import Accelerate
import Combine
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
public final class DeckMeterSlice: ObservableObject {
    @Published public var peakA: Float = 0.0
    @Published public var peakB: Float = 0.0
    @Published public var phaseErrorNormalized: Double = 0.0
    public init() {}
}

@MainActor
public final class WaveformSlice: ObservableObject {
    @Published public var playheadSecA: Double = 0.0
    @Published public var playheadSecB: Double = 0.0
    public init() {}
}

@MainActor
public final class DeckOrchestrator: ObservableObject {
    @Published public private(set) var stateA: DeckTransportFsmState = .stopped
    @Published public private(set) var stateB: DeckTransportFsmState = .stopped

    private func deckIndex(_ side: JogDeckSide) -> UInt32 {
        side == .deckA ? 0 : 1
    }

    private func refreshState(for side: JogDeckSide) {
        let raw = artss_v4_deck_state(deckIndex(side))
        let mapped = DeckTransportFsmState(rawValue: raw) ?? .stopped
        if side == .deckA {
            if stateA != mapped { stateA = mapped }
        } else {
            if stateB != mapped { stateB = mapped }
        }
    }

    public func setPlaying(_ playing: Bool, for side: JogDeckSide) {
        artss_v4_deck_set_playing(deckIndex(side), playing)
        refreshState(for: side)
    }

    @discardableResult
    public func setLoop(beats: Float, currentBeat: Double, for side: JogDeckSide) -> Bool {
        let ok = artss_v4_deck_set_loop(deckIndex(side), beats, currentBeat)
        refreshState(for: side)
        return ok
    }

    @discardableResult
    public func triggerDropBuildup(currentBeat: Double, rollBeats: Float = 0.5, for side: JogDeckSide) -> Bool {
        let ok = artss_v4_deck_trigger_drop_buildup(deckIndex(side), currentBeat, rollBeats)
        refreshState(for: side)
        return ok
    }

    @discardableResult
    public func releaseDropAtomic(currentBeat: Double, for side: JogDeckSide) -> Double {
        let snapped = artss_v4_deck_release_drop_atomic(deckIndex(side), currentBeat)
        refreshState(for: side)
        return snapped
    }

    public func activeLoopBeats(for side: JogDeckSide) -> Float {
        artss_v4_deck_active_loop_beats(deckIndex(side))
    }
}

@MainActor
public final class MixerFXCoordinator: ObservableObject {
    @Published public var activeFxMode: ArtssV3FxMode = .echoTapeDelay
    @Published public var holdLatched: Bool = false
    private let mixerEngine: any MixerEngineProtocol
    private let fxEngine: any FxEngineProtocol

    public init(mixerEngine: any MixerEngineProtocol, fxEngine: any FxEngineProtocol) {
        self.mixerEngine = mixerEngine
        self.fxEngine = fxEngine
    }

    public func setCrossfader(_ position: Float, curve: CrossfaderCurvePreset) {
        mixerEngine.setCrossfader(position, curve: curve)
    }

    public func applyFx(mode: ArtssV3FxMode, x: Float, y: Float, bpm: Float, freeze: Bool, active: Bool) {
        activeFxMode = mode
        fxEngine.applyFx(mode: mode, x: x, y: y, bpm: bpm, freeze: freeze, active: active)
    }

    public func releaseAllFx() {
        holdLatched = false
        artss_v4_release_all_fx()
    }
}

@MainActor
public final class AutomixCoordinator: ObservableObject {
    @Published public var isQueued: Bool = false
    @Published public var activeBars: Int = 16
    public init() {}
}

@MainActor
public final class ThemeSkinStore: ObservableObject {
    @Published public var activeConsoleThemeId: String = "carbon-dark"
    public let skinRepository: any SkinRepositoryProtocol

    public init(skinRepository: any SkinRepositoryProtocol) {
        self.skinRepository = skinRepository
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
    public let deckOrchestrator: DeckOrchestrator
    public let mixerFxCoordinator: MixerFXCoordinator
    public let automixCoordinator: AutomixCoordinator
    public let themeSkinStore: ThemeSkinStore
    public let meterSlice: DeckMeterSlice
    public let waveformSlice: WaveformSlice

    public init(
        audioAdapter: StudioAudioDomainAdapter? = nil,
        skinRepository: (any SkinRepositoryProtocol)? = nil,
        libraryRepository: (any LibraryRepositoryProtocol)? = nil
    ) {
        let resolvedAudio = audioAdapter ?? StudioAudioDomainAdapter()
        let resolvedSkins = skinRepository ?? StudioSkinRepository()
        self.deckEngine = resolvedAudio
        self.mixerEngine = resolvedAudio
        self.fxEngine = resolvedAudio
        self.skinRepository = resolvedSkins
        self.libraryRepository = libraryRepository ?? StudioLibraryRepository()
        self.deckOrchestrator = DeckOrchestrator()
        self.mixerFxCoordinator = MixerFXCoordinator(mixerEngine: resolvedAudio, fxEngine: resolvedAudio)
        self.automixCoordinator = AutomixCoordinator()
        self.themeSkinStore = ThemeSkinStore(skinRepository: resolvedSkins)
        self.meterSlice = DeckMeterSlice()
        self.waveformSlice = WaveformSlice()
    }
}
