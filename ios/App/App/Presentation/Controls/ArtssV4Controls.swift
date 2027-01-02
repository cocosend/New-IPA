import SwiftUI

/// Block 07 — Redesigned tactile rockers, pitch faders, and crossfader controls (Presentation/Controls).
public struct PrecisionPitchRockerModel: Equatable, Sendable {
    public var normalizedPitch: Double // [-1.0, +1.0]
    public var rangePercent: PitchRangePreset
    public var masterTempoEnabled: Bool

    public init(
        normalizedPitch: Double = 0.0,
        rangePercent: PitchRangePreset = .standard8,
        masterTempoEnabled: Bool = true
    ) {
        self.normalizedPitch = normalizedPitch
        self.rangePercent = rangePercent
        self.masterTempoEnabled = masterTempoEnabled
    }

    public var effectivePercent: Double {
        normalizedPitch * Double(rangePercent.rawValue)
    }
}

public struct ProCrossfaderModel: Equatable, Sendable {
    public var position: Float
    public var curve: CrossfaderCurvePreset
    public var hamsterReverse: Bool

    public init(
        position: Float = 0.5,
        curve: CrossfaderCurvePreset = .smoothBlend,
        hamsterReverse: Bool = false
    ) {
        self.position = position
        self.curve = curve
        self.hamsterReverse = hamsterReverse
    }

    public var effectivePosition: Float {
        hamsterReverse ? (1.0 - position) : position
    }
}

/// Block 06 — In-Deck 4-Column Physical Vertical Touch Scales (`LOW/MID/HIGH/FILTER` or `FX 1..3/WET`).
public struct PhysicalVerticalScaleOverlay: View {
    public let labels: [String]
    @Binding public var values: [Float] // [-1.0 .. +1.0], 0.0 = center tick
    public let accentColor: Color
    public let onChange: (Int, Float) -> Void

    public init(
        labels: [String] = ["LOW", "MID", "HIGH", "FILTER"],
        values: Binding<[Float]>,
        accentColor: Color = Color(red: 0.0, green: 0.85, blue: 1.0),
        onChange: @escaping (Int, Float) -> Void = { _, _ in }
    ) {
        self.labels = labels
        self._values = values
        self.accentColor = accentColor
        self.onChange = onChange
    }

    public var body: some View {
        HStack(spacing: 8) {
            ForEach(0..<min(labels.count, values.count), id: \.self) { idx in
                scaleColumn(index: idx, title: labels[idx])
            }
        }
        .padding(8)
        .background(AppShellDesignTokens.canvasPrimary)
    }

    private func scaleColumn(index: Int, title: String) -> some View {
        let val = values[index]
        return GeometryReader { geo in
            let h = max(geo.size.height, 40)
            let norm = CGFloat((val + 1.0) * 0.5)
            ZStack(alignment: .bottom) {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(AppShellDesignTokens.surfaceElevated)

                // Center zero-tick
                Rectangle()
                    .fill(AppShellDesignTokens.hairlineStroke)
                    .frame(height: 1.5)
                    .position(x: geo.size.width * 0.5, y: h * 0.5)

                // Illuminated glowing vertical bar
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(accentColor.opacity(0.88))
                    .frame(height: max(6, h * norm))
                    .padding(3)

                VStack {
                    Text(title)
                        .font(AppShellTypography.technicalCaption)
                        .foregroundColor(AppShellDesignTokens.inkPrimary)
                        .minimumScaleFactor(0.75)
                    Spacer()
                    Text(String(format: "%+.0f%%", val * 100.0))
                        .font(AppShellTypography.technicalCaption)
                        .monospacedDigit()
                        .foregroundColor(AppShellDesignTokens.inkPrimary)
                }
                .padding(.vertical, 6)
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { drag in
                        let clampedY = min(max(drag.location.y, 0), h)
                        let nextNorm = Float(1.0 - (clampedY / h))
                        let bipolar = (nextNorm * 2.0) - 1.0
                        let snapped = abs(bipolar) < 0.05 ? 0.0 : bipolar
                        if abs(values[index] - snapped) > 0.02 {
                            JogHapticsController.shared.triggerPadImpact(style: snapped == 0.0 ? .cue : .jump)
                        }
                        values[index] = snapped
                        onChange(index, snapped)
                    }
            )
        }
        .clipped()
    }
}

