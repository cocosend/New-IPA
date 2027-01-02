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
