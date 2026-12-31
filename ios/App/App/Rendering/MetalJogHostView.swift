import SwiftUI
import UIKit
import QuartzCore

/// Dedicated opaque `HighPrecisionJogTouchView` subclass hosting `MetalJogRenderer` on a single `CAMetalLayer`.
/// Zero CoreGraphics, zero `draw(_:)`, zero SwiftUI `DragGesture`, zero duplicate layers.
public final class MetalJogHostView: HighPrecisionJogTouchView {
    public private(set) var renderer: MetalJogRenderer?
    private let deckSide: JogDeckSide
    private var currentSelection: JogSkinSelection
    private var lastCoverRevision: UInt64 = 0
    private var lifecycleObservers: [NSObjectProtocol] = []

    // Native CoreAnimation hardware-composited turntable tonearm (0 extra Metal draw calls)
    private let tonearmGimbalLayer = CAShapeLayer()
    private let tonearmPivotLayer = CALayer()
    private let tonearmArmLayer = CAShapeLayer()
    private let tonearmHeadshellLayer = CAShapeLayer()
    private let tonearmStylusLedLayer = CAShapeLayer()
    private var tonearmEngaged: Bool = false
    private var isDarkSurface: Bool = false
    private var lastTonearmLayoutSize: CGSize = .zero

    public init(
        deckSide: JogDeckSide,
        initialSelection: JogSkinSelection,
        physicsEngine: JogPhysicsEngine = JogPhysicsEngine(),
        audioEngine: LockFreeScratchAudioEngine? = .shared,
        coverTextureStore: DeckCoverTextureStore = .shared
    ) {
        self.deckSide = deckSide
        self.currentSelection = initialSelection
        super.init(physicsEngine: physicsEngine)

        #if !targetEnvironment(simulator)
        self.renderer = MetalJogRenderer(
            deckSide: deckSide,
            metalLayer: metalLayer,
            hostView: self,
            initialSelection: initialSelection,
            physicsEngine: physicsEngine,
            audioEngine: audioEngine,
            coverTextureStore: coverTextureStore
        )
        #endif

        self.onInteractionBegan = { [weak self] in
            self?.renderer?.notifyInteractionBegan()
        }

        installTonearmOverlay()
        installLifecycleObservers()
    }

