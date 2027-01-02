import SwiftUI
import UIKit

/// Block 08 / P0-BLOCK 04 — Hardware-accelerated Carousels & Zero-Lag Offscreen Cached Vinyl Thumbnails.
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

public enum ConsoleThemePreset: String, CaseIterable, Identifiable, Sendable {
    case obsidianRed = "Obsidian Red"
    case neonCyan = "Neon Cyan"
    case pureWhiteStudio = "Pure White Studio"
    case gold24K = "24K Gold"
    case electricCobalt = "Electric Cobalt"
    case acidEmerald = "Acid Emerald"
    case cyberViolet = "Cyber Violet"
    case hotMagenta = "Hot Magenta"

    public var id: String { rawValue }

    public var accentColor: Color {
        switch self {
        case .obsidianRed: return Color(red: 1.0, green: 0.23, blue: 0.42)
        case .neonCyan: return Color(red: 0.0, green: 0.90, blue: 1.0)
        case .pureWhiteStudio: return Color(red: 0.07, green: 0.07, blue: 0.09)
        case .gold24K: return Color(red: 0.85, green: 0.67, blue: 0.24)
        case .electricCobalt: return Color(red: 0.14, green: 0.45, blue: 1.0)
        case .acidEmerald: return Color(red: 0.09, green: 0.82, blue: 0.48)
        case .cyberViolet: return Color(red: 0.58, green: 0.28, blue: 1.0)
        case .hotMagenta: return Color(red: 0.96, green: 0.16, blue: 0.66)
        }
    }
}

/// Renders each vinyl/MiniDisc skin preview ONCE offscreen onto a compact cached 256x256 UIImage
/// on a background utility queue (memory + disk cache) so scrolling Vinyl Setup NEVER spawns live MTKViews.
public final class VinylThumbnailCache: @unchecked Sendable {
    public static let shared = VinylThumbnailCache()

    private let lock = NSLock()
    private var memoryCache: [String: UIImage] = [:]
    private let renderQueue = DispatchQueue(label: "com.artss.vinyl.thumbnails", qos: .userInitiated, attributes: .concurrent)
    private let diskDirectory: URL?

    public init() {
        if let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first {
            let dir = caches.appendingPathComponent("VinylThumbsV41", isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            diskDirectory = dir
        } else {
            diskDirectory = nil
        }
    }

    public func prewarmAllThumbnails(completion: (@Sendable () -> Void)? = nil) {
        renderQueue.async { [weak self] in
            guard let self = self else { return }
            let skins = ArtssV4VinylSkinId.allCases
            DispatchQueue.concurrentPerform(iterations: skins.count) { index in
                _ = self.renderOrLoadThumbnailSync(for: skins[index])
            }
            if let completion {
                DispatchQueue.main.async {
                    completion()
                }
            }
        }
    }

    public func cachedThumbnail(for skin: ArtssV4VinylSkinId) -> UIImage? {
        lock.lock()
        let mem = memoryCache[skin.rawValue]
        lock.unlock()
        return mem
    }

    public func loadThumbnailAsync(for skin: ArtssV4VinylSkinId, completion: @escaping @Sendable (UIImage) -> Void) {
        if let mem = cachedThumbnail(for: skin) {
            completion(mem)
            return
        }
        renderQueue.async { [weak self] in
            guard let self = self else { return }
            let img = self.renderOrLoadThumbnailSync(for: skin)
            DispatchQueue.main.async {
                completion(img)
            }
        }
    }

    public func renderOrLoadThumbnailSync(for skin: ArtssV4VinylSkinId) -> UIImage {
        if let mem = cachedThumbnail(for: skin) {
            return mem
        }
        if let dir = diskDirectory {
            let fileURL = dir.appendingPathComponent("\(skin.rawValue).png")
            if let data = try? Data(contentsOf: fileURL), let diskImg = UIImage(data: data) {
                lock.lock()
                memoryCache[skin.rawValue] = diskImg
                lock.unlock()
                return diskImg
            }
        }

        let size = CGSize(width: 256, height: 256)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1.0
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        let image = renderer.image { ctx in
            let cg = ctx.cgContext
            UIColor.white.setFill()
            cg.fill(CGRect(origin: .zero, size: size))

            let center = CGPoint(x: 128, y: 128)
            let outerRadius: CGFloat = 114
            let (discColor, rimColor, labelColor) = Self.colors(for: skin)

            // Fast soft ambient shadow ring under platter rim (avoids slow CPU Gaussian blur)
            UIColor.black.withAlphaComponent(0.08).setFill()
            cg.fillEllipse(in: CGRect(x: center.x - outerRadius - 3, y: center.y - outerRadius + 1, width: (outerRadius + 3) * 2, height: (outerRadius + 3) * 2))
            discColor.setFill()
            cg.fillEllipse(in: CGRect(x: center.x - outerRadius, y: center.y - outerRadius, width: outerRadius * 2, height: outerRadius * 2))

            // Glowing accent rim
            rimColor.setStroke()
            cg.setLineWidth(4.0)
            cg.strokeEllipse(in: CGRect(x: center.x - outerRadius + 2, y: center.y - outerRadius + 2, width: (outerRadius - 2) * 2, height: (outerRadius - 2) * 2))

            // Concentric microgrooves
            for r in stride(from: CGFloat(46), through: outerRadius - 8, by: 5.5) {
                UIColor.white.withAlphaComponent(0.11).setStroke()
                cg.setLineWidth(0.9)
                cg.strokeEllipse(in: CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2))
            }

            // Anisotropic studio sheen wedge
            cg.saveGState()
            cg.beginPath()
            cg.move(to: center)
            cg.addArc(center: center, radius: outerRadius - 4, startAngle: -0.75, endAngle: -0.25, clockwise: false)
            cg.closePath()
            UIColor.white.withAlphaComponent(0.16).setFill()
            cg.fillPath()
            cg.restoreGState()

            // Center label
            let labelR: CGFloat = 34
            labelColor.setFill()
            cg.fillEllipse(in: CGRect(x: center.x - labelR, y: center.y - labelR, width: labelR * 2, height: labelR * 2))

            // Spindle hole
            UIColor.white.setFill()
            cg.fillEllipse(in: CGRect(x: center.x - 5, y: center.y - 5, width: 10, height: 10))
        }

        lock.lock()
        memoryCache[skin.rawValue] = image
        lock.unlock()
        if let dir = diskDirectory, let png = image.pngData() {
            let fileURL = dir.appendingPathComponent("\(skin.rawValue).png")
            try? png.write(to: fileURL, options: .atomic)
        }
        return image
    }

