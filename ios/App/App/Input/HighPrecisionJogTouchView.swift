import QuartzCore
import UIKit

/// High-precision UIKit multitouch surface backed directly by `CAMetalLayer`.
///
/// Architectural guarantees:
/// - **Zero SwiftUI `DragGesture`:** processes raw UIKit touches at full 120–240 Hz sensor cadence.
/// - **True dual-hand multitouch:** `isMultipleTouchEnabled = true`, `isExclusiveTouch = false`,
///   single `trackedTouch` lock per deck so left hand on Deck A & right hand on Deck B never interfere.
/// - **Exact polar geometry:** `R = min(bounds.width, bounds.height) * 0.46`, matching `JogShaders.metal`
///   (`<= 0.82 * R` vinyl scratch, `0.82 * R .. 1.05 * R` pitch bend rim, `> 1.05 * R` ignored).
/// - **Coalesced + Predicted pipeline:** feeds every intermediate `event?.coalescedTouches(for:)` sample
///   directly 1:1 into `JogPhysicsEngine`, and applies clamped `event?.predictedTouches(for:)` offset for
///   zero-lag motion-to-photon scratch display.
open class HighPrecisionJogTouchView: UIView {
    /// Base disc radius ratio (`0.46 * min(width, height)`), aligned with `JogShaders.metal`.
    public static let baseRadiusRatio: CGFloat = 0.46
    /// Inner vinyl scratch zone boundary (`0.82 * R`).
    public static let vinylScratchZoneRatio: CGFloat = 0.82
    /// Outer pitch-bend rim boundary (`1.05 * R`). Touches beyond this ignore white studio air.
    public static let pitchBendRimOuterRatio: CGFloat = 1.05
    /// Central spindle singularity guard (`6.0 pt`) to prevent `atan2` angle jumps near `(0, 0)`.
    public static let spindleDeadRadiusPt: CGFloat = 6.0
    /// Safety clamp on UIKit predicted touch angle delta (`±0.35 rad`).
    public static let maxPredictedDeltaRad: Double = 0.35

    open override class var layerClass: AnyClass {
        CAMetalLayer.self
    }

    public var metalLayer: CAMetalLayer {
        guard let layer = self.layer as? CAMetalLayer else {
            fatalError("HighPrecisionJogTouchView layer must be CAMetalLayer")
        }
        return layer
    }

    public let physicsEngine: JogPhysicsEngine

    /// Invoked immediately on `touchesBegan` inside the jog disc to wake ProMotion 120 Hz.
    public var onInteractionBegan: (() -> Void)?

    private var trackedTouch: UITouch?
    private var activeZone: JogTouchZone?
    private var lastTouchAngle: Double?
    private var lastTouchTimestamp: Double = 0.0

    public init(physicsEngine: JogPhysicsEngine) {
        self.physicsEngine = physicsEngine
        super.init(frame: .zero)

        isOpaque = true
        backgroundColor = .white
        overrideUserInterfaceStyle = .light
        isUserInteractionEnabled = true
        isMultipleTouchEnabled = true
        isExclusiveTouch = false
    }

