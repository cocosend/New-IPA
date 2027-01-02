import SwiftUI
import UIKit

/// Deck focus mode for the flagship Pure White iPhone screen.
public enum StudioDeckLayoutMode: String, CaseIterable, Identifiable, Sendable {
    case deckA = "A"
    case dual = "A•B"
    case deckB = "B"

    public var id: String { rawValue }
}

/// Independent per-deck 3-band EQ & bipolar tone filter state for the Pure White studio mixer.
public struct DeckMixerChannelState: Equatable, Sendable {
    public var highGain: Float = 1.0 // [0.0, 2.0]
    public var midGain: Float = 1.0  // [0.0, 2.0]
    public var lowGain: Float = 1.0  // [0.0, 2.0]
    public var filter: Float = 0.0   // [-1.0 LPF .. 0.0 bypass .. +1.0 HPF]

    public init() {}
}

/// Holds independent 240 Hz `JogPhysicsEngine` instances, Performance Pad banks,
/// and lock-free CoreAudio mixer controls for Deck A and Deck B.
@MainActor
public final class StudioDeckPhysicsCoordinator: ObservableObject {
    public let deckAEngine = JogPhysicsEngine(initialPlaying: false)
    public let deckBEngine = JogPhysicsEngine(initialPlaying: false)
    public let audioEngine: LockFreeScratchAudioEngine
    public let hapticsController: JogHapticsController

    @Published public var deckAPlaying: Bool = false
    @Published public var deckBPlaying: Bool = false
    @Published public private(set) var deckAPitchDelta: Double = 0.0
    @Published public private(set) var deckBPitchDelta: Double = 0.0
    @Published public private(set) var deckAActiveZone: JogTouchZone?
    @Published public private(set) var deckBActiveZone: JogTouchZone?

    @Published public var deckAPads = DeckPerformancePadState()
    @Published public var deckBPads = DeckPerformancePadState()
    @Published public var deckAMixer = DeckMixerChannelState()
    @Published public var deckBMixer = DeckMixerChannelState()
    @Published public var crossfaderPosition: Float = 0.5
    @Published public var isBassSwapped: Bool = false
    @Published public var isLiveRecording: Bool = false

    private var slipAnchorSampleA: Double?
    private var slipAnchorSampleB: Double?

    public init(
        audioEngine: LockFreeScratchAudioEngine = .shared,
        hapticsController: JogHapticsController = .shared
    ) {
        self.audioEngine = audioEngine
        self.hapticsController = hapticsController

        deckAEngine.onMechanicalEvent = { [weak hapticsController] event in
            hapticsController?.handle(event)
        }
        deckBEngine.onMechanicalEvent = { [weak hapticsController] event in
            hapticsController?.handle(event)
        }

        deckAEngine.onPhysicsStateChanged = { [weak audioEngine] snapshot in
            audioEngine?.publishPhysicsState(snapshot, for: .deckA)
        }
        deckBEngine.onPhysicsStateChanged = { [weak audioEngine] snapshot in
            audioEngine?.publishPhysicsState(snapshot, for: .deckB)
        }

        audioEngine.setCrossfaderPosition(crossfaderPosition)
        audioEngine.start()
    }

    // MARK: - Transport & Telemetry

    public func togglePlay(_ side: JogDeckSide) {
        if !audioEngine.isRunning {
            audioEngine.start()
        }
        switch side {
        case .deckA:
            deckAPlaying.toggle()
            deckAEngine.setPlaying(deckAPlaying)
        case .deckB:
            deckBPlaying.toggle()
            deckBEngine.setPlaying(deckBPlaying)
        }
        hapticsController.triggerPadImpact(style: .cue)
    }

    public func triggerCue(_ side: JogDeckSide) {
        if !audioEngine.isRunning {
            audioEngine.start()
        }
        let targetSample: Double
        switch side {
        case .deckA:
            targetSample = deckAPads.hotCues[0] ?? 0.0
        case .deckB:
            targetSample = deckBPads.hotCues[0] ?? 0.0
        }
        audioEngine.requestSeek(samplePosition: targetSample, for: side)
        hapticsController.triggerPadImpact(style: .cue)
    }

    public func toggleLiveRecording() {
        isLiveRecording.toggle()
        hapticsController.triggerPadImpact(style: .macro)
    }

    public func receiveTelemetry(_ snapshot: JogPhysicsSnapshot, for side: JogDeckSide) {
        let roundedPitch = (snapshot.pitchDelta * 1000.0).rounded() / 1000.0
        switch side {
        case .deckA:
            if deckAPitchDelta != roundedPitch { deckAPitchDelta = roundedPitch }
            if deckAActiveZone != snapshot.activeZone { deckAActiveZone = snapshot.activeZone }
        case .deckB:
            if deckBPitchDelta != roundedPitch { deckBPitchDelta = roundedPitch }
            if deckBActiveZone != snapshot.activeZone { deckBActiveZone = snapshot.activeZone }
        }
    }

    // MARK: - Performance Pads (Hot Cue / Auto Loop / Beat Jump / FX Macro)

    public func selectPadMode(_ mode: PerformancePadMode, for side: JogDeckSide) {
        switch side {
        case .deckA: deckAPads.mode = mode
        case .deckB: deckBPads.mode = mode
        }
        hapticsController.triggerPadImpact(style: .cue)
    }

    public func handleHotCueTap(slot: Int, for side: JogDeckSide) {
        guard (0..<8).contains(slot) else { return }
        if !audioEngine.isRunning {
            audioEngine.start()
        }

        switch side {
        case .deckA:
            if let savedSample = deckAPads.hotCues[slot] {
                audioEngine.requestSeek(samplePosition: savedSample, for: .deckA)
                deckAPads.lastCueIndex = slot
            } else {
                let current = audioEngine.currentPlayheadSample(for: .deckA)
                deckAPads.hotCues[slot] = current
                deckAPads.lastCueIndex = slot
            }
        case .deckB:
            if let savedSample = deckBPads.hotCues[slot] {
                audioEngine.requestSeek(samplePosition: savedSample, for: .deckB)
                deckBPads.lastCueIndex = slot
            } else {
                let current = audioEngine.currentPlayheadSample(for: .deckB)
                deckBPads.hotCues[slot] = current
                deckBPads.lastCueIndex = slot
            }
        }
        hapticsController.triggerPadImpact(style: .cue)
    }

    public func handleHotCueClear(slot: Int, for side: JogDeckSide) {
        guard (0..<8).contains(slot) else { return }
        switch side {
        case .deckA:
            deckAPads.hotCues[slot] = nil
            if deckAPads.lastCueIndex == slot { deckAPads.lastCueIndex = nil }
        case .deckB:
            deckBPads.hotCues[slot] = nil
            if deckBPads.lastCueIndex == slot { deckBPads.lastCueIndex = nil }
        }
        hapticsController.triggerPadImpact(style: .clear)
    }