    @available(*, unavailable)
    public required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported for MetalJogHostView")
    }

    deinit {
        for observer in lifecycleObservers {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    public override var isHidden: Bool {
        didSet {
            if isHidden != oldValue {
                renderer?.setPaused(window == nil || isHidden)
            }
        }
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        syncDrawableGeometry()
        layoutTonearmOverlay()
    }

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        syncDrawableGeometry()
        layoutTonearmOverlay()
        renderer?.setPaused(window == nil || isHidden)
    }

    public func applySelection(_ selection: JogSkinSelection) {
        currentSelection = selection
        renderer?.updateSelection(selection)
    }

    public func applyCoverRevision(_ revision: UInt64) {
        guard revision != lastCoverRevision else { return }
        lastCoverRevision = revision
        renderer?.notifyCoverChanged()
    }

    public func notifyCoverChanged() {
        lastCoverRevision &+= 1
        renderer?.notifyCoverChanged()
    }

    public func setDarkObsidianSurface(_ dark: Bool) {
        isDarkSurface = dark
        backgroundColor = dark
            ? UIColor(red: 10.0 / 255.0, green: 10.0 / 255.0, blue: 12.0 / 255.0, alpha: 1.0)
            : .white
        updateTonearmAppearance()
        renderer?.setDarkObsidianSurface(dark)
    }

    public func applyPlaybackTelemetry(
        isPlaying: Bool,
        audioEnergy: Float,
        pitchDelta: Float,
        beatPhase: Float
    ) {
        setTonearmEngaged(isPlaying, animated: true)
        renderer?.updatePlaybackTelemetry(
            isPlaying: isPlaying,
            audioEnergy: audioEnergy,
            pitchDelta: pitchDelta,
            beatPhase: beatPhase
        )
    }

    public func applyWaveformSamples(_ samples: [Float]) {
        renderer?.updateWaveformSamples(samples)
    }

    public func setTelemetryObserver(_ observer: ((JogPhysicsSnapshot) -> Void)?) {
        renderer?.onTelemetrySnapshot = observer
    }

    private func syncDrawableGeometry() {
        let scale = window?.screen.scale ?? UIScreen.main.scale
        renderer?.updateDrawableSize(bounds.size, scale: scale)
    }

    private func installTonearmOverlay() {
        tonearmGimbalLayer.contentsScale = UIScreen.main.scale
        tonearmArmLayer.contentsScale = UIScreen.main.scale
        tonearmHeadshellLayer.contentsScale = UIScreen.main.scale
        tonearmStylusLedLayer.contentsScale = UIScreen.main.scale

        tonearmArmLayer.lineCap = .round
        tonearmArmLayer.lineJoin = .round
        tonearmArmLayer.fillColor = UIColor.clear.cgColor

        tonearmHeadshellLayer.lineCap = .round
        tonearmHeadshellLayer.lineJoin = .round

        tonearmPivotLayer.addSublayer(tonearmArmLayer)
        tonearmPivotLayer.addSublayer(tonearmHeadshellLayer)
        tonearmPivotLayer.addSublayer(tonearmStylusLedLayer)

        layer.addSublayer(tonearmGimbalLayer)
        layer.addSublayer(tonearmPivotLayer)
        updateTonearmAppearance()
    }

    private func layoutTonearmOverlay() {
        let side = min(bounds.width, bounds.height)
        guard side >= 40, bounds.size != lastTonearmLayoutSize else { return }
        lastTonearmLayoutSize = bounds.size

        let scale = window?.screen.scale ?? (traitCollection.displayScale > 0 ? traitCollection.displayScale : 3.0)
        tonearmGimbalLayer.contentsScale = scale
        tonearmArmLayer.contentsScale = scale
        tonearmHeadshellLayer.contentsScale = scale
        tonearmStylusLedLayer.contentsScale = scale

        let pivot = CGPoint(x: bounds.width * 0.80, y: bounds.height * 0.20)
        let gimbalRadius = max(7.0, side * 0.052)
        let armLength = side * 0.46

        CATransaction.begin()
        CATransaction.setDisableActions(true)

        tonearmGimbalLayer.frame = bounds
        let gimbalPath = UIBezierPath(
            arcCenter: pivot,
            radius: gimbalRadius,
            startAngle: 0,
            endAngle: .pi * 2.0,
            clockwise: true
        )
        let innerPin = UIBezierPath(
            arcCenter: pivot,
            radius: gimbalRadius * 0.42,
            startAngle: 0,
            endAngle: .pi * 2.0,
            clockwise: true
        )
        gimbalPath.append(innerPin)
        tonearmGimbalLayer.path = gimbalPath.cgPath

        tonearmPivotLayer.bounds = CGRect(x: 0, y: 0, width: side, height: side)
        tonearmPivotLayer.anchorPoint = CGPoint(x: 0.5, y: 0.0)
        tonearmPivotLayer.position = pivot

        let armOrigin = CGPoint(x: side * 0.5, y: 0.0)
        let elbowPoint = CGPoint(x: side * 0.5 - armLength * 0.08, y: armLength * 0.58)
        let tipPoint = CGPoint(x: side * 0.5 - armLength * 0.24, y: armLength)

        let armPath = UIBezierPath()
        // Counterweight tail above pivot
        armPath.move(to: CGPoint(x: armOrigin.x, y: -gimbalRadius * 1.15))
        armPath.addLine(to: armOrigin)
        // Curved S-arm toward vinyl groove
        armPath.addQuadCurve(to: elbowPoint, controlPoint: CGPoint(x: armOrigin.x + armLength * 0.05, y: armLength * 0.30))
        armPath.addLine(to: tipPoint)
        tonearmArmLayer.path = armPath.cgPath
        tonearmArmLayer.lineWidth = max(2.2, side * 0.015)

        // Headshell cartridge
        let headDir = CGPoint(x: tipPoint.x - elbowPoint.x, y: tipPoint.y - elbowPoint.y)
        let headLen = max(1.0, hypot(headDir.x, headDir.y))
        let ux = headDir.x / headLen
        let uy = headDir.y / headLen
        let hsEnd = CGPoint(x: tipPoint.x + ux * (side * 0.075), y: tipPoint.y + uy * (side * 0.075))
        let hsPath = UIBezierPath()
        hsPath.move(to: tipPoint)
        hsPath.addLine(to: hsEnd)
        tonearmHeadshellLayer.path = hsPath.cgPath
        tonearmHeadshellLayer.lineWidth = max(4.2, side * 0.028)

        // Stylus LED dot at headshell tip
        let ledRadius = max(2.0, side * 0.012)
        tonearmStylusLedLayer.path = UIBezierPath(
            arcCenter: hsEnd,
            radius: ledRadius,
            startAngle: 0,
            endAngle: .pi * 2.0,
            clockwise: true
        ).cgPath

        let targetAngle: CGFloat = tonearmEngaged ? 0.34 : 0.03
        tonearmPivotLayer.transform = CATransform3DMakeRotation(targetAngle, 0, 0, 1)

        CATransaction.commit()
    }

    private func setTonearmEngaged(_ engaged: Bool, animated: Bool) {
        guard engaged != tonearmEngaged else { return }
        tonearmEngaged = engaged
        let fromAngle: CGFloat = engaged ? 0.03 : 0.34
        let toAngle: CGFloat = engaged ? 0.34 : 0.03

        if animated {
            let anim = CABasicAnimation(keyPath: "transform.rotation.z")
            anim.fromValue = fromAngle
            anim.toValue = toAngle
            anim.duration = 0.32
            anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            tonearmPivotLayer.add(anim, forKey: "tonearmPivot")
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        tonearmPivotLayer.transform = CATransform3DMakeRotation(toAngle, 0, 0, 1)
        CATransaction.commit()
        updateTonearmAppearance()
    }

    private func updateTonearmAppearance() {
        let armColor = isDarkSurface
            ? UIColor(red: 0.84, green: 0.86, blue: 0.90, alpha: 0.95)
            : UIColor(red: 0.24, green: 0.26, blue: 0.31, alpha: 0.92)
        let gimbalFill = isDarkSurface
            ? UIColor(red: 0.16, green: 0.17, blue: 0.20, alpha: 0.95)
            : UIColor(red: 0.92, green: 0.93, blue: 0.95, alpha: 0.95)
        let accent = (deckSide == .deckB)
            ? UIColor(red: 1.0, green: 0.12, blue: 0.42, alpha: tonearmEngaged ? 1.0 : 0.35)
            : UIColor(red: 0.0, green: 0.90, blue: 1.0, alpha: tonearmEngaged ? 1.0 : 0.35)

        tonearmGimbalLayer.fillColor = gimbalFill.cgColor
        tonearmGimbalLayer.strokeColor = armColor.cgColor
        tonearmGimbalLayer.lineWidth = 1.25
        tonearmArmLayer.strokeColor = armColor.cgColor
        tonearmHeadshellLayer.strokeColor = armColor.cgColor
        tonearmStylusLedLayer.fillColor = accent.cgColor
        tonearmStylusLedLayer.shadowColor = accent.cgColor
        tonearmStylusLedLayer.shadowRadius = tonearmEngaged ? 5.0 : 0.0
        tonearmStylusLedLayer.shadowOpacity = tonearmEngaged ? 0.9 : 0.0
    }

    private func installLifecycleObservers() {
        let center = NotificationCenter.default
        let resign = center.addObserver(
            forName: UIApplication.willResignActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.renderer?.setPaused(true)
        }

        let background = center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.renderer?.setPaused(true)
        }

        let active = center.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            self.renderer?.setPaused(self.window == nil || self.isHidden)
        }

        lifecycleObservers = [resign, background, active]
    }
}