    @available(*, unavailable)
    public required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported for HighPrecisionJogTouchView")
    }

    // MARK: - Polar Geometry Helpers

    /// Wraps any finite angle delta strictly into `(-π, π]`.
    @inline(__always)
    public static func wrapPi(_ angle: Double) -> Double {
        guard angle.isFinite else { return 0.0 }
        let twoPi = Double.pi * 2.0
        var wrapped = (angle + Double.pi).truncatingRemainder(dividingBy: twoPi)
        if wrapped <= 0.0 {
            wrapped += twoPi
        }
        return wrapped - Double.pi
    }

    /// Classifies a point in local view coordinates into `.vinylScratch`, `.pitchBendRim`, or `nil` (outside).
    public func classifyTouchZone(at point: CGPoint) -> (zone: JogTouchZone, radius: CGFloat, angle: Double?)? {
        let baseRadius = min(bounds.width, bounds.height) * Self.baseRadiusRatio
        guard baseRadius > 1.0 else { return nil }

        let dx = point.x - bounds.midX
        let dy = point.y - bounds.midY
        let r = hypot(dx, dy)

        let vinylLimit = baseRadius * Self.vinylScratchZoneRatio
        let rimLimit = baseRadius * Self.pitchBendRimOuterRatio
        guard r <= rimLimit else { return nil }

        let zone: JogTouchZone = (r <= vinylLimit) ? .vinylScratch : .pitchBendRim
        let angle: Double? = (r >= Self.spindleDeadRadiusPt) ? atan2(Double(dy), Double(dx)) : nil
        return (zone, r, angle)
    }

    // MARK: - UIKit Multi-Touch Hit Testing

    open override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        guard super.point(inside: point, with: event) else { return false }
        return classifyTouchZone(at: point) != nil
    }

    // MARK: - Coalesced + Predicted Touch Pipeline

    open override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        // One leading touch per deck: ignore accidental second finger on the same jog
        // while keeping `isExclusiveTouch = false` so the opposite deck tracks independently.
        guard trackedTouch == nil else { return }

        for touch in touches {
            let loc = touch.location(in: self)
            guard let classified = classifyTouchZone(at: loc) else { continue }

            trackedTouch = touch
            activeZone = classified.zone
            lastTouchAngle = classified.angle
            lastTouchTimestamp = touch.timestamp

            onInteractionBegan?()
            physicsEngine.beginTouch(zone: classified.zone, timestamp: touch.timestamp)
            break
        }
    }

    open override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = trackedTouch, touches.contains(touch), let zone = activeZone else { return }

        onInteractionBegan?()

        // 1. Process every real coalesced touch sample in chronological order (1:1, zero LERP).
        let coalesced = event?.coalescedTouches(for: touch) ?? [touch]
        processCoalescedSamples(coalesced, zone: zone)

        // 2. Apply clamped UIKit predicted touch strictly for zero-lag visual presentation in scratch mode.
        physicsEngine.setPredictedAngleOffset(0.0)
        if zone == .vinylScratch,
           let baseAngle = lastTouchAngle,
           let predicted = event?.predictedTouches(for: touch)?.last {
            let loc = predicted.location(in: self)
            let dx = loc.x - bounds.midX
            let dy = loc.y - bounds.midY
            if hypot(dx, dy) >= Self.spindleDeadRadiusPt {
                let predictedAngle = atan2(Double(dy), Double(dx))
                let rawDelta = Self.wrapPi(predictedAngle - baseAngle)
                let clampedDelta = min(max(rawDelta, -Self.maxPredictedDeltaRad), Self.maxPredictedDeltaRad)
                physicsEngine.setPredictedAngleOffset(clampedDelta)
            }
        }
    }

    open override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = trackedTouch, touches.contains(touch), let zone = activeZone else { return }

        // Drain final coalesced samples so fast backspin flicks preserve true release velocity.
        let coalesced = event?.coalescedTouches(for: touch) ?? [touch]
        processCoalescedSamples(coalesced, zone: zone)

        physicsEngine.setPredictedAngleOffset(0.0)
        physicsEngine.endTouch(timestamp: touch.timestamp)
        clearTrackedTouch()
    }

    open override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = trackedTouch, touches.contains(touch) else { return }

        physicsEngine.setPredictedAngleOffset(0.0)
        physicsEngine.cancelTouch(timestamp: touch.timestamp)
        clearTrackedTouch()
    }

    // MARK: - Private Sample Processing

    private func processCoalescedSamples(_ samples: [UITouch], zone: JogTouchZone) {
        let cx = bounds.midX
        let cy = bounds.midY

        for sample in samples {
            let loc = sample.location(in: self)
            let dx = loc.x - cx
            let dy = loc.y - cy
            let r = hypot(dx, dy)
            let sampleTime = sample.timestamp
            let dt = max(sampleTime - lastTouchTimestamp, 1e-5)

            // Guard spindle singularity: preserve platter grab/hold without jumping angle near (0, 0).
            guard r >= Self.spindleDeadRadiusPt else {
                lastTouchTimestamp = sampleTime
                continue
            }

            let angle = atan2(Double(dy), Double(dx))
            if let prevAngle = lastTouchAngle {
                let dTheta = Self.wrapPi(angle - prevAngle)
                switch zone {
                case .vinylScratch:
                    physicsEngine.applyScratchDelta(dTheta: dTheta, dt: dt, timestamp: sampleTime)
                case .pitchBendRim:
                    physicsEngine.applyPitchBendDelta(dTheta: dTheta, dt: dt, timestamp: sampleTime)
                }
            }

            lastTouchAngle = angle
            lastTouchTimestamp = sampleTime
        }
    }

    private func clearTrackedTouch() {
        trackedTouch = nil
        activeZone = nil
        lastTouchAngle = nil
        lastTouchTimestamp = 0.0
    }
}