    public func handleAutoLoopTap(_ spec: AutoLoopPadSpec, for side: JogDeckSide) {
        let liveBpm = liveBpmValue(for: side)
        let sampleRate = audioEngine.currentBufferSampleRate(for: side)

        switch side {
        case .deckA:
            guard let beats = spec.beats, deckAPads.activeLoopIndex != spec.index else {
                deckAPads.activeLoopIndex = nil
                audioEngine.setLoop(enabled: false, startSample: 0.0, lengthSamples: 0.0, for: .deckA)
                hapticsController.triggerPadImpact(style: .loop)
                return
            }
            let start = audioEngine.currentPlayheadSample(for: .deckA)
            let length = max(64.0, (beats * 60.0 / liveBpm) * sampleRate)
            deckAPads.activeLoopIndex = spec.index
            deckAPads.activeLoopStartSample = start
            audioEngine.setLoop(enabled: true, startSample: start, lengthSamples: length, for: .deckA)

        case .deckB:
            guard let beats = spec.beats, deckBPads.activeLoopIndex != spec.index else {
                deckBPads.activeLoopIndex = nil
                audioEngine.setLoop(enabled: false, startSample: 0.0, lengthSamples: 0.0, for: .deckB)
                hapticsController.triggerPadImpact(style: .loop)
                return
            }
            let start = audioEngine.currentPlayheadSample(for: .deckB)
            let length = max(64.0, (beats * 60.0 / liveBpm) * sampleRate)
            deckBPads.activeLoopIndex = spec.index
            deckBPads.activeLoopStartSample = start
            audioEngine.setLoop(enabled: true, startSample: start, lengthSamples: length, for: .deckB)
        }
        hapticsController.triggerPadImpact(style: .loop)
    }

    public func handleBeatJumpTap(_ spec: BeatJumpPadSpec, for side: JogDeckSide) {
        let liveBpm = liveBpmValue(for: side)
        let sampleRate = audioEngine.currentBufferSampleRate(for: side)
        let deltaSamples = (spec.beatsDelta * 60.0 / liveBpm) * sampleRate
        audioEngine.jumpSamples(deltaSamples, for: side)

        switch side {
        case .deckA: deckAPads.lastJumpIndex = spec.index
        case .deckB: deckBPads.lastJumpIndex = spec.index
        }
        hapticsController.triggerPadImpact(style: .jump)
    }

    public func handleMacroTap(_ macro: PerformanceMacroAction, for side: JogDeckSide) {
        if !audioEngine.isRunning {
            audioEngine.start()
        }

        switch macro {
        case .vinylBrake:
            switch side {
            case .deckA:
                deckAPlaying = false
                deckAEngine.triggerVinylBrake()
            case .deckB:
                deckBPlaying = false
                deckBEngine.triggerVinylBrake()
            }
            hapticsController.triggerPadImpact(style: .macro)

        case .backspin:
            switch side {
            case .deckA:
                deckAEngine.triggerBackspinImpulse()
            case .deckB:
                deckBEngine.triggerBackspinImpulse()
            }
            hapticsController.triggerPadImpact(style: .macro)

        case .hpfAir:
            toggleFilterMacro(.hpfAir, opposing: .lpfWash, activeValue: 0.58, for: side)

        case .lpfWash:
            toggleFilterMacro(.lpfWash, opposing: .hpfAir, activeValue: -0.62, for: side)

        case .echoOut:
            let enabled = toggleMacroBit(.echoOut, for: side)
            if enabled {
                setDeckFilter(0.45, for: side)
                setDeckEQ(low: 0.25, mid: 0.72, high: 1.15, for: side)
            } else {
                setDeckFilter(0.0, for: side)
                setDeckEQ(low: 1.0, mid: 1.0, high: 1.0, for: side)
            }
            hapticsController.triggerPadImpact(style: .macro)

        case .slip:
            let enabled = toggleMacroBit(.slip, for: side)
            if enabled {
                let anchor = audioEngine.currentPlayheadSample(for: side)
                if side == .deckA { slipAnchorSampleA = anchor } else { slipAnchorSampleB = anchor }
            } else {
                let anchor = (side == .deckA) ? slipAnchorSampleA : slipAnchorSampleB
                if let saved = anchor {
                    audioEngine.requestSeek(samplePosition: saved, for: side)
                }
                if side == .deckA { slipAnchorSampleA = nil } else { slipAnchorSampleB = nil }
            }
            hapticsController.triggerPadImpact(style: .macro)

        case .keyLock:
            _ = toggleMacroBit(.keyLock, for: side)
            hapticsController.triggerPadImpact(style: .macro)

        case .bassSwap:
            toggleBassSwap()
        }
    }

    // MARK: - Studio Mixer (3-Band EQ, Tone Filter, Bass Swap, Crossfader)

    public func setDeckFilter(_ value: Float, for side: JogDeckSide) {
        let clamped = min(max(value.isFinite ? value : 0.0, -1.0), 1.0)
        switch side {
        case .deckA:
            deckAMixer.filter = clamped
        case .deckB:
            deckBMixer.filter = clamped
        }
        audioEngine.setToneFilter(clamped, for: side)
    }

    public func setDeckEQ(low: Float, mid: Float, high: Float, for side: JogDeckSide) {
        let sLow = min(max(low.isFinite ? low : 1.0, 0.0), 2.0)
        let sMid = min(max(mid.isFinite ? mid : 1.0, 0.0), 2.0)
        let sHigh = min(max(high.isFinite ? high : 1.0, 0.0), 2.0)
        switch side {
        case .deckA:
            deckAMixer.lowGain = sLow
            deckAMixer.midGain = sMid
            deckAMixer.highGain = sHigh
        case .deckB:
            deckBMixer.lowGain = sLow
            deckBMixer.midGain = sMid
            deckBMixer.highGain = sHigh
        }
        audioEngine.setEQGains(low: sLow, mid: sMid, high: sHigh, for: side)
    }

    public func toggleBassSwap() {
        isBassSwapped.toggle()
        if isBassSwapped {
            deckAPads.activeMacros.insert(.bassSwap)
            deckBPads.activeMacros.insert(.bassSwap)
            setDeckEQ(low: 0.0, mid: deckAMixer.midGain, high: deckAMixer.highGain, for: .deckA)
            setDeckEQ(low: 1.0, mid: deckBMixer.midGain, high: deckBMixer.highGain, for: .deckB)
        } else {
            deckAPads.activeMacros.remove(.bassSwap)
            deckBPads.activeMacros.remove(.bassSwap)
            setDeckEQ(low: 1.0, mid: deckAMixer.midGain, high: deckAMixer.highGain, for: .deckA)
            setDeckEQ(low: 0.0, mid: deckBMixer.midGain, high: deckBMixer.highGain, for: .deckB)
        }
        hapticsController.triggerPadImpact(style: .macro)
    }

    public func setCrossfader(_ value: Float) {
        let clamped = min(max(value.isFinite ? value : 0.5, 0.0), 1.0)
        crossfaderPosition = clamped
        audioEngine.setCrossfaderPosition(clamped)
        audioEngine.publishPhysicsState(deckAEngine.currentSnapshot(), for: .deckA)
        audioEngine.publishPhysicsState(deckBEngine.currentSnapshot(), for: .deckB)
    }

    // MARK: - Formatting Helpers

    public func formattedPitch(_ delta: Double) -> String {
        let pct = delta * 100.0
        if abs(pct) < 0.05 {
            return "+0.0%"
        }
        return String(format: "%+.1f%%", pct)
    }

