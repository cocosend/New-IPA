import SwiftUI

// MARK: - Independent JogSkin Personalization Scope

/// Deck assignment scope inside the independent "Джоги" personalization screen.
public enum JogSkinTargetScope: String, CaseIterable, Identifiable, Sendable, Equatable {
    case deckA = "A"
    case both = "A•B"
    case deckB = "B"

    public var id: String { rawValue }
}

/// Strictly isolated state store for the 4-family `JogSkinCatalog`.
/// Architecturally holds ZERO references or access to `AppShellThemeStore` or `AppShellThemeVariant`.
@MainActor
public final class JogSkinSelectionStore: ObservableObject {
    private static let deckAStorageKey = "artss.jogSkin.deckA.v2"
    private static let deckBStorageKey = "artss.jogSkin.deckB.v2"

    @Published public var targetScope: JogSkinTargetScope = .both
    @Published public private(set) var deckASkin: JogSkinSelection
    @Published public private(set) var deckBSkin: JogSkinSelection

    private let userDefaults: UserDefaults

    public init(userDefaults: UserDefaults = .standard) {
        self.userDefaults = userDefaults
        self.deckASkin = Self.loadSelection(forKey: Self.deckAStorageKey, from: userDefaults)
            ?? JogSkinCatalog.defaultDeckA
        self.deckBSkin = Self.loadSelection(forKey: Self.deckBStorageKey, from: userDefaults)
            ?? JogSkinCatalog.defaultDeckB
    }

    /// Selects one of the 4 canonical families for the active scope (`A`, `A•B`, or `B`).
    /// When `A•B` is active, Deck A and Deck B automatically receive their canonical paired variants.
    public func selectFamily(_ family: JogSkinFamily) {
        switch targetScope {
        case .both:
            deckASkin = JogSkinCatalog.pairedSelection(for: family, deck: .deckA)
            deckBSkin = JogSkinCatalog.pairedSelection(for: family, deck: .deckB)
        case .deckA:
            deckASkin = JogSkinCatalog.pairedSelection(
                for: family,
                deck: .deckA,
                miniDiscColorOverride: (family == .miniDiscNeon) ? deckASkin.miniDiscColor : nil
            )
        case .deckB:
            deckBSkin = JogSkinCatalog.pairedSelection(
                for: family,
                deck: .deckB,
                miniDiscColorOverride: (family == .miniDiscNeon) ? deckBSkin.miniDiscColor : nil
            )
        }
        persist()
    }

    public func selectSilkVariant(_ variant: SilkFlowVariant) {
        switch targetScope {
        case .both:
            deckASkin = JogSkinSelection(family: .silkFlow, silkVariant: variant)
            deckBSkin = JogSkinSelection(family: .silkFlow, silkVariant: variant)
        case .deckA:
            deckASkin = JogSkinSelection(family: .silkFlow, silkVariant: variant)
        case .deckB:
            deckBSkin = JogSkinSelection(family: .silkFlow, silkVariant: variant)
        }
        persist()
    }

    public func selectAutoVariant(_ variant: AutoClusterVariant) {
        switch targetScope {
        case .both:
            deckASkin = JogSkinSelection(family: .autoCluster, autoVariant: variant)
            deckBSkin = JogSkinSelection(family: .autoCluster, autoVariant: variant)
        case .deckA:
            deckASkin = JogSkinSelection(family: .autoCluster, autoVariant: variant)
        case .deckB:
            deckBSkin = JogSkinSelection(family: .autoCluster, autoVariant: variant)
        }
        persist()
    }

    public func selectMiniDiscNeonColor(_ color: MiniDiscNeonColor) {
        switch targetScope {
        case .both:
            deckASkin = JogSkinSelection(family: .miniDiscNeon, miniDiscColor: color)
            deckBSkin = JogSkinSelection(family: .miniDiscNeon, miniDiscColor: color)
        case .deckA:
            deckASkin = JogSkinSelection(family: .miniDiscNeon, miniDiscColor: color)
        case .deckB:
            deckBSkin = JogSkinSelection(family: .miniDiscNeon, miniDiscColor: color)
        }
        persist()
    }

    public func isFamilySelectedInCurrentScope(_ family: JogSkinFamily) -> Bool {
        switch targetScope {
        case .deckA:
            return deckASkin.family == family
        case .deckB:
            return deckBSkin.family == family
        case .both:
            return deckASkin.family == family && deckBSkin.family == family
        }
    }

