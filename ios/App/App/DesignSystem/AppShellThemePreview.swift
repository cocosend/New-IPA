import SwiftUI

/// Architectural mini-schematic preview of an `AppShellThemeVariant`.
///
/// STRICT INVARIANT:
/// Renders ONLY the outer application shell geometry:
/// - opaque `#FFFFFF` canvas frame
/// - top segmented control `A | A•B | B`
/// - two narrow RGB waveform bars
/// - optional 0.5pt technical spacing grid & monospaced typography specimen
/// - thin dashed alignment placeholders over pure white studio space
public struct AppShellThemePreview: View {
    public let variant: AppShellThemeVariant
    public let isSelected: Bool

    public init(variant: AppShellThemeVariant, isSelected: Bool) {
        self.variant = variant
        self.isSelected = isSelected
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ZStack {
                AppShellDesignTokens.canvasPrimary

                if variant.showsTechnicalGrid {
                    TechnicalSpacingGridOverlay()
                }

                VStack(spacing: 8) {
                    miniTopBar
                    miniWaveformStrip(accent: variant.deckAAccent)
                    miniWaveformStrip(accent: variant.deckBAccent)
                    miniDeckSpaceGuides
                    miniTypographySpecimen
                }
                .padding(10)
            }
            .frame(height: 126)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(
                        isSelected ? AppShellDesignTokens.inkPrimary : AppShellDesignTokens.hairlineStroke,
                        lineWidth: isSelected ? 1.5 : AppShellDesignTokens.hairlineWidth
                    )
            )

            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(variant.displayName)
                        .font(AppShellTypography.bodyPrimary)
                        .foregroundColor(AppShellDesignTokens.inkPrimary)
                    Text(variant.subtitle)
                        .font(AppShellTypography.technicalCaption)
                        .foregroundColor(AppShellDesignTokens.inkSecondary)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                Text(isSelected ? "АКТИВНА" : "ВЫБРАТЬ")
                    .font(AppShellTypography.sectionLabel)
                    .foregroundColor(
                        isSelected
                            ? AppShellDesignTokens.surfacePillActiveInk
                            : AppShellDesignTokens.inkSecondary
                    )
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(
                        Capsule()
                            .fill(
                                isSelected
                                    ? AppShellDesignTokens.surfacePillActive
                                    : AppShellDesignTokens.surfaceElevated
                            )
                    )
                    .overlay(
                        Capsule()
                            .stroke(
                                isSelected
                                    ? AppShellDesignTokens.surfacePillActive
                                    : AppShellDesignTokens.hairlineStroke,
                                lineWidth: AppShellDesignTokens.hairlineWidth
                            )
                    )
            }
        }
        .padding(12)
        .background(AppShellDesignTokens.canvasPrimary)
        .overlay(
            RoundedRectangle(cornerRadius: AppShellDesignTokens.cardCornerRadius, style: .continuous)
                .stroke(
                    isSelected ? AppShellDesignTokens.inkPrimary : AppShellDesignTokens.hairlineStroke,
                    lineWidth: isSelected ? 1.5 : AppShellDesignTokens.hairlineWidth
                )
        )
    }

    private var miniTopBar: some View {
        HStack(spacing: 4) {
            Spacer(minLength: 0)
            HStack(spacing: 2) {
                miniSegmentLabel("A", active: false)
                miniSegmentLabel("A•B", active: true)
                miniSegmentLabel("B", active: false)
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
            Spacer(minLength: 0)
        }
    }

    private func miniSegmentLabel(_ title: String, active: Bool) -> some View {
        Text(title)
            .font(.system(size: 8, weight: .semibold, design: .default))
            .foregroundColor(
                active
                    ? AppShellDesignTokens.surfacePillActiveInk
                    : AppShellDesignTokens.inkSecondary
            )
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(
                Capsule()
                    .fill(active ? AppShellDesignTokens.surfacePillActive : AppShellDesignTokens.surfaceElevated)
            )
    }

    private func miniWaveformStrip(accent: Color) -> some View {
        HStack(spacing: 2) {
            Rectangle()
                .fill(accent)
                .frame(width: 2, height: 8)
            GeometryReader { proxy in
                let totalWidth = max(proxy.size.width, 1)
                HStack(spacing: 1.5) {
                    Rectangle()
                        .fill(AppShellDesignTokens.waveformLowP3)
                        .frame(width: totalWidth * 0.28, height: 3)
                    Rectangle()
                        .fill(AppShellDesignTokens.waveformMidP3)
                        .frame(width: totalWidth * 0.34, height: 5)
                    Rectangle()
                        .fill(AppShellDesignTokens.waveformHighP3)
                        .frame(width: totalWidth * 0.26, height: 3)
                    Spacer(minLength: 0)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            }
            .frame(height: 8)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(AppShellDesignTokens.surfaceElevated)
        .overlay(
            RoundedRectangle(cornerRadius: 4, style: .continuous)
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }

    /// Empty pure-white deck layout zone with thin dashed architectural outlines only.
    private var miniDeckSpaceGuides: some View {
        HStack(spacing: 10) {
            dashedZonePlaceholder(label: "DECK A")
            dashedZonePlaceholder(label: "DECK B")
        }
        .frame(maxWidth: .infinity)
        .frame(height: 36)
    }

    private func dashedZonePlaceholder(label: String) -> some View {
        ZStack {
            AppShellDesignTokens.canvasPrimary
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(
                    AppShellDesignTokens.hairlineStroke,
                    style: StrokeStyle(lineWidth: AppShellDesignTokens.hairlineWidth, dash: [3, 3])
                )
            Text(label)
                .font(.system(size: 7, weight: .medium, design: .monospaced))
                .foregroundColor(AppShellDesignTokens.inkSecondary)
        }
    }

    private var miniTypographySpecimen: some View {
        HStack {
            Text("128.0 BPM")
                .font(.system(size: 8, weight: .semibold, design: .monospaced))
                .monospacedDigit()
                .foregroundColor(AppShellDesignTokens.inkPrimary)
            Spacer()
            Text("+0.0% · 00:00.0")
                .font(.system(size: 8, weight: .regular, design: .monospaced))
                .monospacedDigit()
                .foregroundColor(AppShellDesignTokens.inkSecondary)
        }
    }
}

/// Subtle 0.5 pt Swiss alignment grid rendered exclusively over opaque `#FFFFFF`.
public struct TechnicalSpacingGridOverlay: View {
    public init() {}

    public var body: some View {
        GeometryReader { proxy in
            Path { path in
                let step: CGFloat = 16
                var x: CGFloat = step
                while x < proxy.size.width {
                    path.move(to: CGPoint(x: x, y: 0))
                    path.addLine(to: CGPoint(x: x, y: proxy.size.height))
                    x += step
                }
                var y: CGFloat = step
                while y < proxy.size.height {
                    path.move(to: CGPoint(x: 0, y: y))
                    path.addLine(to: CGPoint(x: proxy.size.width, y: y))
                    y += step
                }
            }
            .stroke(
                AppShellDesignTokens.hairlineStroke,
                lineWidth: AppShellDesignTokens.hairlineWidth
            )
        }
        .allowsHitTesting(false)
    }
}
