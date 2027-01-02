import SwiftUI

/// Block 08 — Hardware-accelerated Carousels (14-Skin Vinyl, FX Studio, Track & Crate).
public enum ArtssV4CarouselKind: String, CaseIterable, Identifiable, Sendable {
    case vinylSkins = "VINYL_SKINS"
    case fxStudio = "FX_STUDIO"
    case trackCrate = "TRACK_CRATE"

    public var id: String { rawValue }
}

public struct ArtssV4CarouselState: Equatable, Sendable {
    public var activeKind: ArtssV4CarouselKind
    public var selectedSkinIndex: Int
    public var selectedFxIndex: Int

    public init(
        activeKind: ArtssV4CarouselKind = .vinylSkins,
        selectedSkinIndex: Int = 0,
        selectedFxIndex: Int = 0
    ) {
        self.activeKind = activeKind
        self.selectedSkinIndex = selectedSkinIndex
        self.selectedFxIndex = selectedFxIndex
    }
}
