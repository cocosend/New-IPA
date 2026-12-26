import Foundation
import simd

public let kJogFlagHasCustomCover: UInt32      = 1 << 5
public let kJogFlagCoverTintEnabled: UInt32    = 1 << 6
public let kJogFlagDarkObsidianSurface: UInt32 = 1 << 7

/// Bitmask flags mirrored inside `JogShaders.metal`.
public struct JogRenderFlags: OptionSet, Sendable {
    public let rawValue: UInt32

    public init(rawValue: UInt32) {
        self.rawValue = rawValue
    }

    public static let isPlaying           = JogRenderFlags(rawValue: 1 << 0)
    public static let isTouching          = JogRenderFlags(rawValue: 1 << 1)
    public static let isScratching        = JogRenderFlags(rawValue: 1 << 2)
    public static let isDeckB             = JogRenderFlags(rawValue: 1 << 3)
    public static let isLowPower          = JogRenderFlags(rawValue: 1 << 4)
    public static let hasCustomCover      = JogRenderFlags(rawValue: kJogFlagHasCustomCover)
    public static let coverTintEnabled    = JogRenderFlags(rawValue: kJogFlagCoverTintEnabled)
    public static let darkObsidianSurface = JogRenderFlags(rawValue: kJogFlagDarkObsidianSurface)
}

/// Strictly 16-byte aligned uniform block shared byte-for-byte with `JogShaders.metal`.
///
/// Memory layout (96 bytes total, 16-byte stride aligned, 0 implicit padding):
/// -  0..3:  `platterAngle` (`Float`)
/// -  4..7:  `angularVelocity` (`Float`)
/// -  8..11: `edrHeadroom` (`Float`)
/// - 12..15: `audioEnergy` (`Float`)
/// - 16..19: `pitchDelta` (`Float`)
/// - 20..23: `beatPhase` (`Float`)
/// - 24..27: `timeSeconds` (`Float`)
/// - 28..31: `flags` (`UInt32`)
/// - 32..35: `skinFamilyId` (`UInt32`)
/// - 36..39: `skinVariantId` (`UInt32`)
/// - 40..47: `viewportSize` (`SIMD2<Float>`)
/// - 48..63: `primaryColorP3` (`SIMD4<Float>`)
/// - 64..79: `secondaryColorP3` (`SIMD4<Float>`)
/// - 80..95: `emissiveAccentP3` (`SIMD4<Float>`)
public struct JogFrameUniforms: Sendable {
    public static let expectedByteStride = 96

    public var platterAngle: Float
    public var angularVelocity: Float
    public var edrHeadroom: Float
    public var audioEnergy: Float
    public var pitchDelta: Float
    public var beatPhase: Float
    public var timeSeconds: Float
    public var flags: UInt32
    public var skinFamilyId: UInt32
    public var skinVariantId: UInt32
    public var viewportSize: SIMD2<Float>
    public var primaryColorP3: SIMD4<Float>
    public var secondaryColorP3: SIMD4<Float>
    public var emissiveAccentP3: SIMD4<Float>

    public init(
        platterAngle: Float = 0,
        angularVelocity: Float = 0,
        edrHeadroom: Float = 1.0,
        audioEnergy: Float = 0,
        pitchDelta: Float = 0,
        beatPhase: Float = 0,
        timeSeconds: Float = 0,
        flags: UInt32 = 0,
        skinFamilyId: UInt32 = 0,
        skinVariantId: UInt32 = 0,
        viewportSize: SIMD2<Float> = SIMD2<Float>(1, 1),
        primaryColorP3: SIMD4<Float> = SIMD4<Float>(0.9, 0.05, 0.15, 1.0),
        secondaryColorP3: SIMD4<Float> = SIMD4<Float>(0.25, 0.02, 0.06, 1.0),
        emissiveAccentP3: SIMD4<Float> = SIMD4<Float>(0.0, 0.7, 1.0, 1.0)
    ) {
        self.platterAngle = platterAngle
        self.angularVelocity = angularVelocity
        self.edrHeadroom = edrHeadroom
        self.audioEnergy = audioEnergy
        self.pitchDelta = pitchDelta
        self.beatPhase = beatPhase
        self.timeSeconds = timeSeconds
        self.flags = flags
        self.skinFamilyId = skinFamilyId
        self.skinVariantId = skinVariantId
        self.viewportSize = viewportSize
        self.primaryColorP3 = primaryColorP3
        self.secondaryColorP3 = secondaryColorP3
        self.emissiveAccentP3 = emissiveAccentP3
    }
}

/// Compact 64-sample radial audio waveform contract bound to fragment `buffer(1)`.
public enum JogWaveformRing {
    public static let sampleCount = 64
    public static let byteSize = sampleCount * MemoryLayout<Float>.stride
}
