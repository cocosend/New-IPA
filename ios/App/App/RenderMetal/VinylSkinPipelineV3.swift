import Foundation
import simd

/// RenderMetal descriptor mapping all 8 v3.0.0 Vinyl & Deck Skins to Metal 4/3 shader uniforms.
public typealias VinylSkinPipelineV3 = VinylSkinRenderSpec

public struct VinylSkinRenderSpec: Sendable, Equatable {
    public let id: ArtssV3VinylSkinId
    public let primaryColorP3: SIMD4<Float>
    public let secondaryColorP3: SIMD4<Float>
    public let emissiveAccentP3: SIMD4<Float>
    public let grooveDensity: Float
    public let specularExponent: Float

    public static let allV3Specs: [VinylSkinRenderSpec] = [
        VinylSkinRenderSpec(
            id: .classicObsidianVinyl,
            primaryColorP3: SIMD4<Float>(0.05, 0.05, 0.06, 1.0),
            secondaryColorP3: SIMD4<Float>(0.14, 0.14, 0.16, 1.0),
            emissiveAccentP3: SIMD4<Float>(0.92, 0.94, 0.98, 1.0),
            grooveDensity: 120.0,
            specularExponent: 48.0
        ),
        VinylSkinRenderSpec(
            id: .transparentNeonIce,
            primaryColorP3: SIMD4<Float>(0.12, 0.86, 1.0, 1.0),
            secondaryColorP3: SIMD4<Float>(0.04, 0.35, 0.65, 1.0),
            emissiveAccentP3: SIMD4<Float>(0.30, 0.95, 1.0, 1.0),
            grooveDensity: 96.0,
            specularExponent: 64.0
        ),
        VinylSkinRenderSpec(
            id: .cyberSplatter,
            primaryColorP3: SIMD4<Float>(0.98, 0.16, 0.48, 1.0),
            secondaryColorP3: SIMD4<Float>(0.42, 0.18, 0.96, 1.0),
            emissiveAccentP3: SIMD4<Float>(1.0, 0.28, 0.56, 1.0),
            grooveDensity: 88.0,
            specularExponent: 52.0
        ),
        VinylSkinRenderSpec(
            id: .brushedTitanium,
            primaryColorP3: SIMD4<Float>(0.76, 0.78, 0.82, 1.0),
            secondaryColorP3: SIMD4<Float>(0.32, 0.34, 0.38, 1.0),
            emissiveAccentP3: SIMD4<Float>(0.04, 0.52, 1.0, 1.0),
            grooveDensity: 140.0,
            specularExponent: 96.0
        ),
        VinylSkinRenderSpec(
            id: .forgedCarbonFiber,
            primaryColorP3: SIMD4<Float>(0.10, 0.11, 0.13, 1.0),
            secondaryColorP3: SIMD4<Float>(0.22, 0.24, 0.28, 1.0),
            emissiveAccentP3: SIMD4<Float>(1.0, 0.38, 0.12, 1.0),
            grooveDensity: 110.0,
            specularExponent: 72.0
        ),
        VinylSkinRenderSpec(
            id: .holographicMiniDisc,
            primaryColorP3: SIMD4<Float>(0.62, 0.54, 0.98, 1.0),
            secondaryColorP3: SIMD4<Float>(0.20, 0.90, 0.84, 1.0),
            emissiveAccentP3: SIMD4<Float>(0.95, 0.75, 1.0, 1.0),
            grooveDensity: 160.0,
            specularExponent: 110.0
        ),
        VinylSkinRenderSpec(
            id: .matteGoldCollector,
            primaryColorP3: SIMD4<Float>(0.85, 0.68, 0.26, 1.0),
            secondaryColorP3: SIMD4<Float>(0.44, 0.32, 0.10, 1.0),
            emissiveAccentP3: SIMD4<Float>(1.0, 0.84, 0.36, 1.0),
            grooveDensity: 128.0,
            specularExponent: 60.0
        ),
        VinylSkinRenderSpec(
            id: .minimalistPureWhite,
            primaryColorP3: SIMD4<Float>(0.98, 0.98, 0.99, 1.0),
            secondaryColorP3: SIMD4<Float>(0.86, 0.88, 0.91, 1.0),
            emissiveAccentP3: SIMD4<Float>(0.05, 0.05, 0.07, 1.0),
            grooveDensity: 100.0,
            specularExponent: 36.0
        )
    ]

    public static func spec(for id: ArtssV3VinylSkinId) -> VinylSkinRenderSpec {
        allV3Specs.first(where: { $0.id == id }) ?? allV3Specs[0]
    }
}
