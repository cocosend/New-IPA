import SwiftUI
import UIKit

/// Deck focus mode for the flagship Pure White main screen.
public enum StudioDeckLayoutMode: String, CaseIterable, Identifiable, Sendable {
    case deckA = "A"
    case dual = "A•B"
    case deckB = "B"

    public var id: String { rawValue }
}

/// Holds independent 240 Hz `JogPhysicsEngine` instances for Deck A and Deck B so
/// both hands can scratch, backspin, and pitch-bend in parallel without blocking each other.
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

        audioEngine.start()
    }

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
}

/// Root SwiftUI view implementing the Pure White (`#FFFFFF`) Swiss Minimalist DJ shell:
/// 1. Compact top segmented control `A | A•B | B` + laconic Shell & Jog settings buttons.
/// 2. Two narrow high-contrast Display P3 RGB WAVEFORM strips.
/// 3. Dominant circular deck jog areas surrounded by pure white `#FFFFFF` studio air.
public struct StudioShellRootView: View {
    @StateObject private var shellThemeStore = AppShellThemeStore()
    @StateObject private var jogSkinStore = JogSkinSelectionStore()
    @StateObject private var physicsCoordinator = StudioDeckPhysicsCoordinator()
    @State private var layoutMode: StudioDeckLayoutMode = .dual
    @State private var presentedSettingsSection: PersonalizationSection?

    public init() {}

