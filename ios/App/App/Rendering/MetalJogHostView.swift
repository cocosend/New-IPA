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
    }

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        syncDrawableGeometry()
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
        backgroundColor = dark
            ? UIColor(red: 10.0 / 255.0, green: 10.0 / 255.0, blue: 12.0 / 255.0, alpha: 1.0)
            : .white
        renderer?.setDarkObsidianSurface(dark)
    }

    public func applyPlaybackTelemetry(
        isPlaying: Bool,
        audioEnergy: Float,
        pitchDelta: Float,
        beatPhase: Float
    ) {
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