/// Canonical alias exposing the unified `CAMetalLayer` + high-precision UIKit multitouch surface.
public typealias MetalJogSurfaceView = MetalJogHostView

/// SwiftUI bridge embedding `MetalJogHostView` into `StudioShellRootView` (zero SwiftUI `DragGesture`).
public struct MetalJogDeckRepresentable: UIViewRepresentable {
    public let deckSide: JogDeckSide
    public let selection: JogSkinSelection
    public let physicsEngine: JogPhysicsEngine
    public let coverTextureStore: DeckCoverTextureStore
    public let coverRevision: UInt64
    public let isPlaying: Bool
    public let audioEnergy: Float
    public let pitchFactor: Float
    public let beatPhase: Float
    public let waveformSamples: [Float]?
    public let onTelemetrySnapshot: ((JogPhysicsSnapshot) -> Void)?

    public init(
        deckSide: JogDeckSide,
        selection: JogSkinSelection,
        physicsEngine: JogPhysicsEngine = JogPhysicsEngine(),
        coverTextureStore: DeckCoverTextureStore = .shared,
        coverRevision: UInt64 = 0,
        isPlaying: Bool = false,
        audioEnergy: Float = 0.0,
        pitchFactor: Float = 0.0,
        beatPhase: Float = 0.0,
        waveformSamples: [Float]? = nil,
        onTelemetrySnapshot: ((JogPhysicsSnapshot) -> Void)? = nil
    ) {
        self.deckSide = deckSide
        self.selection = selection
        self.physicsEngine = physicsEngine
        self.coverTextureStore = coverTextureStore
        self.coverRevision = coverRevision
        self.isPlaying = isPlaying
        self.audioEnergy = audioEnergy
        self.pitchFactor = pitchFactor
        self.beatPhase = beatPhase
        self.waveformSamples = waveformSamples
        self.onTelemetrySnapshot = onTelemetrySnapshot
    }

    public func makeUIView(context: Context) -> MetalJogHostView {
        let host = MetalJogHostView(
            deckSide: deckSide,
            initialSelection: selection,
            physicsEngine: physicsEngine,
            coverTextureStore: coverTextureStore
        )
        host.setTelemetryObserver(onTelemetrySnapshot)
        host.applyCoverRevision(coverRevision)
        host.applyPlaybackTelemetry(
            isPlaying: isPlaying,
            audioEnergy: audioEnergy,
            pitchDelta: pitchFactor,
            beatPhase: beatPhase
        )
        if let samples = waveformSamples {
            host.applyWaveformSamples(samples)
        }
        return host
    }

    public func updateUIView(_ uiView: MetalJogHostView, context: Context) {
        uiView.setTelemetryObserver(onTelemetrySnapshot)
        uiView.applySelection(selection)
        uiView.applyCoverRevision(coverRevision)
        uiView.applyPlaybackTelemetry(
            isPlaying: isPlaying,
            audioEnergy: audioEnergy,
            pitchDelta: pitchFactor,
            beatPhase: beatPhase
        )
        if let samples = waveformSamples {
            uiView.applyWaveformSamples(samples)
        }
    }
}
