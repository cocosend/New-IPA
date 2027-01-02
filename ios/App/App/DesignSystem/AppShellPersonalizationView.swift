import SwiftUI

/// Independent personalization destinations:
/// - `.shell` -> outer Pure White `AppShellTheme`
/// - `.jog` -> isolated `JogSkin` selector (zero access to `AppShellTheme`)
public enum PersonalizationSection: String, CaseIterable, Identifiable, Sendable {
    case shell = "Оболочка"
    case jog = "Джоги"

    public var id: String { rawValue }
}

/// Pure White (`#FFFFFF`) Settings & Personalization sheet.
/// Separates `AppShellTheme` and `JogSkin` into strictly isolated subviews and
/// displays `BUILD_ID: <AppBuildFingerprint>` at the bottom footer.
public struct AppShellPersonalizationView: View {
    @ObservedObject private var shellThemeStore: AppShellThemeStore
    @ObservedObject private var jogSkinStore: JogSkinSelectionStore
    @ObservedObject private var coverTextureStore: DeckCoverTextureStore
    @ObservedObject private var audioEngine: LockFreeScratchAudioEngine
    @ObservedObject private var hapticsController: JogHapticsController
    @ObservedObject private var metalPreferences: MetalBackendPreferences
    @State private var activeSection: PersonalizationSection
    @State private var isPassportExpanded: Bool = false
    @State private var copiedPassport: Bool = false
    private let buildFingerprint: BuildFingerprint
    private let onDismiss: () -> Void

    public init(
        shellThemeStore: AppShellThemeStore,
        jogSkinStore: JogSkinSelectionStore,
        coverTextureStore: DeckCoverTextureStore = .shared,
        audioEngine: LockFreeScratchAudioEngine = .shared,
        hapticsController: JogHapticsController = .shared,
        metalPreferences: MetalBackendPreferences = .shared,
        initialSection: PersonalizationSection = .shell,
        buildFingerprint: BuildFingerprint = .current,
        onDismiss: @escaping () -> Void
    ) {
        self.shellThemeStore = shellThemeStore
        self.jogSkinStore = jogSkinStore
        self.coverTextureStore = coverTextureStore
        self.audioEngine = audioEngine
        self.hapticsController = hapticsController
        self.metalPreferences = metalPreferences
        self._activeSection = State(initialValue: initialSection)
        self.buildFingerprint = buildFingerprint
        self.onDismiss = onDismiss
    }