    private static func colors(for skin: ArtssV4VinylSkinId) -> (UIColor, UIColor, UIColor) {
        switch skin {
        case .classicObsidianVinyl:
            return (UIColor(red: 0.08, green: 0.09, blue: 0.11, alpha: 1), UIColor(red: 0.0, green: 0.90, blue: 1.0, alpha: 1), UIColor(red: 0.98, green: 0.23, blue: 0.42, alpha: 1))
        case .pureWhiteStudio:
            return (UIColor(red: 0.95, green: 0.96, blue: 0.98, alpha: 1), UIColor(red: 0.08, green: 0.09, blue: 0.11, alpha: 1), UIColor(red: 0.12, green: 0.13, blue: 0.16, alpha: 1))
        case .transparentNeonIce:
            return (UIColor(red: 0.72, green: 0.93, blue: 1.0, alpha: 1), UIColor(red: 0.0, green: 0.85, blue: 1.0, alpha: 1), UIColor(red: 0.05, green: 0.20, blue: 0.35, alpha: 1))
        case .cyberPaintSplatter:
            return (UIColor(red: 0.92, green: 0.94, blue: 0.98, alpha: 1), UIColor(red: 1.0, green: 0.20, blue: 0.56, alpha: 1), UIColor(red: 0.0, green: 0.80, blue: 1.0, alpha: 1))
        case .brushedTitanium:
            return (UIColor(red: 0.74, green: 0.77, blue: 0.82, alpha: 1), UIColor(red: 0.25, green: 0.28, blue: 0.34, alpha: 1), UIColor(red: 0.10, green: 0.11, blue: 0.14, alpha: 1))
        case .forgedObsidianCarbon:
            return (UIColor(red: 0.14, green: 0.15, blue: 0.18, alpha: 1), UIColor(red: 0.65, green: 0.68, blue: 0.74, alpha: 1), UIColor(red: 0.98, green: 0.23, blue: 0.42, alpha: 1))
        case .holographicMiniDisc:
            return (UIColor(red: 0.78, green: 0.88, blue: 1.0, alpha: 1), UIColor(red: 0.62, green: 0.32, blue: 1.0, alpha: 1), UIColor(red: 0.0, green: 0.85, blue: 1.0, alpha: 1))
        case .matteGold24k:
            return (UIColor(red: 0.84, green: 0.66, blue: 0.22, alpha: 1), UIColor(red: 0.96, green: 0.82, blue: 0.38, alpha: 1), UIColor(red: 0.12, green: 0.10, blue: 0.08, alpha: 1))
        case .liquidCrimsonChrome:
            return (UIColor(red: 0.75, green: 0.08, blue: 0.18, alpha: 1), UIColor(red: 1.0, green: 0.25, blue: 0.38, alpha: 1), UIColor(red: 0.10, green: 0.08, blue: 0.09, alpha: 1))
        case .electricCobalt:
            return (UIColor(red: 0.10, green: 0.34, blue: 0.92, alpha: 1), UIColor(red: 0.25, green: 0.62, blue: 1.0, alpha: 1), UIColor(red: 0.06, green: 0.12, blue: 0.32, alpha: 1))
        case .acidLimeMiniDisc:
            return (UIColor(red: 0.62, green: 0.95, blue: 0.20, alpha: 1), UIColor(red: 0.18, green: 0.82, blue: 0.28, alpha: 1), UIColor(red: 0.08, green: 0.14, blue: 0.06, alpha: 1))
        case .vaporwaveSunset:
            return (UIColor(red: 0.96, green: 0.42, blue: 0.56, alpha: 1), UIColor(red: 0.0, green: 0.86, blue: 1.0, alpha: 1), UIColor(red: 0.24, green: 0.08, blue: 0.42, alpha: 1))
        case .brushedEmerald:
            return (UIColor(red: 0.08, green: 0.46, blue: 0.32, alpha: 1), UIColor(red: 0.18, green: 0.86, blue: 0.58, alpha: 1), UIColor(red: 0.05, green: 0.16, blue: 0.12, alpha: 1))
        case .customCoverArt:
            return (UIColor(red: 0.18, green: 0.20, blue: 0.24, alpha: 1), UIColor(red: 0.0, green: 0.85, blue: 1.0, alpha: 1), UIColor(red: 1.0, green: 0.23, blue: 0.42, alpha: 1))
        }
    }
}