    public var body: some View {
        ZStack {
            AppShellDesignTokens.canvasPrimary
                .ignoresSafeArea()

            if shellThemeStore.activeVariant.showsTechnicalGrid {
                TechnicalSpacingGridOverlay()
                    .ignoresSafeArea()
            }

            VStack(spacing: 14) {
                topNavigationBar
                waveformSection
                dominantDeckBayArea
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .padding(.horizontal, AppShellDesignTokens.horizontalPadding)
            .padding(.top, 8)
            .padding(.bottom, 12)
        }
        .pureWhiteShellSurface()
        .sheet(item: $presentedSettingsSection) { section in
            AppShellPersonalizationView(
                shellThemeStore: shellThemeStore,
                jogSkinStore: jogSkinStore,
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

    // MARK: - 1. Top Segmented Control (A | A•B | B) & Laconic Settings Buttons

    private var topNavigationBar: some View {
        HStack(spacing: 10) {
            Button {
                presentedSettingsSection = .shell
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "square.grid.2x2")
                        .font(.system(size: 12, weight: .semibold))
                    Text("ОБОЛОЧКА")
                        .font(AppShellTypography.sectionLabel)
                }
                .foregroundColor(AppShellDesignTokens.inkPrimary)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(
                    Capsule()
                        .fill(AppShellDesignTokens.surfaceElevated)
                )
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
                presentedSettingsSection = .jog
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "circle.circle")
                        .font(.system(size: 12, weight: .semibold))
                    Text("ДЖОГИ")
                        .font(AppShellTypography.sectionLabel)
                }
                .foregroundColor(AppShellDesignTokens.inkPrimary)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(
                    Capsule()
                        .fill(AppShellDesignTokens.surfaceElevated)
                )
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
                } label: {
                    Text(mode.rawValue)
                        .font(AppShellTypography.segmentLabel)
                        .foregroundColor(
                            isSelected
                                ? AppShellDesignTokens.surfacePillActiveInk
                                : AppShellDesignTokens.inkPrimary
                        )
                        .padding(.horizontal, 14)
                        .padding(.vertical, 7)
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
        .padding(3)
        .background(
            Capsule()
                .fill(AppShellDesignTokens.surfaceElevated)
        )
        .overlay(
            Capsule()
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }

    // MARK: - 2. Dual Narrow Display P3 RGB Waveform Strips

    private var waveformSection: some View {
        VStack(spacing: 8) {
            if layoutMode == .deckA || layoutMode == .dual {
                PureWhiteRgbWaveformStrip(
                    deckTitle: "A",
                    accentColor: shellThemeStore.activeVariant.deckAAccent,
                    bpmText: physicsCoordinator.formattedBpm(pitchDelta: physicsCoordinator.deckAPitchDelta),
                    pitchText: physicsCoordinator.formattedPitch(physicsCoordinator.deckAPitchDelta),
                    timecodeText: "00:00.0",
                    isPlaying: physicsCoordinator.deckAPlaying,
                    onTogglePlay: { physicsCoordinator.togglePlay(.deckA) }
                )
            }
            if layoutMode == .deckB || layoutMode == .dual {
                PureWhiteRgbWaveformStrip(
                    deckTitle: "B",
                    accentColor: shellThemeStore.activeVariant.deckBAccent,
                    bpmText: physicsCoordinator.formattedBpm(pitchDelta: physicsCoordinator.deckBPitchDelta),
                    pitchText: physicsCoordinator.formattedPitch(physicsCoordinator.deckBPitchDelta),
                    timecodeText: "00:00.0",
                    isPlaying: physicsCoordinator.deckBPlaying,
                    onTogglePlay: { physicsCoordinator.togglePlay(.deckB) }
                )
            }
        }
    }

    // MARK: - 3. Dominant GPU Metal Jog Areas Surrounded by #FFFFFF Air

    private var dominantDeckBayArea: some View {
        GeometryReader { proxy in
            let isLandscape = proxy.size.width > proxy.size.height
            let spacing: CGFloat = 20

            Group {
                switch layoutMode {
                case .deckA:
                    let side = max(120, min(proxy.size.width, proxy.size.height) * 0.88)
                    deckJogComposite(
                        deckSide: .deckA,
                        selection: jogSkinStore.deckASkin,
                        side: side
                    )
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                case .deckB:
                    let side = max(120, min(proxy.size.width, proxy.size.height) * 0.88)
                    deckJogComposite(
                        deckSide: .deckB,
                        selection: jogSkinStore.deckBSkin,
                        side: side
                    )
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                case .dual:
                    if isLandscape {
                        let side = max(110, min((proxy.size.width - spacing) / 2.0, proxy.size.height) * 0.92)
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
                        let side = max(110, min(proxy.size.width * 0.82, (proxy.size.height - spacing) / 2.0) * 0.94)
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
            case .autoCluster:
                autoClusterOverlay(scale: scale)
            case .silkFlow:
                silkFlowOverlay(scale: scale)
            case .miniDiscNeon, .miniDiscObsidian:
                miniDiscOverlay(scale: scale)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func autoClusterOverlay(scale: CGFloat) -> some View {
        let isSport = selection.autoVariant == .autoSport
        let accentColor = isSport
            ? Color(.displayP3, red: 0.96, green: 0.14, blue: 0.18, opacity: 1.0)
            : Color(.displayP3, red: 0.08, green: 0.72, blue: 0.98, opacity: 1.0)
        let ecoGreen = Color(.displayP3, red: 0.16, green: 0.88, blue: 0.56, opacity: 1.0)

        ZStack {
            VStack(spacing: 3 * scale) {
                Text(activeZoneCaption ?? (isSport ? "1/min x 1000 • PITCH" : "km/h • BPM"))
                    .font(.system(size: max(7, 8.5 * scale), weight: .semibold, design: .rounded))
                    .tracking(0.8)
                    .foregroundColor(activeZoneCaption != nil ? accentColor : Color.white.opacity(0.66))

                Text(bpmText)
                    .font(.system(size: max(16, 26 * scale), weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundColor(.white)

                Text(pitchText)
                    .font(.system(size: max(9, 11 * scale), weight: .semibold, design: .monospaced))
                    .monospacedDigit()
                    .foregroundColor(accentColor)

                if !isTrackLoaded && activeZoneCaption == nil {
                    Text("+ LOAD")
                        .font(.system(size: max(8, 9.5 * scale), weight: .bold, design: .rounded))
                        .tracking(1.0)
                        .foregroundColor(Color.white.opacity(0.86))
                        .padding(.top, 2 * scale)
                }
            }
            .offset(y: -4 * scale)

            // Bottom mode badge aligned inside the instrument cluster lower window
            VStack {
                Spacer()
                Text(isSport ? "SPORT • P" : "ECO PRO • READY")
                    .font(.system(size: max(7, 8.5 * scale), weight: .bold, design: .monospaced))
                    .tracking(0.9)
                    .foregroundColor(isSport ? accentColor : ecoGreen)
                    .padding(.bottom, diameter * 0.185)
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
                .foregroundColor(Color.white.opacity(0.86))

            if activeZone == .pitchBendRim {
                Text(pitchText)
                    .font(.system(size: max(8, 9.5 * scale), weight: .bold, design: .monospaced))
                    .monospacedDigit()
                    .foregroundColor(.white)
            } else if !isTrackLoaded {
                Text("+ LOAD")
                    .font(.system(size: max(7.5, 9 * scale), weight: .bold, design: .rounded))
                    .tracking(0.9)
                    .foregroundColor(Color.white.opacity(0.68))
            }
        }
    }

    @ViewBuilder
    private func miniDiscOverlay(scale: CGFloat) -> some View {
        let isObsidian = selection.family == .miniDiscObsidian
        let primaryInk: Color = isObsidian ? Color.white.opacity(0.90) : Color(white: 0.12)
        let secondaryInk: Color = isObsidian ? Color.white.opacity(0.62) : Color(white: 0.34)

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
            } else if !isTrackLoaded {
                Text("+ LOAD")
                    .font(.system(size: max(7, 8 * scale), weight: .bold, design: .rounded))
                    .tracking(0.8)
                    .foregroundColor(secondaryInk)
            }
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
            .frame(height: 26)
            .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
            )
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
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

    public override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .light
        view.isOpaque = true
        view.backgroundColor = .white
    }
}
