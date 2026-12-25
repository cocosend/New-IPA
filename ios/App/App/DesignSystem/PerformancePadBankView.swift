import SwiftUI

// MARK: - Performance Pad Bank Modes (Strictly 4 Canonical Club Banks)

/// Canonical 4-mode DJ Performance Pad bank.
public enum PerformancePadMode: String, CaseIterable, Identifiable, Sendable, Equatable {
    case hotCue = "HOT CUE"
    case autoLoop = "LOOP"
    case beatJump = "JUMP"
    case fxMacro = "FX"

    public var id: String { rawValue }

    /// Display P3 LED strip accent color for this bank.
    public var ledAccentColor: Color {
        switch self {
        case .hotCue:
            return AppShellDesignTokens.accentCue
        case .autoLoop:
            return AppShellDesignTokens.accentLoop
        case .beatJump:
            return AppShellDesignTokens.accentBeatJump
        case .fxMacro:
            return AppShellDesignTokens.accentFx
        }
    }
}

/// 8 club FX / macro tactile triggers mapped to real DSP & 240 Hz platter physics.
public enum PerformanceMacroAction: Int, CaseIterable, Identifiable, Sendable, Equatable {
    case echoOut = 0
    case hpfAir = 1
    case lpfWash = 2
    case vinylBrake = 3
    case backspin = 4
    case slip = 5
    case keyLock = 6
    case bassSwap = 7

    public var id: Int { rawValue }

    public var title: String {
        switch self {
        case .echoOut: return "ECHO OUT"
        case .hpfAir: return "HPF AIR"
        case .lpfWash: return "LPF WASH"
        case .vinylBrake: return "VINYL BRAKE"
        case .backspin: return "BACKSPIN"
        case .slip: return "SLIP"
        case .keyLock: return "KEY LOCK"
        case .bassSwap: return "BASS SWAP"
        }
    }
}

/// Quantized Auto Loop lengths (in beats) for the first 7 pads; pad 8 is `EXIT`.
public struct AutoLoopPadSpec: Sendable, Equatable {
    public let index: Int
    public let label: String
    public let beats: Double? // nil == EXIT

    public static let all: [AutoLoopPadSpec] = [
        AutoLoopPadSpec(index: 0, label: "1/8", beats: 0.125),
        AutoLoopPadSpec(index: 1, label: "1/4", beats: 0.25),
        AutoLoopPadSpec(index: 2, label: "1/2", beats: 0.5),
        AutoLoopPadSpec(index: 3, label: "1B", beats: 1.0),
        AutoLoopPadSpec(index: 4, label: "2B", beats: 2.0),
        AutoLoopPadSpec(index: 5, label: "4B", beats: 4.0),
        AutoLoopPadSpec(index: 6, label: "8B", beats: 8.0),
        AutoLoopPadSpec(index: 7, label: "EXIT", beats: nil),
    ]
}

/// Instant quantized Beat Jump deltas (in beats) across 8 pads.
public struct BeatJumpPadSpec: Sendable, Equatable {
    public let index: Int
    public let label: String
    public let beatsDelta: Double

    public static let all: [BeatJumpPadSpec] = [
        BeatJumpPadSpec(index: 0, label: "-8B", beatsDelta: -8.0),
        BeatJumpPadSpec(index: 1, label: "-4B", beatsDelta: -4.0),
        BeatJumpPadSpec(index: 2, label: "-1B", beatsDelta: -1.0),
        BeatJumpPadSpec(index: 3, label: "-1/2", beatsDelta: -0.5),
        BeatJumpPadSpec(index: 4, label: "+1/2", beatsDelta: 0.5),
        BeatJumpPadSpec(index: 5, label: "+1B", beatsDelta: 1.0),
        BeatJumpPadSpec(index: 6, label: "+4B", beatsDelta: 4.0),
        BeatJumpPadSpec(index: 7, label: "+8B", beatsDelta: 8.0),
    ]
}

// MARK: - Per-Deck Tactile Performance Pad State

/// Independent per-deck state for 8 Hot Cues, active Auto Loop, Beat Jump flash, and FX Macros.
public struct DeckPerformancePadState: Equatable, Sendable {
    public var mode: PerformancePadMode = .hotCue
    public var hotCues: [Double?] = Array(repeating: nil, count: 8)
    public var activeLoopIndex: Int?
    public var activeLoopStartSample: Double = 0.0
    public var activeMacros: Set<PerformanceMacroAction> = [.keyLock]
    public var lastJumpIndex: Int?
    public var lastCueIndex: Int?

    public init() {}
}

// MARK: - Pure White Swiss Minimalist 4×2 Performance Pad Bank