/// Smooth 60/120Hz cached 3D Perspective Vinyl Carousel (zero live MTKViews during scroll).
public struct VinylPerspectiveCarouselView: View {
    public let selectedDeckASkin: ArtssV4VinylSkinId
    public let selectedDeckBSkin: ArtssV4VinylSkinId
    public let onApplySkin: (ArtssV4VinylSkinId, JogSkinTargetScope) -> Void

    @State private var focusedSkin: ArtssV4VinylSkinId = .classicObsidianVinyl
    @State private var targetScope: JogSkinTargetScope = .both
    @State private var thumbnails: [ArtssV4VinylSkinId: UIImage] = [:]
    @State private var slideOnActive: Bool = false

    public init(
        selectedDeckASkin: ArtssV4VinylSkinId = .classicObsidianVinyl,
        selectedDeckBSkin: ArtssV4VinylSkinId = .transparentNeonIce,
        onApplySkin: @escaping (ArtssV4VinylSkinId, JogSkinTargetScope) -> Void
    ) {
        self.selectedDeckASkin = selectedDeckASkin
        self.selectedDeckBSkin = selectedDeckBSkin
        self.onApplySkin = onApplySkin
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("3D VINYL CAROUSEL · 14 SKINS")
                    .font(AppShellTypography.sectionLabel)
                    .foregroundColor(AppShellDesignTokens.inkSecondary)
                Spacer()
                Text(focusedSkin.materialBadge)
                    .font(AppShellTypography.technicalCaption)
                    .foregroundColor(AppShellDesignTokens.inkPrimary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Capsule().fill(AppShellDesignTokens.surfaceElevated))
            }

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 12) {
                    ForEach(ArtssV4VinylSkinId.allCases) { skin in
                        vinylCard(for: skin)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
            }
            .frame(height: 158)
            .clipped()

            HStack(spacing: 6) {
                ForEach(JogSkinTargetScope.allCases) { scope in
                    let isSelected = targetScope == scope
                    Button {
                        targetScope = scope
                        JogHapticsController.shared.triggerPadImpact(style: .cue)
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.78)) {
                            slideOnActive.toggle()
                        }
                        onApplySkin(focusedSkin, scope)
                    } label: {
                        Text(scopeLabel(scope))
                            .font(AppShellTypography.technicalCaption)
                            .foregroundColor(isSelected ? AppShellDesignTokens.surfacePillActiveInk : AppShellDesignTokens.inkPrimary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 7)
                            .background(
                                Capsule().fill(isSelected ? AppShellDesignTokens.surfacePillActive : AppShellDesignTokens.surfaceElevated)
                            )
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .onAppear {
            VinylThumbnailCache.shared.prewarmAllThumbnails {
                var loaded: [ArtssV4VinylSkinId: UIImage] = [:]
                for skin in ArtssV4VinylSkinId.allCases {
                    if let img = VinylThumbnailCache.shared.cachedThumbnail(for: skin) {
                        loaded[skin] = img
                    }
                }
                thumbnails = loaded
            }
        }
    }

    private func scopeLabel(_ scope: JogSkinTargetScope) -> String {
        switch scope {
        case .deckA: return "DECK A"
        case .deckB: return "DECK B"
        case .both: return "BOTH DECKS"
        }
    }

    private func vinylCard(for skin: ArtssV4VinylSkinId) -> some View {
        let isFocused = focusedSkin == skin
        return Button {
            focusedSkin = skin
            JogHapticsController.shared.triggerPadImpact(style: .cue)
            withAnimation(.spring(response: 0.28, dampingFraction: 0.78)) {
                slideOnActive.toggle()
            }
            onApplySkin(skin, targetScope)
        } label: {
            VStack(spacing: 6) {
                ZStack {
                    if let img = thumbnails[skin] ?? VinylThumbnailCache.shared.cachedThumbnail(for: skin) {
                        Image(uiImage: img)
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .frame(width: 92, height: 92)
                            .clipShape(Circle())
                    } else {
                        Circle()
                            .fill(AppShellDesignTokens.surfaceElevated)
                            .frame(width: 92, height: 92)
                    }
                }
                .offset(x: (isFocused && slideOnActive) ? 4 : 0)

                Text(skin.displayName)
                    .font(AppShellTypography.technicalCaption)
                    .foregroundColor(AppShellDesignTokens.inkPrimary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            }
            .frame(width: 118, height: 138)
            .padding(.horizontal, 6)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(AppShellDesignTokens.canvasPrimary)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(
                        isFocused ? AppShellDesignTokens.inkPrimary : AppShellDesignTokens.hairlineStroke,
                        lineWidth: isFocused ? 1.5 : AppShellDesignTokens.hairlineWidth
                    )
            )
        }
        .buttonStyle(.plain)
    }
}