    public func formattedBpm(baseBpm: Double = 128.0, pitchDelta: Double) -> String {
        let liveBpm = max(40.0, baseBpm * (1.0 + pitchDelta))
        return String(format: "%.1f", liveBpm)
    }

    private func liveBpmValue(for side: JogDeckSide, baseBpm: Double = 128.0) -> Double {
        let pitch = (side == .deckA) ? deckAPitchDelta : deckBPitchDelta
        return max(40.0, baseBpm * (1.0 + pitch))
    }

    @discardableResult
    private func toggleMacroBit(_ macro: PerformanceMacroAction, for side: JogDeckSide) -> Bool {
        switch side {
        case .deckA:
            if deckAPads.activeMacros.contains(macro) {
                deckAPads.activeMacros.remove(macro)
                return false
            } else {
                deckAPads.activeMacros.insert(macro)
                return true
            }
        case .deckB:
            if deckBPads.activeMacros.contains(macro) {
                deckBPads.activeMacros.remove(macro)
                return false
            } else {
                deckBPads.activeMacros.insert(macro)
                return true
            }
        }
    }

    private func toggleFilterMacro(
        _ macro: PerformanceMacroAction,
        opposing: PerformanceMacroAction,
        activeValue: Float,
        for side: JogDeckSide
    ) {
        let enabled = toggleMacroBit(macro, for: side)
        if enabled {
            switch side {
            case .deckA: deckAPads.activeMacros.remove(opposing)
            case .deckB: deckBPads.activeMacros.remove(opposing)
            }
            setDeckFilter(activeValue, for: side)
        } else {
            setDeckFilter(0.0, for: side)
        }
        hapticsController.triggerPadImpact(style: .macro)
    }
}