    public var activeScopeSelection: JogSkinSelection {
        switch targetScope {
        case .deckA, .both:
            return deckASkin
        case .deckB:
            return deckBSkin
        }
    }

    public var isMiniDiscNeonActiveInScope: Bool {
        switch targetScope {
        case .deckA:
            return deckASkin.family == .miniDiscNeon
        case .deckB:
            return deckBSkin.family == .miniDiscNeon
        case .both:
            return deckASkin.family == .miniDiscNeon || deckBSkin.family == .miniDiscNeon
        }
    }

    private func persist() {
        let encoder = JSONEncoder()
        if let dataA = try? encoder.encode(deckASkin) {
            userDefaults.set(dataA, forKey: Self.deckAStorageKey)
        }
        if let dataB = try? encoder.encode(deckBSkin) {
            userDefaults.set(dataB, forKey: Self.deckBStorageKey)
        }
    }

    private static func loadSelection(forKey key: String, from defaults: UserDefaults) -> JogSkinSelection? {
        guard let data = defaults.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(JogSkinSelection.self, from: data)
    }
}

// MARK: - Independent "Джоги" Personalization View

/// Pure White `#FFFFFF` selector for the strictly 4-family `JogSkinCatalog`.
/// Zero access to outer `AppShellTheme` state.
public struct JogSkinSelectorView: View {
    @ObservedObject private var jogSkinStore: JogSkinSelectionStore

    public init(jogSkinStore: JogSkinSelectionStore) {
        self.jogSkinStore = jogSkinStore
    }