/// Dual-Rail Live Customizer: Left Rail (8 Console Themes) + Right Rail (14+ Cached Vinyl Thumbnails).
public struct DualRailVinylCustomizerView: View {
    @Binding public var activeTheme: ConsoleThemePreset
    public let onSelectSkin: (ArtssV4VinylSkinId) -> Void

    public init(
        activeTheme: Binding<ConsoleThemePreset>,
        onSelectSkin: @escaping (ArtssV4VinylSkinId) -> Void
    ) {
        self._activeTheme = activeTheme
        self.onSelectSkin = onSelectSkin
    }

    public var body: some View {
        HStack(spacing: 8) {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 6) {
                    ForEach(ConsoleThemePreset.allCases) { preset in
                        Button {
                            activeTheme = preset
                            JogHapticsController.shared.triggerPadImpact(style: .cue)
                        } label: {
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(preset.accentColor)
                                    .frame(width: 10, height: 10)
                                Text(preset.rawValue)
                                    .font(AppShellTypography.technicalCaption)
                                    .foregroundColor(AppShellDesignTokens.inkPrimary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.75)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 6)
                            .background(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .fill(activeTheme == preset ? AppShellDesignTokens.surfacePressed : AppShellDesignTokens.surfaceElevated)
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .frame(width: 132)

            Spacer(minLength: 0)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 8) {
                    ForEach(ArtssV4VinylSkinId.allCases) { skin in
                        Button {
                            JogHapticsController.shared.triggerPadImpact(style: .cue)
                            onSelectSkin(skin)
                        } label: {
                            let img = VinylThumbnailCache.shared.cachedThumbnail(for: skin)
                            if let img {
                                Image(uiImage: img)
                                    .resizable()
                                    .frame(width: 48, height: 48)
                                    .clipShape(Circle())
                            } else {
                                Circle()
                                    .fill(AppShellDesignTokens.surfaceElevated)
                                    .frame(width: 48, height: 48)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .frame(width: 60)
        }
    }
}

