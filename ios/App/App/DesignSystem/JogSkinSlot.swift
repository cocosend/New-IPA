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
    private static let deckAStorageKey = "artss.jogSkin.deckA.v3"
    private static let deckBStorageKey = "artss.jogSkin.deckB.v3"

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
                miniDiscEditionOverride: (family == .miniDiscCollector) ? deckASkin.miniDiscEdition : nil
            )
        case .deckB:
            deckBSkin = JogSkinCatalog.pairedSelection(
                for: family,
                deck: .deckB,
                miniDiscEditionOverride: (family == .miniDiscCollector) ? deckBSkin.miniDiscEdition : nil
            )
        }
        persist()
    }

    public func selectSilverCarbonVariant(_ variant: SilverCarbonVariant) {
        switch targetScope {
        case .both:
            deckASkin = JogSkinSelection(family: .silverCarbon, silverCarbonVariant: variant)
            deckBSkin = JogSkinSelection(family: .silverCarbon, silverCarbonVariant: variant)
        case .deckA:
            deckASkin = JogSkinSelection(family: .silverCarbon, silverCarbonVariant: variant)
        case .deckB:
            deckBSkin = JogSkinSelection(family: .silverCarbon, silverCarbonVariant: variant)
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

    public func selectMiniDiscCollectorEdition(_ edition: MiniDiscCollectorEdition) {
        switch targetScope {
        case .both:
            deckASkin = JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: edition)
            deckBSkin = JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: edition)
        case .deckA:
            deckASkin = JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: edition)
        case .deckB:
            deckBSkin = JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: edition)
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

    public var isMiniDiscCollectorActiveInScope: Bool {
        switch targetScope {
        case .deckA:
            return deckASkin.family == .miniDiscCollector
        case .deckB:
            return deckBSkin.family == .miniDiscCollector
        case .both:
            return deckASkin.family == .miniDiscCollector || deckBSkin.family == .miniDiscCollector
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
    @ObservedObject private var coverTextureStore: DeckCoverTextureStore
    @State private var activeCoverPickerDeck: JogDeckSide?

    public init(
        jogSkinStore: JogSkinSelectionStore,
        coverTextureStore: DeckCoverTextureStore = .shared
    ) {
        self.jogSkinStore = jogSkinStore
        self.coverTextureStore = coverTextureStore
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
                VinylPerspectiveCarouselView { v4Skin, scope in
                    jogSkinStore.targetScope = scope
                    switch v4Skin {
                    case .classicObsidianVinyl, .pureWhiteStudio, .forgedObsidianCarbon:
                        jogSkinStore.selectFamily(.miniDiscObsidian)
                    case .brushedTitanium, .liquidCrimsonChrome, .brushedEmerald:
                        jogSkinStore.selectFamily(.silverCarbon)
                    case .matteGold24k, .vaporwaveSunset:
                        jogSkinStore.selectFamily(.silkFlow)
                    default:
                        jogSkinStore.selectFamily(.miniDiscCollector)
                    }
                }
                deckCoversSection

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
        .sheet(item: $activeCoverPickerDeck) { deck in
            let pickerSheet = DeckCoverPickerView(
                deckSide: deck,
                onImagePicked: { image in
                    coverTextureStore.setCover(image, for: deck)
                },
                onDismiss: {
                    activeCoverPickerDeck = nil
                }
            )
            .preferredColorScheme(.light)
            .background(Color.white.opacity(1.0).ignoresSafeArea())
            .ignoresSafeArea()

            if #available(iOS 16.4, *) {
                pickerSheet.presentationBackground(Color.white.opacity(1.0))
            } else {
                pickerSheet
            }
        }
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
                .overlay(
                    RoundedRectangle(cornerRadius: 3, style: .continuous)
                        .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: 0.5)
                )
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

    private var deckCoversSection: some View {
        let hasAnyCover = coverTextureStore.hasCoverA || coverTextureStore.hasCoverB
        let deckAActiveDot = Color(.displayP3, red: 0.04, green: 0.80, blue: 1.00, opacity: 1.0)
        let deckBActiveDot = Color(.displayP3, red: 0.98, green: 0.10, blue: 0.20, opacity: 1.0)

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                Text("ОБЛОЖКИ ДЕК")
                    .font(AppShellTypography.sectionLabel)
                    .foregroundColor(AppShellDesignTokens.inkSecondary)

                Spacer(minLength: 4)

                Button {
                    coverTextureStore.clearAllCovers()
                } label: {
                    Text("СБРОС")
                        .font(AppShellTypography.sectionLabel)
                        .foregroundColor(
                            hasAnyCover
                                ? AppShellDesignTokens.inkPrimary
                                : AppShellDesignTokens.inkSecondary.opacity(0.45)
                        )
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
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
                .disabled(!hasAnyCover)
            }

            HStack(spacing: 8) {
                coverPickerButton(
                    title: "+ ФОТО A",
                    isLoaded: coverTextureStore.hasCoverA,
                    dotColor: deckAActiveDot
                ) {
                    activeCoverPickerDeck = .deckA
                }

                coverPickerButton(
                    title: "+ ФОТО B",
                    isLoaded: coverTextureStore.hasCoverB,
                    dotColor: deckBActiveDot
                ) {
                    activeCoverPickerDeck = .deckB
                }
            }

            HStack(spacing: 4) {
                ForEach(DeckCoverTintMode.allCases) { mode in
                    let active = coverTextureStore.tintMode == mode
                    Button {
                        coverTextureStore.tintMode = mode
                    } label: {
                        Text(mode.title)
                            .font(AppShellTypography.segmentLabel)
                            .foregroundColor(
                                active
                                    ? AppShellDesignTokens.surfacePillActiveInk
                                    : AppShellDesignTokens.inkPrimary
                            )
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 7)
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
        .padding(14)
        .background(AppShellDesignTokens.canvasPrimary)
        .overlay(
            RoundedRectangle(cornerRadius: AppShellDesignTokens.cardCornerRadius, style: .continuous)
                .stroke(AppShellDesignTokens.hairlineStroke, lineWidth: AppShellDesignTokens.hairlineWidth)
        )
    }

    private func coverPickerButton(
        title: String,
        isLoaded: Bool,
        dotColor: Color,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if isLoaded {
                    Circle()
                        .fill(dotColor)
                        .frame(width: 7, height: 7)
                } else {
                    Image(systemName: "photo.badge.plus")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(AppShellDesignTokens.inkPrimary)
                }

                Text(title)
                    .font(AppShellTypography.segmentLabel)
                    .foregroundColor(AppShellDesignTokens.inkPrimary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 9)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(AppShellDesignTokens.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(
                        isLoaded ? AppShellDesignTokens.inkPrimary : AppShellDesignTokens.hairlineStroke,
                        lineWidth: isLoaded ? 1.0 : AppShellDesignTokens.hairlineWidth
                    )
            )
        }
        .buttonStyle(.plain)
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

            // Compact 1-row strip of 8 collector MiniDisc crystal swatches
            if family == .miniDiscCollector && jogSkinStore.isMiniDiscCollectorActiveInScope {
                miniDiscCollectorCrystalStrip
            }

            // Individual deck variant toggle when scope is A or B
            if family == .silverCarbon && isSelected && jogSkinStore.targetScope != .both {
                silverCarbonVariantStrip
            }

            if family == .silkFlow && isSelected && jogSkinStore.targetScope != .both {
                silkVariantStrip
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

    private var miniDiscCollectorCrystalStrip: some View {
        let activeEdition = jogSkinStore.activeScopeSelection.miniDiscEdition

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                ForEach(JogSkinCatalog.allMiniDiscCollectorEditions) { edition in
                    let selected = activeEdition == edition
                    Button {
                        jogSkinStore.selectMiniDiscCollectorEdition(edition)
                    } label: {
                        ZStack {
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .fill(edition.swatchColor)
                                .frame(width: 24, height: 24)
                                .overlay(
                                    // Subtle crystal facet sheen
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .stroke(Color.white.opacity(0.65), lineWidth: 1.0)
                                        .padding(1)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                                        .stroke(
                                            selected ? AppShellDesignTokens.inkPrimary : AppShellDesignTokens.hairlineStroke,
                                            lineWidth: selected ? 1.5 : AppShellDesignTokens.hairlineWidth
                                        )
                                )
                        }
                        .padding(2)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(AppShellDesignTokens.canvasPrimary)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(
                                    selected ? AppShellDesignTokens.inkPrimary : Color.clear,
                                    lineWidth: 1.2
                                )
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(edition.title)
                }
                Spacer(minLength: 0)
            }

            Text("ИЗДАНИЕ: \(activeEdition.title.uppercased())")
                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                .foregroundColor(AppShellDesignTokens.inkSecondary)
        }
        .padding(.top, 2)
    }

    private var silverCarbonVariantStrip: some View {
        let current = jogSkinStore.activeScopeSelection.silverCarbonVariant
        return HStack(spacing: 6) {
            ForEach(SilverCarbonVariant.allCases) { variant in
                let active = current == variant
                Button {
                    jogSkinStore.selectSilverCarbonVariant(variant)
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
}