/// Block 06 — Pro Beat Roll / Slip Roll (1/32 .. 4) + Hands-Free Hold/Latch + Release All FX Bar.
public struct BeatRollMatrixView: View {
    public static let divisions: [(label: String, beats: Float)] = [
        ("1/32", 0.03125), ("1/16", 0.0625), ("1/8", 0.125), ("1/4", 0.25),
        ("1/2", 0.5), ("1", 1.0), ("2", 2.0), ("4", 4.0)
    ]

    @State private var activeIndex: Int?
    @State private var holdLocked: Bool = false
    @State private var slipMode: Bool = true
    public let accentColor: Color

    public init(accentColor: Color = Color(red: 0.0, green: 0.85, blue: 1.0)) {
        self.accentColor = accentColor
    }

    public var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                Button {
                    holdLocked.toggle()
                    JogHapticsController.shared.triggerPadImpact(style: .macro)
                    if let idx = activeIndex {
                        let div = Self.divisions[idx].beats
                        artss_v4_set_roll(div, slipMode, holdLocked, holdLocked)
                    }
                } label: {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(holdLocked ? accentColor : AppShellDesignTokens.inkSecondary.opacity(0.4))
                            .frame(width: 6, height: 6)
                        Text(holdLocked ? "LOCKED" : "HOLD / LOCK")
                            .font(AppShellTypography.technicalCaption)
                    }
                    .foregroundColor(holdLocked ? AppShellDesignTokens.surfacePillActiveInk : AppShellDesignTokens.inkPrimary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Capsule().fill(holdLocked ? AppShellDesignTokens.surfacePillActive : AppShellDesignTokens.surfaceElevated))
                }
                .buttonStyle(.plain)

                Spacer()

                Button {
                    activeIndex = nil
                    holdLocked = false
                    artss_v4_release_all_fx()
                    JogHapticsController.shared.triggerPadImpact(style: .clear)
                } label: {
                    Text("RELEASE ALL FX")
                        .font(AppShellTypography.technicalCaption)
                        .foregroundColor(AppShellDesignTokens.surfacePillActiveInk)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Capsule().fill(Color(red: 0.98, green: 0.23, blue: 0.42)))
                }
                .buttonStyle(.plain)
            }

            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 4), spacing: 6) {
                ForEach(0..<Self.divisions.count, id: \.self) { idx in
                    let item = Self.divisions[idx]
                    let isOn = activeIndex == idx
                    Text(item.label)
                        .font(AppShellTypography.technicalCaption)
                        .monospacedDigit()
                        .foregroundColor(isOn ? AppShellDesignTokens.surfacePillActiveInk : AppShellDesignTokens.inkPrimary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(isOn ? accentColor : AppShellDesignTokens.surfaceElevated)
                        )
                        .contentShape(Rectangle())
                        .gesture(
                            DragGesture(minimumDistance: 0)
                                .onChanged { _ in
                                    if activeIndex != idx {
                                        activeIndex = idx
                                        artss_v4_set_roll(item.beats, slipMode, holdLocked, true)
                                        JogHapticsController.shared.triggerPadImpact(style: .loop)
                                    }
                                }
                                .onEnded { _ in
                                    if !holdLocked {
                                        activeIndex = nil
                                        artss_v4_set_roll(item.beats, slipMode, false, false)
                                    }
                                }
                        )
                }
            }
        }
    }
}

/// Block 07 — Stemz / Stemz+ 3 Segmented Vertical Faders (`DRUMS` | `HARMONIC` | `VOCALS`).
public struct StemzFaderBankView: View {
    @State private var drums: Float = 1.0
    @State private var harmonic: Float = 1.0
    @State private var vocals: Float = 1.0
    @State private var drumsMuted: Bool = false
    @State private var harmonicMuted: Bool = false
    @State private var vocalsMuted: Bool = false
    @State private var stemzPlusEnabled: Bool = false