    public var body: some View {
        VStack(spacing: 0) {
            headerBar
            hairlineDivider
            sectionSwitcher
                .padding(.horizontal, AppShellDesignTokens.horizontalPadding)
                .padding(.vertical, 12)
                .background(AppShellDesignTokens.canvasPrimary)
            hairlineDivider

            Group {
                switch activeSection {
                case .shell:
                    AppShellThemeSelectorList(shellThemeStore: shellThemeStore)
                case .jog:
                    JogSkinSelectorView(
                        jogSkinStore: jogSkinStore,
                        coverTextureStore: coverTextureStore
                    )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            hairlineDivider
            audioAndHapticsPanel
            hairlineDivider
            gpuBackendDiagnosticRow
            hairlineDivider
            buildFingerprintFooter
        }
        .pureWhiteShellSurface()
    }

    private var headerBar: some View {
        HStack(spacing: 10) {
            Image("ArtssBrandLogo")
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 36, height: 36)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

            VStack(alignment: .leading, spacing: 2) {
                Text("ARTSS DJ · iDJARTSS")
                    .font(AppShellTypography.screenTitle)
                    .foregroundColor(AppShellDesignTokens.inkPrimary)
                    .minimumScaleFactor(0.75)

                Text(buildFingerprint.formattedCompactPill)
                    .font(AppShellTypography.technicalCaption)
                    .monospacedDigit()
                    .foregroundColor(AppShellDesignTokens.inkSecondary)
            }

            Spacer()

            Button(action: onDismiss) {
                Text("ГОТОВО")
                    .font(AppShellTypography.sectionLabel)
                    .foregroundColor(AppShellDesignTokens.surfacePillActiveInk)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(
                        Capsule()
                            .fill(AppShellDesignTokens.surfacePillActive)
                    )
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, AppShellDesignTokens.horizontalPadding)
        .padding(.vertical, 14)
        .background(AppShellDesignTokens.canvasPrimary)
    }

    private var sectionSwitcher: some View {
        HStack(spacing: 4) {
            ForEach(PersonalizationSection.allCases) { section in
                let isSelected = activeSection == section
                Button {
                    activeSection = section
                } label: {
                    Text(section.rawValue)
                        .font(AppShellTypography.segmentLabel)
                        .foregroundColor(
                            isSelected
                                ? AppShellDesignTokens.surfacePillActiveInk
                                : AppShellDesignTokens.inkPrimary
                        )
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 9)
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

    private var audioAndHapticsPanel: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Text("АУДИО И ТАКТИЛЬНОСТЬ")
                    .font(AppShellTypography.sectionLabel)
                    .foregroundColor(AppShellDesignTokens.inkSecondary)

                Spacer()

                Button {
                    hapticsController.isEnabled.toggle()
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: hapticsController.isEnabled ? "waveform.circle.fill" : "waveform.circle")
                            .font(.system(size: 11, weight: .semibold))
                        Text(hapticsController.isEnabled ? "TAPTIC ON" : "TAPTIC OFF")
                            .font(AppShellTypography.technicalCaption)
                    }
                    .foregroundColor(
                        hapticsController.isEnabled
                            ? AppShellDesignTokens.surfacePillActiveInk
                            : AppShellDesignTokens.inkPrimary
                    )
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(
                        Capsule()
                            .fill(
                                hapticsController.isEnabled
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
            }

            VStack(spacing: 6) {
                HStack(spacing: 8) {
                    Text("BLUETOOTH A2DP ОФФСЕТ")
                        .font(AppShellTypography.technicalCaption)
                        .foregroundColor(AppShellDesignTokens.inkSecondary)

                    Spacer()

                    Text("\(Int(audioEngine.bluetoothA2DPOffsetMs.rounded())) мс")
                        .font(AppShellTypography.pitchReadout)
                        .monospacedDigit()
                        .foregroundColor(AppShellDesignTokens.inkPrimary)

                    Button {
                        audioEngine.bluetoothA2DPOffsetMs = 0.0
                    } label: {
                        Text("0 мс")
                            .font(AppShellTypography.technicalCaption)
                            .monospacedDigit()
                            .foregroundColor(AppShellDesignTokens.inkPrimary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(
                                Capsule().fill(AppShellDesignTokens.surfaceElevated)
                            )
                            .overlay(
                                Capsule().stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                            )
                    }
                    .buttonStyle(.plain)

                    Button {
                        audioEngine.bluetoothA2DPOffsetMs = LockFreeScratchAudioEngine.bluetoothA2DPPresetMs
                    } label: {
                        Text("220 мс")
                            .font(AppShellTypography.technicalCaption)
                            .monospacedDigit()
                            .foregroundColor(AppShellDesignTokens.inkPrimary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(
                                Capsule().fill(AppShellDesignTokens.surfaceElevated)
                            )
                            .overlay(
                                Capsule().stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                            )
                    }
                    .buttonStyle(.plain)
                }

                Slider(
                    value: $audioEngine.bluetoothA2DPOffsetMs,
                    in: 0.0...LockFreeScratchAudioEngine.maxBluetoothA2DPOffsetMs,
                    step: 5.0
                )
                .tint(AppShellDesignTokens.inkPrimary)
            }
        }
        .padding(.horizontal, AppShellDesignTokens.horizontalPadding)
        .padding(.vertical, 10)
        .background(AppShellDesignTokens.canvasPrimary)
    }

    private var gpuBackendDiagnosticRow: some View {
        HStack(spacing: 10) {
            HStack(spacing: 6) {
                Circle()
                    .fill(
                        metalPreferences.activeBackendKind == .metal4
                            ? AppShellDesignTokens.accentDeckA
                            : AppShellDesignTokens.inkSecondary
                    )
                    .frame(width: 6, height: 6)

                Text(metalPreferences.statusDisplayText)
                    .font(AppShellTypography.technicalCaption)
                    .monospacedDigit()
                    .foregroundColor(AppShellDesignTokens.inkPrimary)
            }

            Spacer(minLength: 6)

            HStack(spacing: 6) {
                Text("Metal 4 (iOS 26+)")
                    .font(AppShellTypography.technicalCaption)
                    .foregroundColor(AppShellDesignTokens.inkSecondary)

                Toggle("Metal 4 (iOS 26+)", isOn: $metalPreferences.preferMetal4)
                    .labelsHidden()
                    .tint(AppShellDesignTokens.inkPrimary)
                    .scaleEffect(0.82)
            }
        }
        .padding(.horizontal, AppShellDesignTokens.horizontalPadding)
        .padding(.vertical, 8)
        .background(AppShellDesignTokens.canvasPrimary)
    }

    private var buildFingerprintFooter: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Button {
                    withAnimation(.easeInOut(duration: 0.18)) {
                        isPassportExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text(buildFingerprint.formattedExactBadge)
                            .font(AppShellTypography.buildFingerprint)
                            .monospacedDigit()
                            .foregroundColor(AppShellDesignTokens.inkPrimary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)

                        Image(systemName: isPassportExpanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(AppShellDesignTokens.inkSecondary)
                    }
                }
                .buttonStyle(.plain)

                Spacer(minLength: 8)

                Button {
                    UIPasteboard.general.string = buildFingerprint.fullPassportSummary
                    copiedPassport = true
                    JogHapticsController.shared.triggerPadImpact(style: .cue)
                } label: {
                    Text(copiedPassport ? "COPIED" : "Copy Build Info")
                        .font(AppShellTypography.technicalCaption)
                        .foregroundColor(AppShellDesignTokens.surfacePillActiveInk)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Capsule().fill(AppShellDesignTokens.surfacePillActive))
                }
                .buttonStyle(.plain)
            }

            if isPassportExpanded {
                VStack(alignment: .leading, spacing: 4) {
                    passportRow("AppBuildFingerprint", buildFingerprint.fingerprint)
                    passportRow("Metal Backend", "\(buildFingerprint.metalBackendLabel) · \(buildFingerprint.displayFpsLabel)")
                    passportRow("Audio Engine", "C++20 · 48kHz · 0.005s IO")
                    passportRow("Bundle ID", buildFingerprint.bundleId)
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(AppShellDesignTokens.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
                )
            }
        }
        .padding(.horizontal, AppShellDesignTokens.horizontalPadding)
        .padding(.vertical, 12)
        .background(AppShellDesignTokens.canvasPrimary)
    }

    private func passportRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label)
                .font(AppShellTypography.technicalCaption)
                .foregroundColor(AppShellDesignTokens.inkSecondary)
            Spacer()
            Text(value)
                .font(AppShellTypography.technicalCaption)
                .monospacedDigit()
                .foregroundColor(AppShellDesignTokens.inkPrimary)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
    }

    private var hairlineDivider: some View {
        Rectangle()
            .fill(AppShellDesignTokens.hairlineStroke)
            .frame(height: AppShellDesignTokens.hairlineWidth)
    }
}

/// Pure White `AppShellTheme` list — decoupled from `JogSkin`.
private struct AppShellThemeSelectorList: View {
    @ObservedObject var shellThemeStore: AppShellThemeStore

    var body: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("ОБОЛОЧКА ПРИЛОЖЕНИЯ (#FFFFFF)")
                        .font(AppShellTypography.sectionLabel)
                        .foregroundColor(AppShellDesignTokens.inkSecondary)
                    Text("Только чисто-белые студийные варианты сетки и акцентов. Без тёмного режима и системных материалов.")
                        .font(AppShellTypography.technicalCaption)
                        .foregroundColor(AppShellDesignTokens.inkSecondary)
                }

                ForEach(AppShellThemeVariant.allCases) { variant in
                    Button {
                        shellThemeStore.select(variant)
                    } label: {
                        AppShellThemePreview(
                            variant: variant,
                            isSelected: shellThemeStore.activeVariant == variant
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(AppShellDesignTokens.horizontalPadding)
        }
        .scrollContentBackground(.hidden)
        .background(AppShellDesignTokens.canvasPrimary)
    }
}