/// Root SwiftUI view implementing the Universal Pure White (`#FFFFFF`) Swiss Minimalist DJ console:
/// - **iPhone (`.compact`)**: compact header, `A | A•B | B`, dual RGB waveforms, dominant Metal jogs,
///   collapsible tactile Performance Pads, `PLAY/PAUSE · CUE · LIVE`, and `A —|— B` crossfader.
/// - **iPad / iPad Pro (`.regular`, 120 Hz)**: stacked parallel full-width RGB waveforms with shared phase line,
///   3-column studio console (Deck A Metal jog | Central Mixer `HIGH/MID/LOW/FILTER` + `BASS SWAP` + `A—|—B` | Deck B Metal jog),
///   and dual simultaneously visible independent 8-pad (`4×2`) Performance Pad banks.
public struct StudioShellRootView: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    @StateObject private var shellThemeStore = AppShellThemeStore()
    @StateObject private var jogSkinStore = JogSkinSelectionStore()
    @StateObject private var coverTextureStore = DeckCoverTextureStore()
    @StateObject private var physicsCoordinator = StudioDeckPhysicsCoordinator()
    @State private var layoutMode: StudioDeckLayoutMode = .dual
    @State private var compactPadDeck: JogDeckSide = .deckA
    @State private var isCompactPadsExpanded: Bool = true
    @State private var presentedSettingsSection: PersonalizationSection?

    public init() {}

    public var body: some View {
        GeometryReader { proxy in
            let isLandscapeOrRegular = horizontalSizeClass == .regular || proxy.size.width > proxy.size.height
            ZStack {
                AppShellDesignTokens.canvasPrimary
                    .ignoresSafeArea()

                if shellThemeStore.activeVariant.showsTechnicalGrid {
                    TechnicalSpacingGridOverlay()
                        .ignoresSafeArea()
                }

                Group {
                    if isLandscapeOrRegular {
                        iPadProStudioConsoleLayout
                    } else {
                        iPhoneCompactStudioLayout
                    }
                }
                .frame(width: proxy.size.width, height: proxy.size.height, alignment: .top)
                .clipped()
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
            .clipped()
        }
        .pureWhiteShellSurface()
        .sheet(item: $presentedSettingsSection) { section in
            AppShellPersonalizationView(
                shellThemeStore: shellThemeStore,
                jogSkinStore: jogSkinStore,
                coverTextureStore: coverTextureStore,
                audioEngine: physicsCoordinator.audioEngine,
                hapticsController: physicsCoordinator.hapticsController,
                initialSection: section,
                buildFingerprint: .current
            ) {
                presentedSettingsSection = nil
            }
            .pureWhiteShellSurface()
        }
    }

    // MARK: - iPhone (.compact) Layout

    private var iPhoneCompactStudioLayout: some View {
        VStack(spacing: 8) {
            studioTopHeaderBar(compact: true)
            compactTrackAndModeBar
            waveformSection
            dominantDeckBayArea
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            compactPerformancePadsTray
            compactTransportAndCrossfaderBar
        }
        .padding(.horizontal, AppShellDesignTokens.horizontalPadding)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    // MARK: - iPad / iPad Pro 120 Hz (.regular) 3-Column Studio Console

    private var iPadProStudioConsoleLayout: some View {
        VStack(spacing: 10) {
            studioTopHeaderBar(compact: false)
            iPadStackedParallelWaveforms
            iPadThreeColumnConsoleBay
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            iPadDualPerformancePadsRow
        }
        .padding(.horizontal, 18)
        .padding(.top, 10)
        .padding(.bottom, 12)
    }

    // MARK: - Shared Pure White Top Navigation Header

    private func studioTopHeaderBar(compact: Bool) -> some View {
        HStack(spacing: compact ? 6 : 10) {
            HStack(spacing: 5) {
                Circle()
                    .strokeBorder(AppShellDesignTokens.inkPrimary, lineWidth: 1.5)
                    .background(Circle().fill(Color(red: 0.07, green: 0.08, blue: 0.10)))
                    .overlay(Circle().fill(Color(red: 0.0, green: 0.90, blue: 1.0)).frame(width: 5, height: 5))
                    .frame(width: compact ? 16 : 18, height: compact ? 16 : 18)

                VStack(alignment: .leading, spacing: 0) {
                    Text("ARTSS DJ")
                        .font(.system(size: compact ? 11 : 13, weight: .heavy, design: .monospaced))
                        .tracking(1.0)
                        .foregroundColor(AppShellDesignTokens.inkPrimary)
                        .minimumScaleFactor(0.75)
                    Text("iDJARTSS")
                        .font(.system(size: 7.5, weight: .semibold, design: .monospaced))
                        .tracking(1.6)
                        .foregroundColor(AppShellDesignTokens.inkSecondary)
                }
            }

            Button {
                physicsCoordinator.toggleLiveRecording()
            } label: {
                HStack(spacing: 4) {
                    Circle()
                        .fill(
                            physicsCoordinator.isLiveRecording
                                ? AppShellDesignTokens.accentDeckB
                                : AppShellDesignTokens.inkSecondary.opacity(0.45)
                        )
                        .frame(width: 6, height: 6)
                    Text("REC")
                        .font(AppShellTypography.sectionLabel)
                }
                .foregroundColor(
                    physicsCoordinator.isLiveRecording
                        ? AppShellDesignTokens.surfacePillActiveInk
                        : AppShellDesignTokens.inkPrimary
                )
                .padding(.horizontal, 9)
                .padding(.vertical, 6)
                .background(
                    Capsule()
                        .fill(
                            physicsCoordinator.isLiveRecording
                                ? AppShellDesignTokens.surfacePillActive
                                : AppShellDesignTokens.surfaceElevated
                        )
                )
                .overlay(
                    Capsule()
                        .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                )
            }
            .buttonStyle(.plain)

            Spacer(minLength: 4)

            Button {
                presentedSettingsSection = .jog
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "tray.full")
                        .font(.system(size: 11, weight: .semibold))
                    Text("КРЕЙТ")
                        .font(AppShellTypography.sectionLabel)
                }
                .foregroundColor(AppShellDesignTokens.inkPrimary)
                .padding(.horizontal, 9)
                .padding(.vertical, 6)
                .background(Capsule().fill(AppShellDesignTokens.surfaceElevated))
                .overlay(
                    Capsule()
                        .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                )
            }
            .buttonStyle(.plain)

            Button {
                presentedSettingsSection = .shell
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 11, weight: .semibold))
                    Text(compact ? "НАСТР." : "НАСТРОЙКИ")
                        .font(AppShellTypography.sectionLabel)
                }
                .foregroundColor(AppShellDesignTokens.inkPrimary)
                .padding(.horizontal, 9)
                .padding(.vertical, 6)
                .background(Capsule().fill(AppShellDesignTokens.surfaceElevated))
                .overlay(
                    Capsule()
                        .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                )
            }
            .buttonStyle(.plain)
        }
    }

    private var compactTrackAndModeBar: some View {
        HStack(spacing: 8) {
            Button {
                presentedSettingsSection = .jog
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "circle.circle")
                        .font(.system(size: 11, weight: .semibold))
                    Text("ДЖОГИ")
                        .font(AppShellTypography.sectionLabel)
                }
                .foregroundColor(AppShellDesignTokens.inkPrimary)
                .padding(.horizontal, 9)
                .padding(.vertical, 6)
                .background(Capsule().fill(AppShellDesignTokens.surfaceElevated))
                .overlay(
                    Capsule()
                        .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                )
            }
            .buttonStyle(.plain)

            Spacer(minLength: 4)

            deckModeSegmentedControl

            Spacer(minLength: 4)

            Button {
                presentedSettingsSection = .shell
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "square.grid.2x2")
                        .font(.system(size: 11, weight: .semibold))
                    Text("ОБОЛ.")
                        .font(AppShellTypography.sectionLabel)
                }
                .foregroundColor(AppShellDesignTokens.inkPrimary)
                .padding(.horizontal, 9)
                .padding(.vertical, 6)
                .background(Capsule().fill(AppShellDesignTokens.surfaceElevated))
                .overlay(
                    Capsule()
                        .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                )
            }
            .buttonStyle(.plain)
        }
    }

    private var deckModeSegmentedControl: some View {
        HStack(spacing: 2) {
            ForEach(StudioDeckLayoutMode.allCases) { mode in
                let isSelected = layoutMode == mode
                Button {
                    layoutMode = mode
                    if mode == .deckA { compactPadDeck = .deckA }
                    if mode == .deckB { compactPadDeck = .deckB }
                } label: {
                    Text(mode.rawValue)
                        .font(AppShellTypography.segmentLabel)
                        .foregroundColor(
                            isSelected
                                ? AppShellDesignTokens.surfacePillActiveInk
                                : AppShellDesignTokens.inkPrimary
                        )
                        .padding(.horizontal, 12)
                        .padding(.vertical, 5)
                        .background(
                            Capsule()
                                .fill(
                                    isSelected
                                        ? AppShellDesignTokens.surfacePillActive
                                        : AppShellDesignTokens.surfaceElevated
                                )
                        )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2)
        .background(
            Capsule()
                .fill(AppShellDesignTokens.surfaceElevated)
        )
        .overlay(
            Capsule()
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }

    // MARK: - iPhone RGB Waveform Strips

    private var waveformSection: some View {
        VStack(spacing: 5) {
            if layoutMode == .deckA || layoutMode == .dual {
                PureWhiteRgbWaveformStrip(
                    deckTitle: "A",
                    accentColor: shellThemeStore.activeVariant.deckAAccent,
                    bpmText: physicsCoordinator.formattedBpm(pitchDelta: physicsCoordinator.deckAPitchDelta),
                    pitchText: physicsCoordinator.formattedPitch(physicsCoordinator.deckAPitchDelta),
                    timecodeText: "00:00.0",
                    isPlaying: physicsCoordinator.deckAPlaying,
                    stripHeight: 22,
                    onTogglePlay: { physicsCoordinator.togglePlay(.deckA) }
                )
            }

            if layoutMode == .dual {
                clubWaveformStatusStrip
            }

            if layoutMode == .deckB || layoutMode == .dual {
                PureWhiteRgbWaveformStrip(
                    deckTitle: "B",
                    accentColor: shellThemeStore.activeVariant.deckBAccent,
                    bpmText: physicsCoordinator.formattedBpm(pitchDelta: physicsCoordinator.deckBPitchDelta),
                    pitchText: physicsCoordinator.formattedPitch(physicsCoordinator.deckBPitchDelta),
                    timecodeText: "00:00.0",
                    isPlaying: physicsCoordinator.deckBPlaying,
                    stripHeight: 22,
                    onTogglePlay: { physicsCoordinator.togglePlay(.deckB) }
                )
            }
        }
    }

    // MARK: - iPad Stacked Parallel Waveforms with Continuous Center Phase Alignment Line

    private var iPadStackedParallelWaveforms: some View {
        VStack(spacing: 6) {
            ZStack {
                VStack(spacing: 4) {
                    PureWhiteRgbWaveformStrip(
                        deckTitle: "A",
                        accentColor: shellThemeStore.activeVariant.deckAAccent,
                        bpmText: physicsCoordinator.formattedBpm(pitchDelta: physicsCoordinator.deckAPitchDelta),
                        pitchText: physicsCoordinator.formattedPitch(physicsCoordinator.deckAPitchDelta),
                        timecodeText: "00:00.0",
                        isPlaying: physicsCoordinator.deckAPlaying,
                        stripHeight: 30,
                        onTogglePlay: { physicsCoordinator.togglePlay(.deckA) }
                    )

                    PureWhiteRgbWaveformStrip(
                        deckTitle: "B",
                        accentColor: shellThemeStore.activeVariant.deckBAccent,
                        bpmText: physicsCoordinator.formattedBpm(pitchDelta: physicsCoordinator.deckBPitchDelta),
                        pitchText: physicsCoordinator.formattedPitch(physicsCoordinator.deckBPitchDelta),
                        timecodeText: "00:00.0",
                        isPlaying: physicsCoordinator.deckBPlaying,
                        stripHeight: 30,
                        onTogglePlay: { physicsCoordinator.togglePlay(.deckB) }
                    )
                }

                // Continuous vertical phase-alignment needle spanning Deck A & Deck B waveforms
                Rectangle()
                    .fill(AppShellDesignTokens.inkPrimary)
                    .frame(width: 1.5)
                    .allowsHitTesting(false)
            }

            clubWaveformStatusStrip
        }
    }

    /// Minimalist pure-white club status bar between Deck A & Deck B waveforms (zero automotive gauges).
    private var clubWaveformStatusStrip: some View {
        HStack(spacing: 8) {
            Text("PHASE · PITCH · KEY LOCK")
                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                .tracking(0.8)
                .foregroundColor(AppShellDesignTokens.inkSecondary)

            Spacer(minLength: 4)

            Text("A \(physicsCoordinator.formattedPitch(physicsCoordinator.deckAPitchDelta))")
                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                .monospacedDigit()
                .foregroundColor(AppShellDesignTokens.inkPrimary)

            Text("·")
                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                .foregroundColor(AppShellDesignTokens.inkSecondary)

            Text("B \(physicsCoordinator.formattedPitch(physicsCoordinator.deckBPitchDelta))")
                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                .monospacedDigit()
                .foregroundColor(AppShellDesignTokens.inkPrimary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 4)
        .background(AppShellDesignTokens.surfaceElevated)
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }

    // MARK: - iPhone Dominant GPU Metal Jog Areas

    private var dominantDeckBayArea: some View {
        GeometryReader { proxy in
            let isLandscape = proxy.size.width > proxy.size.height
            let spacing: CGFloat = 12

            Group {
                switch layoutMode {
                case .deckA:
                    let side = max(120, min(proxy.size.width, proxy.size.height) * 0.92)
                    deckJogComposite(
                        deckSide: .deckA,
                        selection: jogSkinStore.deckASkin,
                        side: side
                    )
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                case .deckB:
                    let side = max(120, min(proxy.size.width, proxy.size.height) * 0.92)
                    deckJogComposite(
                        deckSide: .deckB,
                        selection: jogSkinStore.deckBSkin,
                        side: side
                    )
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                case .dual:
                    if isLandscape {
                        let side = max(108, min((proxy.size.width - spacing) / 2.0, proxy.size.height) * 0.94)
                        HStack(spacing: spacing) {
                            deckJogComposite(
                                deckSide: .deckA,
                                selection: jogSkinStore.deckASkin,
                                side: side
                            )
                            deckJogComposite(
                                deckSide: .deckB,
                                selection: jogSkinStore.deckBSkin,
                                side: side
                            )
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    } else {
                        let side = max(108, min(proxy.size.width * 0.86, (proxy.size.height - spacing) / 2.0) * 0.96)
                        VStack(spacing: spacing) {
                            deckJogComposite(
                                deckSide: .deckA,
                                selection: jogSkinStore.deckASkin,
                                side: side
                            )
                            deckJogComposite(
                                deckSide: .deckB,
                                selection: jogSkinStore.deckBSkin,
                                side: side
                            )
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
    }

    // MARK: - iPhone Collapsible Performance Pads + Transport & Crossfader

    private var compactPerformancePadsTray: some View {
        let activeSide: JogDeckSide = {
            switch layoutMode {
            case .deckA: return .deckA
            case .deckB: return .deckB
            case .dual: return compactPadDeck
            }
        }()
        let activePadState = (activeSide == .deckA) ? physicsCoordinator.deckAPads : physicsCoordinator.deckBPads

        return VStack(spacing: 6) {
            HStack(spacing: 8) {
                Button {
                    isCompactPadsExpanded.toggle()
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: isCompactPadsExpanded ? "chevron.down" : "chevron.up")
                            .font(.system(size: 9, weight: .bold))
                        Text("PERFORMANCE PADS")
                            .font(AppShellTypography.sectionLabel)
                    }
                    .foregroundColor(AppShellDesignTokens.inkPrimary)
                }
                .buttonStyle(.plain)

                Spacer(minLength: 4)

                if layoutMode == .dual {
                    HStack(spacing: 3) {
                        ForEach(JogDeckSide.allCases) { side in
                            let selected = compactPadDeck == side
                            Button {
                                compactPadDeck = side
                            } label: {
                                Text("DECK \(side.label)")
                                    .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                    .foregroundColor(
                                        selected
                                            ? AppShellDesignTokens.surfacePillActiveInk
                                            : AppShellDesignTokens.inkSecondary
                                    )
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(
                                        Capsule()
                                            .fill(
                                                selected
                                                    ? AppShellDesignTokens.surfacePillActive
                                                    : AppShellDesignTokens.surfaceElevated
                                            )
                                    )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            if isCompactPadsExpanded {
                performancePadBank(for: activeSide, state: activePadState, compactHeight: true)
            }
        }
    }

    private var compactTransportAndCrossfaderBar: some View {
        let activeDeck: JogDeckSide = (layoutMode == .deckB) ? .deckB : compactPadDeck
        let isPlaying = (activeDeck == .deckA) ? physicsCoordinator.deckAPlaying : physicsCoordinator.deckBPlaying

        return VStack(spacing: 6) {
            HStack(spacing: 6) {
                Button {
                    physicsCoordinator.togglePlay(activeDeck)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: isPlaying ? "pause.fill" : "play.fill")
                            .font(.system(size: 10, weight: .bold))
                        Text(isPlaying ? "PAUSE \(activeDeck.label)" : "PLAY \(activeDeck.label)")
                            .font(.system(size: 10, weight: .bold, design: .monospaced))
                    }
                    .foregroundColor(
                        isPlaying
                            ? AppShellDesignTokens.surfacePillActiveInk
                            : AppShellDesignTokens.inkPrimary
                    )
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 7)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(
                                isPlaying
                                    ? AppShellDesignTokens.surfacePillActive
                                    : AppShellDesignTokens.surfaceElevated
                            )
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                    )
                }
                .buttonStyle(.plain)

                Button {
                    physicsCoordinator.triggerCue(activeDeck)
                } label: {
                    Text("CUE \(activeDeck.label)")
                        .font(.system(size: 10, weight: .bold, design: .monospaced))
                        .foregroundColor(AppShellDesignTokens.inkPrimary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 7)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(AppShellDesignTokens.surfaceElevated)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                        )
                }
                .buttonStyle(.plain)

                Button {
                    physicsCoordinator.toggleBassSwap()
                } label: {
                    Text("LIVE")
                        .font(.system(size: 10, weight: .bold, design: .monospaced))
                        .foregroundColor(
                            physicsCoordinator.isBassSwapped
                                ? AppShellDesignTokens.surfacePillActiveInk
                                : AppShellDesignTokens.inkPrimary
                        )
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(
                                    physicsCoordinator.isBassSwapped
                                        ? AppShellDesignTokens.surfacePillActive
                                        : AppShellDesignTokens.surfaceElevated
                                )
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                        )
                }
                .buttonStyle(.plain)
            }

            crossfaderControlRow
        }
    }

    // MARK: - iPad 3-Column Studio Console Center (Deck A | Central Mixer | Deck B)

    private var iPadThreeColumnConsoleBay: some View {
        GeometryReader { proxy in
            let mixerWidth: CGFloat = min(max(proxy.size.width * 0.25, 224), 288)
            let deckColumnWidth = max(140, (proxy.size.width - mixerWidth - 28) * 0.5)
            let jogSide = max(140, min(deckColumnWidth, proxy.size.height) * 0.94)

            HStack(alignment: .center, spacing: 14) {
                deckJogComposite(
                    deckSide: .deckA,
                    selection: jogSkinStore.deckASkin,
                    side: jogSide
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                iPadCentralStudioMixer
                    .frame(width: mixerWidth)
                    .frame(maxHeight: .infinity)

                deckJogComposite(
                    deckSide: .deckB,
                    selection: jogSkinStore.deckBSkin,
                    side: jogSide
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    private var iPadCentralStudioMixer: some View {
        VStack(spacing: 10) {
            HStack {
                Text("MIXER A / B")
                    .font(AppShellTypography.sectionLabel)
                    .foregroundColor(AppShellDesignTokens.inkSecondary)
                Spacer()
                Button {
                    physicsCoordinator.setDeckEQ(low: 1.0, mid: 1.0, high: 1.0, for: .deckA)
                    physicsCoordinator.setDeckEQ(low: 1.0, mid: 1.0, high: 1.0, for: .deckB)
                    physicsCoordinator.setDeckFilter(0.0, for: .deckA)
                    physicsCoordinator.setDeckFilter(0.0, for: .deckB)
                } label: {
                    Text("FLAT")
                        .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                        .foregroundColor(AppShellDesignTokens.inkSecondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(Capsule().fill(AppShellDesignTokens.surfaceElevated))
                        .overlay(
                            Capsule()
                                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                        )
                }
                .buttonStyle(.plain)
            }

            HStack(alignment: .top, spacing: 10) {
                mixerDeckStrip(
                    title: "A",
                    accent: shellThemeStore.activeVariant.deckAAccent,
                    mixer: physicsCoordinator.deckAMixer,
                    onChangeEQ: { l, m, h in physicsCoordinator.setDeckEQ(low: l, mid: m, high: h, for: .deckA) },
                    onChangeFilter: { f in physicsCoordinator.setDeckFilter(f, for: .deckA) }
                )

                Rectangle()
                    .fill(AppShellDesignTokens.hairlineStroke)
                    .frame(width: AppShellDesignTokens.hairlineWidth)

                mixerDeckStrip(
                    title: "B",
                    accent: shellThemeStore.activeVariant.deckBAccent,
                    mixer: physicsCoordinator.deckBMixer,
                    onChangeEQ: { l, m, h in physicsCoordinator.setDeckEQ(low: l, mid: m, high: h, for: .deckB) },
                    onChangeFilter: { f in physicsCoordinator.setDeckFilter(f, for: .deckB) }
                )
            }

            Button {
                physicsCoordinator.toggleBassSwap()
            } label: {
                HStack(spacing: 6) {
                    Circle()
                        .fill(
                            physicsCoordinator.isBassSwapped
                                ? AppShellDesignTokens.accentFx
                                : AppShellDesignTokens.inkSecondary.opacity(0.35)
                        )
                        .frame(width: 6, height: 6)
                    Text("BASS SWAP")
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                }
                .foregroundColor(
                    physicsCoordinator.isBassSwapped
                        ? AppShellDesignTokens.surfacePillActiveInk
                        : AppShellDesignTokens.inkPrimary
                )
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(
                            physicsCoordinator.isBassSwapped
                                ? AppShellDesignTokens.surfacePillActive
                                : AppShellDesignTokens.surfaceElevated
                        )
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                )
            }
            .buttonStyle(.plain)

            crossfaderControlRow
        }
        .padding(10)
        .background(AppShellDesignTokens.canvasPrimary)
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }

    private func mixerDeckStrip(
        title: String,
        accent: Color,
        mixer: DeckMixerChannelState,
        onChangeEQ: @escaping (Float, Float, Float) -> Void,
        onChangeFilter: @escaping (Float) -> Void
    ) -> some View {
        VStack(spacing: 6) {
            HStack(spacing: 4) {
                Rectangle()
                    .fill(accent)
                    .frame(width: 3, height: 10)
                Text("CH \(title)")
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .foregroundColor(AppShellDesignTokens.inkPrimary)
            }

            mixerBandSlider(
                label: "HIGH",
                value: Binding(
                    get: { Double(mixer.highGain) },
                    set: { onChangeEQ(mixer.lowGain, mixer.midGain, Float($0)) }
                ),
                range: 0.0...2.0
            )

            mixerBandSlider(
                label: "MID",
                value: Binding(
                    get: { Double(mixer.midGain) },
                    set: { onChangeEQ(mixer.lowGain, Float($0), mixer.highGain) }
                ),
                range: 0.0...2.0
            )

            mixerBandSlider(
                label: "LOW",
                value: Binding(
                    get: { Double(mixer.lowGain) },
                    set: { onChangeEQ(Float($0), mixer.midGain, mixer.highGain) }
                ),
                range: 0.0...2.0
            )

            mixerBandSlider(
                label: "FILTER",
                value: Binding(
                    get: { Double(mixer.filter) },
                    set: { onChangeFilter(Float($0)) }
                ),
                range: -1.0...1.0
            )
        }
        .frame(maxWidth: .infinity)
    }

    private func mixerBandSlider(
        label: String,
        value: Binding<Double>,
        range: ClosedRange<Double>
    ) -> some View {
        VStack(spacing: 2) {
            HStack {
                Text(label)
                    .font(.system(size: 8.5, weight: .semibold, design: .monospaced))
                    .foregroundColor(AppShellDesignTokens.inkSecondary)
                Spacer(minLength: 2)
                Text(String(format: "%.2f", value.wrappedValue))
                    .font(.system(size: 8.5, weight: .semibold, design: .monospaced))
                    .monospacedDigit()
                    .foregroundColor(AppShellDesignTokens.inkPrimary)
            }

            Slider(value: value, in: range)
                .tint(AppShellDesignTokens.inkPrimary)
        }
    }

    // MARK: - iPad Dual Simultaneously Visible Performance Pads + Transport

    private var iPadDualPerformancePadsRow: some View {
        HStack(spacing: 14) {
            iPadDeckTransportAndPads(
                side: .deckA,
                isPlaying: physicsCoordinator.deckAPlaying,
                padState: physicsCoordinator.deckAPads
            )

            iPadDeckTransportAndPads(
                side: .deckB,
                isPlaying: physicsCoordinator.deckBPlaying,
                padState: physicsCoordinator.deckBPads
            )
        }
    }

    private func iPadDeckTransportAndPads(
        side: JogDeckSide,
        isPlaying: Bool,
        padState: DeckPerformancePadState
    ) -> some View {
        HStack(spacing: 8) {
            VStack(spacing: 6) {
                Button {
                    physicsCoordinator.togglePlay(side)
                } label: {
                    VStack(spacing: 3) {
                        Image(systemName: isPlaying ? "pause.fill" : "play.fill")
                            .font(.system(size: 13, weight: .bold))
                        Text(isPlaying ? "PAUSE" : "PLAY")
                            .font(.system(size: 9, weight: .bold, design: .monospaced))
                    }
                    .foregroundColor(
                        isPlaying
                            ? AppShellDesignTokens.surfacePillActiveInk
                            : AppShellDesignTokens.inkPrimary
                    )
                    .frame(width: 60)
                    .frame(maxHeight: .infinity)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(
                                isPlaying
                                    ? AppShellDesignTokens.surfacePillActive
                                    : AppShellDesignTokens.surfaceElevated
                            )
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                    )
                }
                .buttonStyle(.plain)

                Button {
                    physicsCoordinator.triggerCue(side)
                } label: {
                    Text("CUE")
                        .font(.system(size: 10, weight: .bold, design: .monospaced))
                        .foregroundColor(AppShellDesignTokens.inkPrimary)
                        .frame(width: 60)
                        .frame(maxHeight: .infinity)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(AppShellDesignTokens.surfaceElevated)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                        )
                }
                .buttonStyle(.plain)
            }
            .frame(height: 132)

            performancePadBank(for: side, state: padState, compactHeight: false)
        }
        .frame(maxWidth: .infinity)
    }

    private func performancePadBank(
        for side: JogDeckSide,
        state: DeckPerformancePadState,
        compactHeight: Bool
    ) -> some View {
        PerformancePadBankView(
            deckSide: side,
            state: state,
            compactHeight: compactHeight,
            onSelectMode: { mode in physicsCoordinator.selectPadMode(mode, for: side) },
            onHotCueTap: { slot in physicsCoordinator.handleHotCueTap(slot: slot, for: side) },
            onHotCueClear: { slot in physicsCoordinator.handleHotCueClear(slot: slot, for: side) },
            onAutoLoopTap: { spec in physicsCoordinator.handleAutoLoopTap(spec, for: side) },
            onBeatJumpTap: { spec in physicsCoordinator.handleBeatJumpTap(spec, for: side) },
            onMacroTap: { macro in physicsCoordinator.handleMacroTap(macro, for: side) }
        )
    }

    private var crossfaderControlRow: some View {
        HStack(spacing: 8) {
            Text("A")
                .font(.system(size: 10, weight: .heavy, design: .monospaced))
                .foregroundColor(AppShellDesignTokens.inkPrimary)

            Slider(
                value: Binding(
                    get: { Double(physicsCoordinator.crossfaderPosition) },
                    set: { physicsCoordinator.setCrossfader(Float($0)) }
                ),
                in: 0.0...1.0
            )
            .tint(AppShellDesignTokens.inkPrimary)

            Text("B")
                .font(.system(size: 10, weight: .heavy, design: .monospaced))
                .foregroundColor(AppShellDesignTokens.inkPrimary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(AppShellDesignTokens.surfaceElevated)
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }

    // MARK: - Shared Metal Jog Deck Composite

    private func deckJogComposite(
        deckSide: JogDeckSide,
        selection: JogSkinSelection,
        side: CGFloat
    ) -> some View {
        let isDeckA = deckSide == .deckA
        let engine = isDeckA ? physicsCoordinator.deckAEngine : physicsCoordinator.deckBEngine
        let isPlaying = isDeckA ? physicsCoordinator.deckAPlaying : physicsCoordinator.deckBPlaying
        let pitchDelta = isDeckA ? physicsCoordinator.deckAPitchDelta : physicsCoordinator.deckBPitchDelta
        let activeZone = isDeckA ? physicsCoordinator.deckAActiveZone : physicsCoordinator.deckBActiveZone

        return ZStack {
            MetalJogDeckRepresentable(
                deckSide: deckSide,
                selection: selection,
                physicsEngine: engine,
                coverTextureStore: coverTextureStore,
                coverRevision: coverTextureStore.coverRevision,
                isPlaying: isPlaying,
                onTelemetrySnapshot: { [weak physicsCoordinator] snapshot in
                    Task { @MainActor in
                        physicsCoordinator?.receiveTelemetry(snapshot, for: deckSide)
                    }
                }
            )
            StudioJogTelemetryOverlay(
                deckSide: deckSide,
                selection: selection,
                diameter: side,
                bpmText: physicsCoordinator.formattedBpm(pitchDelta: pitchDelta),
                pitchText: physicsCoordinator.formattedPitch(pitchDelta),
                isTrackLoaded: isPlaying,
                activeZone: activeZone
            )
        }
        .frame(width: side, height: side)
    }
}

// MARK: - Ultra-Lightweight Retina Vector Telemetry Overlay (Zero Touch Interference)

private struct StudioJogTelemetryOverlay: View {
    let deckSide: JogDeckSide
    let selection: JogSkinSelection
    let diameter: CGFloat
    let bpmText: String
    let pitchText: String
    let isTrackLoaded: Bool
    let activeZone: JogTouchZone?

    private var activeZoneCaption: String? {
        switch activeZone {
        case .vinylScratch:
            return "SCRATCH"
        case .pitchBendRim:
            return "PITCH"
        case nil:
            return nil
        }
    }

    var body: some View {
        let scale = max(diameter / 240.0, 0.52)

        Group {
            switch selection.family {
            case .silverCarbon:
                silverCarbonOverlay(scale: scale)
            case .silkFlow:
                silkFlowOverlay(scale: scale)
            case .miniDiscCollector:
                miniDiscCollectorOverlay(scale: scale)
            case .miniDiscObsidian:
                miniDiscObsidianOverlay(scale: scale)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func silverCarbonOverlay(scale: CGFloat) -> some View {
        let isCrimson = selection.silverCarbonVariant == .silverCarbonCrimson
        let accentColor = isCrimson
            ? Color(.displayP3, red: 0.98, green: 0.10, blue: 0.20, opacity: 1.0)
            : Color(.displayP3, red: 0.04, green: 0.80, blue: 1.00, opacity: 1.0)

        ZStack {
            VStack(spacing: 2 * scale) {
                Text(deckSide.label)
                    .font(.system(size: max(18, 28 * scale), weight: .heavy, design: .rounded))
                    .foregroundColor(.white)

                if let zone = activeZoneCaption {
                    Text(zone)
                        .font(.system(size: max(7, 8.5 * scale), weight: .bold, design: .monospaced))
                        .tracking(0.8)
                        .foregroundColor(accentColor)
                    if activeZone == .pitchBendRim {
                        Text(pitchText)
                            .font(.system(size: max(8, 9.5 * scale), weight: .semibold, design: .monospaced))
                            .monospacedDigit()
                            .foregroundColor(accentColor)
                    }
                }
            }

            VStack {
                Spacer()
                HStack(spacing: 4 * scale) {
                    Text(bpmText)
                        .font(.system(size: max(9, 11.5 * scale), weight: .bold, design: .monospaced))
                        .monospacedDigit()
                        .foregroundColor(.white)
                    Text("BPM")
                        .font(.system(size: max(6.5, 8 * scale), weight: .semibold, design: .monospaced))
                        .foregroundColor(accentColor)
                }
                .padding(.horizontal, 8 * scale)
                .padding(.vertical, 3 * scale)
                .background(
                    Capsule()
                        .fill(Color.black.opacity(0.76))
                )
                .overlay(
                    Capsule()
                        .stroke(accentColor.opacity(0.65), lineWidth: 0.8)
                )
                .padding(.bottom, diameter * 0.195)
            }
        }
    }

    @ViewBuilder
    private func silkFlowOverlay(scale: CGFloat) -> some View {
        VStack(spacing: 2.5 * scale) {
            Text(deckSide.label)
                .font(.system(size: max(15, 22 * scale), weight: .heavy, design: .rounded))
                .foregroundColor(.white)

            Text(activeZoneCaption ?? "\(bpmText) BPM")
                .font(.system(size: max(8.5, 10.5 * scale), weight: .semibold, design: .monospaced))
                .monospacedDigit()
                .foregroundColor(Color.white.opacity(0.88))

            if activeZone == .pitchBendRim {
                Text(pitchText)
                    .font(.system(size: max(8, 9.5 * scale), weight: .bold, design: .monospaced))
                    .monospacedDigit()
                    .foregroundColor(.white)
            } else if !isTrackLoaded {
                Text("+ LOAD")
                    .font(.system(size: max(7.5, 9 * scale), weight: .bold, design: .rounded))
                    .tracking(0.9)
                    .foregroundColor(Color.white.opacity(0.70))
            }
        }
    }

    @ViewBuilder
    private func miniDiscCollectorOverlay(scale: CGFloat) -> some View {
        let primaryInk = Color(white: 0.12)
        let secondaryInk = Color(white: 0.32)

        VStack(spacing: 2 * scale) {
            Text(deckSide.label)
                .font(.system(size: max(13, 18 * scale), weight: .heavy, design: .rounded))
                .foregroundColor(primaryInk)

            Text(activeZoneCaption ?? bpmText)
                .font(.system(size: max(8, 10 * scale), weight: .semibold, design: .monospaced))
                .monospacedDigit()
                .foregroundColor(secondaryInk)

            if activeZone == .pitchBendRim {
                Text(pitchText)
                    .font(.system(size: max(7.5, 9 * scale), weight: .bold, design: .monospaced))
                    .monospacedDigit()
                    .foregroundColor(primaryInk)
            }
        }
    }

    @ViewBuilder
    private func miniDiscObsidianOverlay(scale: CGFloat) -> some View {
        ZStack {
            VStack(alignment: .leading, spacing: 1.5 * scale) {
                Text("ARTSS · MONO")
                    .font(.system(size: max(6.5, 7.5 * scale), weight: .medium, design: .monospaced))
                    .tracking(1.1)
                    .foregroundColor(Color.white.opacity(0.68))

                Text(activeZoneCaption ?? "\(bpmText) BPM")
                    .font(.system(size: max(6.5, 7.5 * scale), weight: .semibold, design: .monospaced))
                    .monospacedDigit()
                    .foregroundColor(Color.white.opacity(0.48))
            }
            .offset(x: -diameter * 0.255, y: -diameter * 0.045)

            Text(deckSide.label)
                .font(.system(size: max(12, 16 * scale), weight: .bold, design: .rounded))
                .foregroundColor(Color(white: 0.10))
        }
    }
}

// MARK: - Narrow Contrast RGB Waveform Strip (Display P3)

private struct PureWhiteRgbWaveformStrip: View {
    let deckTitle: String
    let accentColor: Color
    let bpmText: String
    let pitchText: String
    let timecodeText: String
    let isPlaying: Bool
    let stripHeight: CGFloat
    let onTogglePlay: () -> Void

    private static let sampleProfile: [CGFloat] = [
        0.22, 0.45, 0.80, 0.62, 0.36, 0.90, 0.72, 0.40, 0.26, 0.58, 0.86, 0.66,
        0.34, 0.50, 0.94, 0.78, 0.44, 0.30, 0.68, 0.88, 0.54, 0.38, 0.74, 0.60,
        0.28, 0.52, 0.82, 0.64, 0.32, 0.70, 0.92, 0.48
    ]

    var body: some View {
        VStack(spacing: 4) {
            HStack(spacing: 8) {
                HStack(spacing: 5) {
                    Rectangle()
                        .fill(accentColor)
                        .frame(width: 3, height: 11)
                    Text("DECK \(deckTitle)")
                        .font(AppShellTypography.sectionLabel)
                        .foregroundColor(AppShellDesignTokens.inkPrimary)
                }

                Button(action: onTogglePlay) {
                    Image(systemName: isPlaying ? "pause.fill" : "play.fill")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundColor(isPlaying ? AppShellDesignTokens.surfacePillActiveInk : AppShellDesignTokens.inkPrimary)
                        .frame(width: 20, height: 16)
                        .background(
                            Capsule()
                                .fill(isPlaying ? AppShellDesignTokens.surfacePillActive : AppShellDesignTokens.surfaceElevated)
                        )
                        .overlay(
                            Capsule()
                                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                        )
                }
                .buttonStyle(.plain)

                Spacer(minLength: 4)

                Text("\(bpmText) BPM")
                    .font(AppShellTypography.bpmReadout)
                    .monospacedDigit()
                    .foregroundColor(AppShellDesignTokens.inkPrimary)

                Text(pitchText)
                    .font(AppShellTypography.pitchReadout)
                    .monospacedDigit()
                    .foregroundColor(AppShellDesignTokens.inkSecondary)

                Text(timecodeText)
                    .font(AppShellTypography.timecodeReadout)
                    .monospacedDigit()
                    .foregroundColor(AppShellDesignTokens.inkSecondary)
            }

            GeometryReader { proxy in
                let count = Self.sampleProfile.count
                let barSpacing: CGFloat = 2
                let availableWidth = max(proxy.size.width - CGFloat(count - 1) * barSpacing, CGFloat(count))
                let barWidth = availableWidth / CGFloat(count)

                ZStack {
                    AppShellDesignTokens.surfaceElevated

                    HStack(alignment: .center, spacing: barSpacing) {
                        ForEach(0..<count, id: \.self) { index in
                            let amp = Self.sampleProfile[index]
                            let bandColor: Color = {
                                switch index % 3 {
                                case 0: return AppShellDesignTokens.waveformLowP3
                                case 1: return AppShellDesignTokens.waveformMidP3
                                default: return AppShellDesignTokens.waveformHighP3
                                }
                            }()
                            RoundedRectangle(cornerRadius: 1, style: .continuous)
                                .fill(bandColor)
                                .frame(width: barWidth, height: max(3, proxy.size.height * amp * 0.84))
                        }
                    }

                    Rectangle()
                        .fill(AppShellDesignTokens.inkPrimary)
                        .frame(width: 1, height: proxy.size.height)
                }
            }
            .frame(height: stripHeight)
            .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
            )
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(AppShellDesignTokens.canvasPrimary)
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }
}

// MARK: - UIKit Root Hosting Controller

/// Opaque Pure White `UIHostingController` mounted by `SceneDelegate`.
public final class PureWhiteShellHostingController: UIHostingController<StudioShellRootView> {
    public init() {
        super.init(rootView: StudioShellRootView())
        overrideUserInterfaceStyle = .light
    }

    @available(*, unavailable)
    required init?(coder aDecoder: NSCoder) {
        fatalError("init(coder:) is not supported for PureWhiteShellHostingController")
    }

    public override var preferredStatusBarStyle: UIStatusBarStyle {
        .darkContent
    }

    public override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge {
        [.bottom, .left, .right]
    }

    public override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .light
        view.isOpaque = true
        view.backgroundColor = .white
    }

    public override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        if overrideUserInterfaceStyle != .light {
            overrideUserInterfaceStyle = .light
        }
        if !view.isOpaque {
            view.isOpaque = true
        }
        if view.backgroundColor != .white {
            view.backgroundColor = .white
        }
    }
}