    public var body: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("КАТАЛОГ ДЖОГОВ (4 СЕМЕЙСТВА)")
                        .font(AppShellTypography.sectionLabel)
                        .foregroundColor(AppShellDesignTokens.inkSecondary)
                    Text("Режим A•B применяет парные пресеты для обеих дек. Выбор A или B настраивает деку индивидуально.")
                        .font(AppShellTypography.technicalCaption)
                        .foregroundColor(AppShellDesignTokens.inkSecondary)
                }

                targetScopeSelector
                activeDeckSummaryRow

                VStack(spacing: 10) {
                    ForEach(JogSkinCatalog.allFamilies) { family in
                        familyCard(for: family)
                    }
                }
            }
            .padding(AppShellDesignTokens.horizontalPadding)
        }
        .scrollContentBackground(.hidden)
        .background(AppShellDesignTokens.canvasPrimary)
    }

    private var targetScopeSelector: some View {
        HStack(spacing: 4) {
            ForEach(JogSkinTargetScope.allCases) { scope in
                let active = jogSkinStore.targetScope == scope
                Button {
                    jogSkinStore.targetScope = scope
                } label: {
                    Text(scope.rawValue)
                        .font(AppShellTypography.segmentLabel)
                        .foregroundColor(
                            active
                                ? AppShellDesignTokens.surfacePillActiveInk
                                : AppShellDesignTokens.inkPrimary
                        )
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(
                            Capsule()
                                .fill(
                                    active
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

    private var activeDeckSummaryRow: some View {
        HStack(spacing: 8) {
            deckBadgePill(label: "A", selection: jogSkinStore.deckASkin)
            deckBadgePill(label: "B", selection: jogSkinStore.deckBSkin)
        }
    }

    private func deckBadgePill(label: String, selection: JogSkinSelection) -> some View {
        HStack(spacing: 6) {
            RoundedRectangle(cornerRadius: 3, style: .continuous)
                .fill(selection.previewSwatchColor)
                .frame(width: 8, height: 8)
            Text("\(label): \(selection.displayName)")
                .font(AppShellTypography.technicalCaption)
                .foregroundColor(AppShellDesignTokens.inkPrimary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(AppShellDesignTokens.surfaceElevated)
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }

    private func familyCard(for family: JogSkinFamily) -> some View {
        let isSelected = jogSkinStore.isFamilySelectedInCurrentScope(family)

        return VStack(alignment: .leading, spacing: 10) {
            Button {
                jogSkinStore.selectFamily(family)
            } label: {
                HStack(alignment: .center, spacing: 12) {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(family.title)
                                .font(AppShellTypography.bodyPrimary)
                                .foregroundColor(AppShellDesignTokens.inkPrimary)

                            Text(family.badgeText)
                                .font(.system(size: 9, weight: .semibold, design: .monospaced))
                                .foregroundColor(AppShellDesignTokens.inkSecondary)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(
                                    Capsule()
                                        .fill(AppShellDesignTokens.surfaceElevated)
                                )
                                .overlay(
                                    Capsule()
                                        .stroke(
                                            AppShellDesignTokens.hairlineStroke,
                                            lineWidth: AppShellDesignTokens.hairlineWidth
                                        )
                                )
                        }

                        Text(family.summary)
                            .font(AppShellTypography.technicalCaption)
                            .foregroundColor(AppShellDesignTokens.inkSecondary)
                            .multilineTextAlignment(.leading)
                    }

                    Spacer(minLength: 4)

                    Text(isSelected ? "АКТИВЕН" : "ВЫБРАТЬ")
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
            .buttonStyle(.plain)

            // Compact 7-color dot strip strictly for MiniDisc Neon Prism
            if family == .miniDiscNeon && jogSkinStore.isMiniDiscNeonActiveInScope {
                miniDiscColorDotStrip
            }

            // Individual deck variant toggle when scope is A or B
            if family == .silkFlow && isSelected && jogSkinStore.targetScope != .both {
                silkVariantStrip
            }

            if family == .autoCluster && isSelected && jogSkinStore.targetScope != .both {
                autoVariantStrip
            }
        }
        .padding(14)
        .background(AppShellDesignTokens.canvasPrimary)
        .overlay(
            RoundedRectangle(cornerRadius: AppShellDesignTokens.cardCornerRadius, style: .continuous)
                .stroke(
                    isSelected ? AppShellDesignTokens.inkPrimary : AppShellDesignTokens.hairlineStroke,
                    lineWidth: isSelected ? 1.5 : AppShellDesignTokens.hairlineWidth
                )
        )
    }

    private var miniDiscColorDotStrip: some View {
        let activeColor = jogSkinStore.activeScopeSelection.miniDiscColor

        return HStack(spacing: 10) {
            ForEach(JogSkinCatalog.allMiniDiscNeonColors) { neonColor in
                let selected = activeColor == neonColor
                Button {
                    jogSkinStore.selectMiniDiscNeonColor(neonColor)
                } label: {
                    ZStack {
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .fill(neonColor.swatchColor)
                            .frame(width: 22, height: 22)
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .stroke(
                                        selected ? AppShellDesignTokens.inkPrimary : AppShellDesignTokens.hairlineStroke,
                                        lineWidth: selected ? 2.0 : AppShellDesignTokens.hairlineWidth
                                    )
                            )
                    }
                    .padding(3)
                    .background(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(AppShellDesignTokens.canvasPrimary)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .stroke(
                                selected ? AppShellDesignTokens.inkPrimary : Color.clear,
                                lineWidth: 1.0
                            )
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(neonColor.title)
            }
            Spacer(minLength: 0)
        }
        .padding(.top, 2)
    }

    private var silkVariantStrip: some View {
        let current = jogSkinStore.activeScopeSelection.silkVariant
        return HStack(spacing: 6) {
            ForEach(SilkFlowVariant.allCases) { variant in
                let active = current == variant
                Button {
                    jogSkinStore.selectSilkVariant(variant)
                } label: {
                    Text(variant.title)
                        .font(AppShellTypography.technicalCaption)
                        .foregroundColor(
                            active
                                ? AppShellDesignTokens.surfacePillActiveInk
                                : AppShellDesignTokens.inkPrimary
                        )
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            Capsule()
                                .fill(
                                    active
                                        ? AppShellDesignTokens.surfacePillActive
                                        : AppShellDesignTokens.surfaceElevated
                                )
                        )
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 0)
        }
    }

    private var autoVariantStrip: some View {
        let current = jogSkinStore.activeScopeSelection.autoVariant
        return HStack(spacing: 6) {
            ForEach(AutoClusterVariant.allCases) { variant in
                let active = current == variant
                Button {
                    jogSkinStore.selectAutoVariant(variant)
                } label: {
                    Text(variant.title)
                        .font(AppShellTypography.technicalCaption)
                        .foregroundColor(
                            active
                                ? AppShellDesignTokens.surfacePillActiveInk
                                : AppShellDesignTokens.inkPrimary
                        )
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            Capsule()
                                .fill(
                                    active
                                        ? AppShellDesignTokens.surfacePillActive
                                        : AppShellDesignTokens.surfaceElevated
                                )
                        )
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 0)
        }
    }
}