    public init() {}

    public var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 10) {
                stemColumn(title: "DRUMS", value: $drums, muted: $drumsMuted, soloAction: {
                    drums = 1.0; drumsMuted = false
                    harmonicMuted = true; vocalsMuted = true
                    pushStems()
                })
                stemColumn(title: "HARMONIC", value: $harmonic, muted: $harmonicMuted, soloAction: {
                    harmonic = 1.0; harmonicMuted = false
                    drumsMuted = true; vocalsMuted = true
                    pushStems()
                })
                stemColumn(title: "VOCALS", value: $vocals, muted: $vocalsMuted, soloAction: {
                    vocals = 1.0; vocalsMuted = false
                    drumsMuted = true; harmonicMuted = true
                    pushStems()
                })
            }
            .frame(maxHeight: 160)

            HStack(spacing: 6) {
                ForEach([false, true], id: \.self) { isPlus in
                    let active = stemzPlusEnabled == isPlus
                    Button {
                        stemzPlusEnabled = isPlus
                        pushStems()
                        JogHapticsController.shared.triggerPadImpact(style: .cue)
                    } label: {
                        Text(isPlus ? "Stemz+ (STFT HPSS)" : "Stemz (vDSP)")
                            .font(AppShellTypography.technicalCaption)
                            .foregroundColor(active ? AppShellDesignTokens.surfacePillActiveInk : AppShellDesignTokens.inkPrimary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                            .background(Capsule().fill(active ? AppShellDesignTokens.surfacePillActive : AppShellDesignTokens.surfaceElevated))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func stemColumn(title: String, value: Binding<Float>, muted: Binding<Bool>, soloAction: @escaping () -> Void) -> some View {
        VStack(spacing: 4) {
            Button(action: soloAction) {
                Text("SOLO")
                    .font(AppShellTypography.technicalCaption)
                    .foregroundColor(AppShellDesignTokens.inkPrimary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(AppShellDesignTokens.surfaceElevated))
            }
            .buttonStyle(.plain)
            .simultaneousGesture(
                TapGesture(count: 2).onEnded {
                    drums = 1.0; harmonic = 1.0; vocals = 1.0
                    drumsMuted = false; harmonicMuted = false; vocalsMuted = false
                    pushStems()
                }
            )

            GeometryReader { geo in
                let h = max(geo.size.height, 40)
                let activeFrac = CGFloat(muted.wrappedValue ? 0.0 : min(max(value.wrappedValue, 0.0), 1.0))
                ZStack(alignment: .bottom) {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(AppShellDesignTokens.surfaceElevated)
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(Color(red: 0.0, green: 0.85, blue: 1.0))
                        .frame(height: max(4, h * activeFrac))
                        .padding(2)
                    Text(title)
                        .font(.system(size: 8.5, weight: .bold, design: .monospaced))
                        .foregroundColor(AppShellDesignTokens.inkPrimary)
                        .padding(.bottom, 4)
                }
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { drag in
                            let clamped = min(max(drag.location.y, 0), h)
                            value.wrappedValue = Float(1.0 - clamped / h)
                            muted.wrappedValue = false
                            pushStems()
                        }
                )
            }
            .clipped()

            Button {
                muted.wrappedValue.toggle()
                pushStems()
                JogHapticsController.shared.triggerPadImpact(style: .clear)
            } label: {
                Text(muted.wrappedValue ? "MUTED" : "MUTE")
                    .font(AppShellTypography.technicalCaption)
                    .foregroundColor(muted.wrappedValue ? AppShellDesignTokens.surfacePillActiveInk : AppShellDesignTokens.inkPrimary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(muted.wrappedValue ? Color(red: 0.98, green: 0.23, blue: 0.42) : AppShellDesignTokens.surfaceElevated))
            }
            .buttonStyle(.plain)
        }
    }

    private func pushStems() {
        artss_v4_set_stems(
            drumsMuted ? 0.0 : drums,
            harmonicMuted ? 0.0 : harmonic,
            vocalsMuted ? 0.0 : vocals,
            stemzPlusEnabled
        )
    }
}