/// Tactile 8-pad (`4×2`) DJ Performance Pad bank rendered strictly in Pure White `#FFFFFF`
/// Swiss Minimalism: opaque surfaces (`#FFFFFF` / `#FAFAFA` / `#F2F2F7`), `0.5 pt` `#E5E5EA` hairlines,
/// `10 pt` corners, `2.5 pt` Display P3 top LED strips, 0 blur, 0 materials, 0 drop shadows.
public struct PerformancePadBankView: View {
    public let deckSide: JogDeckSide
    public let state: DeckPerformancePadState
    public let compactHeight: Bool
    public let onSelectMode: (PerformancePadMode) -> Void
    public let onHotCueTap: (Int) -> Void
    public let onHotCueClear: (Int) -> Void
    public let onAutoLoopTap: (AutoLoopPadSpec) -> Void
    public let onBeatJumpTap: (BeatJumpPadSpec) -> Void
    public let onMacroTap: (PerformanceMacroAction) -> Void

    private static let columns: [GridItem] = Array(
        repeating: GridItem(.flexible(), spacing: 6),
        count: 4
    )

    public init(
        deckSide: JogDeckSide,
        state: DeckPerformancePadState,
        compactHeight: Bool = false,
        onSelectMode: @escaping (PerformancePadMode) -> Void,
        onHotCueTap: @escaping (Int) -> Void,
        onHotCueClear: @escaping (Int) -> Void,
        onAutoLoopTap: @escaping (AutoLoopPadSpec) -> Void,
        onBeatJumpTap: @escaping (BeatJumpPadSpec) -> Void,
        onMacroTap: @escaping (PerformanceMacroAction) -> Void
    ) {
        self.deckSide = deckSide
        self.state = state
        self.compactHeight = compactHeight
        self.onSelectMode = onSelectMode
        self.onHotCueTap = onHotCueTap
        self.onHotCueClear = onHotCueClear
        self.onAutoLoopTap = onAutoLoopTap
        self.onBeatJumpTap = onBeatJumpTap
        self.onMacroTap = onMacroTap
    }

    public var body: some View {
        VStack(spacing: 6) {
            modeSwitcherRow
            padGrid
        }
        .padding(8)
        .background(AppShellDesignTokens.canvasPrimary)
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }

    private var modeSwitcherRow: some View {
        HStack(spacing: 3) {
            Text(deckSide.label)
                .font(.system(size: 10, weight: .bold, design: .monospaced))
                .foregroundColor(AppShellDesignTokens.inkSecondary)
                .frame(width: 16)

            ForEach(PerformancePadMode.allCases) { mode in
                let isSelected = state.mode == mode
                Button {
                    onSelectMode(mode)
                } label: {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(mode.ledAccentColor.opacity(isSelected ? 1.0 : 0.45))
                            .frame(width: 5, height: 5)
                        Text(mode.rawValue)
                            .font(.system(size: 10, weight: .semibold, design: .monospaced))
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                    .foregroundColor(
                        isSelected
                            ? AppShellDesignTokens.surfacePillActiveInk
                            : AppShellDesignTokens.inkPrimary
                    )
                    .frame(maxWidth: .infinity)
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

    private var padGrid: some View {
        let keyHeight: CGFloat = compactHeight ? 36 : 44

        return LazyVGrid(columns: Self.columns, spacing: 6) {
            switch state.mode {
            case .hotCue:
                ForEach(0..<8, id: \.self) { index in
                    let storedSample = state.hotCues[index]
                    let isSet = storedSample != nil
                    let isCurrent = state.lastCueIndex == index && isSet
                    HotCuePadKey(
                        title: "CUE \(index + 1)",
                        subtitle: isSet ? formattedCueSeconds(storedSample ?? 0.0) : "SET",
                        ledColor: PerformancePadMode.hotCue.ledAccentColor,
                        isLit: isSet,
                        isInverted: isCurrent,
                        height: keyHeight,
                        onTap: { onHotCueTap(index) },
                        onLongPressClear: { onHotCueClear(index) }
                    )
                }

            case .autoLoop:
                ForEach(AutoLoopPadSpec.all, id: \.index) { spec in
                    let isExit = spec.beats == nil
                    let isActive = (!isExit && state.activeLoopIndex == spec.index)
                        || (isExit && state.activeLoopIndex != nil)
                    TactilePadButton(
                        title: spec.label,
                        subtitle: isExit ? "RELEASE" : (isActive ? "ACTIVE" : "LOOP"),
                        ledColor: PerformancePadMode.autoLoop.ledAccentColor,
                        isLit: isActive,
                        isInverted: !isExit && state.activeLoopIndex == spec.index,
                        height: keyHeight
                    ) {
                        onAutoLoopTap(spec)
                    }
                }

            case .beatJump:
                ForEach(BeatJumpPadSpec.all, id: \.index) { spec in
                    let isRecent = state.lastJumpIndex == spec.index
                    TactilePadButton(
                        title: spec.label,
                        subtitle: spec.beatsDelta < 0 ? "REV" : "FWD",
                        ledColor: PerformancePadMode.beatJump.ledAccentColor,
                        isLit: isRecent,
                        isInverted: isRecent,
                        height: keyHeight
                    ) {
                        onBeatJumpTap(spec)
                    }
                }

            case .fxMacro:
                ForEach(PerformanceMacroAction.allCases) { macro in
                    let isActive = state.activeMacros.contains(macro)
                    TactilePadButton(
                        title: macro.title,
                        subtitle: isActive ? "ON" : "OFF",
                        ledColor: PerformancePadMode.fxMacro.ledAccentColor,
                        isLit: isActive,
                        isInverted: isActive,
                        height: keyHeight
                    ) {
                        onMacroTap(macro)
                    }
                }
            }
        }
    }

    private func formattedCueSeconds(_ samplePosition: Double) -> String {
        let seconds = max(0.0, samplePosition / 48000.0)
        return String(format: "%04.1fs", seconds)
    }
}

// MARK: - Swiss Minimalist Pad Key Primitives (Zero Blur, Zero Materials)

private struct SwissPadButtonStyle: ButtonStyle {
    let title: String
    let subtitle: String
    let ledColor: Color
    let isLit: Bool
    let isInverted: Bool
    let height: CGFloat

    func makeBody(configuration: Configuration) -> some View {
        PadKeySurface(
            title: title,
            subtitle: subtitle,
            ledColor: ledColor,
            isLit: isLit || configuration.isPressed,
            isInverted: isInverted,
            isPressed: configuration.isPressed,
            height: height
        )
    }
}

private struct TactilePadButton: View {
    let title: String
    let subtitle: String
    let ledColor: Color
    let isLit: Bool
    let isInverted: Bool
    let height: CGFloat
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            EmptyView()
        }
        .buttonStyle(
            SwissPadButtonStyle(
                title: title,
                subtitle: subtitle,
                ledColor: ledColor,
                isLit: isLit,
                isInverted: isInverted,
                height: height
            )
        )
    }
}

private struct HotCuePadKey: View {
    let title: String
    let subtitle: String
    let ledColor: Color
    let isLit: Bool
    let isInverted: Bool
    let height: CGFloat
    let onTap: () -> Void
    let onLongPressClear: () -> Void

    @State private var isPressing: Bool = false

    var body: some View {
        PadKeySurface(
            title: title,
            subtitle: subtitle,
            ledColor: ledColor,
            isLit: isLit || isPressing,
            isInverted: isInverted,
            isPressed: isPressing,
            height: height
        )
        .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .onTapGesture {
            onTap()
        }
        .onLongPressGesture(minimumDuration: 0.45, maximumDistance: 24) {
            onLongPressClear()
        } onPressingChanged: { pressing in
            isPressing = pressing
        }
    }
}

private struct PadKeySurface: View {
    let title: String
    let subtitle: String
    let ledColor: Color
    let isLit: Bool
    let isInverted: Bool
    let isPressed: Bool
    let height: CGFloat

    private var fillColor: Color {
        if isInverted {
            return AppShellDesignTokens.surfacePillActive
        }
        if isPressed {
            return AppShellDesignTokens.surfacePressed
        }
        return AppShellDesignTokens.surfaceElevated
    }

    private var primaryInk: Color {
        isInverted ? AppShellDesignTokens.surfacePillActiveInk : AppShellDesignTokens.inkPrimary
    }

    private var secondaryInk: Color {
        isInverted ? Color.white.opacity(0.72) : AppShellDesignTokens.inkSecondary
    }

    var body: some View {
        VStack(spacing: 0) {
            // Precision 2.5 pt Display P3 LED status strip along top edge
            Rectangle()
                .fill(ledColor.opacity(isLit ? 1.0 : 0.18))
                .frame(height: 2.5)

            Spacer(minLength: 2)

            Text(title)
                .font(.system(size: 10, weight: .bold, design: .monospaced))
                .monospacedDigit()
                .foregroundColor(primaryInk)
                .lineLimit(1)
                .minimumScaleFactor(0.72)
                .padding(.horizontal, 4)

            Text(subtitle)
                .font(.system(size: 8, weight: .semibold, design: .monospaced))
                .monospacedDigit()
                .foregroundColor(secondaryInk)
                .lineLimit(1)
                .padding(.horizontal, 4)

            Spacer(minLength: 2)
        }
        .frame(maxWidth: .infinity)
        .frame(height: height)
        .background(fillColor)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(
                    isInverted ? AppShellDesignTokens.inkPrimary : AppShellDesignTokens.hairlineStroke,
                    lineWidth: AppShellDesignTokens.hairlineWidth
                )
        )
    }
}
