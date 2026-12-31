import Metal
import QuartzCore
import UIKit
import simd

// MARK: - Internal Display Link Abstraction (iOS 17+ CAMetalDisplayLink / iOS 15–16 CADisplayLink)

private protocol JogDisplayLinkDriver: AnyObject {
    var preferredFrameRateRange: CAFrameRateRange { get set }
    var isPaused: Bool { get set }
    func start()
    func invalidate()
}

@available(iOS 17.0, *)
private final class ModernMetalDisplayLinkDriver: NSObject, CAMetalDisplayLinkDelegate, JogDisplayLinkDriver {
    private let link: CAMetalDisplayLink
    private let onFrame: (CAMetalDrawable, CFTimeInterval) -> Void

    var preferredFrameRateRange: CAFrameRateRange {
        get { link.preferredFrameRateRange }
        set { link.preferredFrameRateRange = newValue }
    }

    var isPaused: Bool {
        get { link.isPaused }
        set { link.isPaused = newValue }
    }

    init(
        metalLayer: CAMetalLayer,
        onFrame: @escaping (CAMetalDrawable, CFTimeInterval) -> Void
    ) {
        self.link = CAMetalDisplayLink(metalLayer: metalLayer)
        self.onFrame = onFrame
        super.init()
        self.link.delegate = self
        self.link.preferredFrameLatency = 2
        self.link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
    }

    func start() {
        link.add(to: .main, forMode: .common)
    }

    func invalidate() {
        link.invalidate()
    }

    func metalDisplayLink(_ link: CAMetalDisplayLink, needsUpdate update: CAMetalDisplayLink.Update) {
        onFrame(update.drawable, update.targetPresentationTimestamp)
    }
}

private final class LegacyCADisplayLinkDriver: NSObject, JogDisplayLinkDriver {
    private weak var metalLayer: CAMetalLayer?
    private let onFrame: (CAMetalDrawable, CFTimeInterval) -> Void
    private var displayLink: CADisplayLink?

    var preferredFrameRateRange: CAFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120) {
        didSet {
            displayLink?.preferredFrameRateRange = preferredFrameRateRange
        }
    }

    var isPaused: Bool = false {
        didSet {
            displayLink?.isPaused = isPaused
        }
    }

    init(
        metalLayer: CAMetalLayer,
        onFrame: @escaping (CAMetalDrawable, CFTimeInterval) -> Void
    ) {
        self.metalLayer = metalLayer
        self.onFrame = onFrame
        super.init()
    }

    func start() {
        guard displayLink == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(handleTick(_:)))
        link.preferredFrameRateRange = preferredFrameRateRange
        link.isPaused = isPaused
        link.add(to: .main, forMode: .common)
        self.displayLink = link
    }

    func invalidate() {
        displayLink?.invalidate()
        displayLink = nil
    }

    @objc private func handleTick(_ link: CADisplayLink) {
        guard let drawable = metalLayer?.nextDrawable() else { return }
        onFrame(drawable, link.targetTimestamp)
    }
}

// MARK: - Apple Metal TBDR Jog Renderer

/// High-precision Apple Metal renderer for a single DJ jog deck:
/// - `CAMetalLayer` configured for opaque Extended Linear Display P3 + EDR + triple buffering
/// - Single TBDR render pass with `.memoryless` 4× (or thermal 2×) MSAA and `.multisampleResolve`
/// - `CAMetalDisplayLink` (iOS 17+, `preferredFrameLatency = 2`) with `CADisplayLink` fallback
/// - Adaptive ProMotion frame rate (120 Hz active / 30 Hz idle > 1.5 s / 60 Hz thermal cap)
/// - Triple-buffered uniform ring + `DispatchSemaphore(value: 3)`
public final class MetalJogRenderer {
    private static let maxInFlightFrames = 3
    private static let idleFrameRateDelaySeconds: CFTimeInterval = 1.5

    public let deckSide: JogDeckSide
    public let device: MTLDevice
    public let physicsEngine: JogPhysicsEngine
    private let audioEngine: LockFreeScratchAudioEngine?
    private let backendPreferences: MetalBackendPreferences

    /// Reports the currently active GPU execution tier (`Metal 4` or `Metal 3`).
    public var activeBackendKind: JogBackendKind {
        backend.kind
    }

    /// Optional throttled telemetry sink for lightweight SwiftUI vector labels (~20 Hz or on zone change).
    public var onTelemetrySnapshot: ((JogPhysicsSnapshot) -> Void)?

    private weak var metalLayer: CAMetalLayer?
    private weak var hostView: UIView?
    private var backend: JogRenderBackend
    private var allowMetal4Backend: Bool
    private let pipelineLibrary: JogPipelineLibrary
    private let staticSkinBaker: StaticSkinBaker
    private let coverTextureStore: DeckCoverTextureStore
    private let linearSampler: MTLSamplerState
    private let thermalGovernor: ThermalGovernor

    private let uniformBuffers: [MTLBuffer]
    private let waveformBuffers: [MTLBuffer]
    private var latestWaveformSamples: [Float] = Array(repeating: 0.0, count: JogWaveformRing.sampleCount)
    private var hasExternalWaveform: Bool = false
    private var frameSlot: Int = 0
    private let inFlightSemaphore = DispatchSemaphore(value: maxInFlightFrames)

    private var msaaTexture: MTLTexture?
    private var msaaSize: CGSize = .zero
    private var msaaSampleCount: Int = 0
    private var msaaPixelFormat: MTLPixelFormat = .rgba16Float

    private var lastResidentStaticId: ObjectIdentifier?
    private var lastResidentCoverId: ObjectIdentifier?
    private var lastResidentMsaaId: ObjectIdentifier?
    private var residencyNeedsRefresh: Bool = true

    private var displayLinkDriver: JogDisplayLinkDriver?
    private var thermalObserverToken: UUID?
    private var backendPreferenceObserver: NSObjectProtocol?
    private var activeThermalProfile: ThermalRenderProfile = .nominal

    // Render state synchronized on main thread
    private var selection: JogSkinSelection
    private var audioEnergy: Float = 0.0
    private var beatPhase: Float = 0.0

    private var lastActiveTimestamp: CFTimeInterval = CACurrentMediaTime()
    private var lastTelemetryEmitTimestamp: CFTimeInterval = 0.0
    private var lastTelemetryZone: JogTouchZone?
    private var lastTelemetryPlaying: Bool = false
    private var isLifecyclePaused: Bool = false
    private var currentTargetFrameRate: Float = 120.0

    public init?(
        deckSide: JogDeckSide,
        metalLayer: CAMetalLayer,
        hostView: UIView,
        initialSelection: JogSkinSelection,
        physicsEngine: JogPhysicsEngine = JogPhysicsEngine(),
        audioEngine: LockFreeScratchAudioEngine? = .shared,
        coverTextureStore: DeckCoverTextureStore = .shared,
        thermalGovernor: ThermalGovernor = .shared,
        backendPreferences: MetalBackendPreferences = .shared
    ) {
        guard let gpu = MTLCreateSystemDefaultDevice() else {
            return nil
        }

        let stride = MemoryLayout<JogFrameUniforms>.stride
        var ring: [MTLBuffer] = []
        ring.reserveCapacity(Self.maxInFlightFrames)
        var waveRing: [MTLBuffer] = []
        waveRing.reserveCapacity(Self.maxInFlightFrames)
        for idx in 0..<Self.maxInFlightFrames {
            guard let buf = gpu.makeBuffer(length: stride, options: .storageModeShared),
                  let waveBuf = gpu.makeBuffer(length: JogWaveformRing.byteSize, options: .storageModeShared) else {
                return nil
            }
            buf.label = "ARTSS.JogUniforms.\(deckSide.label).Slot\(idx)"
            waveBuf.label = "ARTSS.JogWaveform.\(deckSide.label).Slot\(idx)"
            ring.append(buf)
            waveRing.append(waveBuf)
        }

        let samplerDesc = MTLSamplerDescriptor()
        samplerDesc.minFilter = .linear
        samplerDesc.magFilter = .linear
        samplerDesc.mipFilter = .notMipmapped
        samplerDesc.sAddressMode = .clampToEdge
        samplerDesc.tAddressMode = .clampToEdge
        guard let sampler = gpu.makeSamplerState(descriptor: samplerDesc) else {
            return nil
        }

        let library = JogPipelineLibrary.shared(for: gpu)
        let preferMetal4 = backendPreferences.preferMetal4
        guard let selectedBackend = Self.createBackend(
            device: gpu,
            pipelineLibrary: library,
            deckSide: deckSide,
            preferMetal4: preferMetal4
        ) else {
            return nil
        }

        self.deckSide = deckSide
        self.device = gpu
        self.physicsEngine = physicsEngine
        self.audioEngine = audioEngine
        self.backendPreferences = backendPreferences
        self.metalLayer = metalLayer
        self.hostView = hostView
        self.backend = selectedBackend
        self.allowMetal4Backend = preferMetal4
        self.pipelineLibrary = library
        self.staticSkinBaker = StaticSkinBaker(
            device: gpu,
            pipelineLibrary: library,
            deckSide: deckSide
        )
        self.coverTextureStore = coverTextureStore
        self.linearSampler = sampler
        self.thermalGovernor = thermalGovernor
        self.uniformBuffers = ring
        self.waveformBuffers = waveRing
        self.selection = initialSelection
        self.activeThermalProfile = thermalGovernor.currentProfile

        backendPreferences.reportActiveBackend(selectedBackend.kind)
        configureMetalLayer(metalLayer, profile: activeThermalProfile)
        pipelineLibrary.prewarmAllFamiliesInBackground()
        setupThermalObserver()
        setupBackendPreferenceObserver()
        setupDisplayLink(metalLayer: metalLayer)
    }

    deinit {
        if let token = thermalObserverToken {
            thermalGovernor.removeObserver(token)
        }
        if let observer = backendPreferenceObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        displayLinkDriver?.invalidate()
        displayLinkDriver = nil
        drainInFlightFrames()
        backend.shutdown()
        staticSkinBaker.invalidate()
    }

    // MARK: - Dual-Tier Backend Selection & Runtime Switching

    private static func createBackend(
        device: MTLDevice,
        pipelineLibrary: JogPipelineLibrary,
        deckSide: JogDeckSide,
        preferMetal4: Bool
    ) -> JogRenderBackend? {
        #if ARTSS_METAL4_SDK_AVAILABLE && !targetEnvironment(simulator)
        if #available(iOS 26.0, *), preferMetal4, device.supportsFamily(.apple7), device.supportsFamily(.metal4) {
            if let metal4 = Metal4JogBackend(
                device: device,
                pipelineLibrary: pipelineLibrary,
                deckLabel: deckSide.label
            ) {
                return metal4
            }
        }
        #endif
        return Metal3JogBackend(
            device: device,
            pipelineLibrary: pipelineLibrary,
            deckLabel: deckSide.label
        )
    }

    /// Safely switches between `Metal4JogBackend` (iOS 26+, Apple GPU Family 7+) and `Metal3JogBackend`
    /// at runtime by draining all in-flight frame slots, tearing down the prior backend, and refreshing residency.
    public func setPreferMetal4(_ enabled: Bool) {
        allowMetal4Backend = enabled
        let targetKind: JogBackendKind
        #if ARTSS_METAL4_SDK_AVAILABLE && !targetEnvironment(simulator)
        if #available(iOS 26.0, *), enabled, device.supportsFamily(.apple7), device.supportsFamily(.metal4) {
            targetKind = .metal4
        } else {
            targetKind = .metal3
        }
        #else
        targetKind = .metal3
        #endif
        guard backend.kind != targetKind else {
            backendPreferences.reportActiveBackend(backend.kind)
            return
        }

        let wasPaused = displayLinkDriver?.isPaused ?? false
        displayLinkDriver?.isPaused = true
        drainInFlightFrames()

        if let nextBackend = Self.createBackend(
            device: device,
            pipelineLibrary: pipelineLibrary,
            deckSide: deckSide,
            preferMetal4: enabled
        ) {
            backend.shutdown()
            backend = nextBackend
            residencyNeedsRefresh = true
            lastResidentStaticId = nil
            lastResidentCoverId = nil
            lastResidentMsaaId = nil
            staticSkinBaker.invalidate()
            backendPreferences.reportActiveBackend(nextBackend.kind)
        }

        displayLinkDriver?.isPaused = wasPaused || isLifecyclePaused
        notifyInteractionBegan()
    }

    private func drainInFlightFrames() {
        var acquiredSlots = 0
        for _ in 0..<Self.maxInFlightFrames {
            if inFlightSemaphore.wait(timeout: .now() + .milliseconds(120)) == .success {
                acquiredSlots += 1
            }
        }
        for _ in 0..<acquiredSlots {
            inFlightSemaphore.signal()
        }
    }

    private func setupBackendPreferenceObserver() {
        backendPreferenceObserver = NotificationCenter.default.addObserver(
            forName: MetalBackendPreferences.preferenceDidChangeNotification,
            object: backendPreferences,
            queue: .main
        ) { [weak self] note in
            guard let self = self,
                  let nextPref = note.userInfo?["preferMetal4"] as? Bool else {
                return
            }
            self.setPreferMetal4(nextPref)
        }
    }

    // MARK: - Public Controls (Stage 2 + Hooks for Stage 4 / Stage 5)

    public func updateSelection(_ nextSelection: JogSkinSelection) {
        guard selection != nextSelection else { return }
        selection = nextSelection
        notifyInteractionBegan()
    }

    private var isDarkObsidianSurface: Bool = false

    /// Switches exterior corner surface between Pure White (`#FFFFFF`) and Dark Obsidian (`#0A0A0C`).
    public func setDarkObsidianSurface(_ dark: Bool) {
        guard isDarkObsidianSurface != dark else { return }
        isDarkObsidianSurface = dark
        staticSkinBaker.invalidate()
        residencyNeedsRefresh = true
        notifyInteractionBegan()
    }

    /// Wakes ProMotion cadence immediately when custom cover artwork or tint mode changes.
    public func notifyCoverChanged() {
        residencyNeedsRefresh = true
        notifyInteractionBegan()
    }

    public func updatePlaybackTelemetry(
        isPlaying: Bool,
        audioEnergy: Float,
        pitchDelta: Float,
        beatPhase: Float
    ) {
        physicsEngine.setPlaying(isPlaying)
        physicsEngine.setPitchFactor(Double(pitchDelta))
        self.audioEnergy = min(max(audioEnergy, 0.0), 1.0)
        self.beatPhase = beatPhase.truncatingRemainder(dividingBy: 1.0)
        if isPlaying {
            let now = CACurrentMediaTime()
            lastActiveTimestamp = now
            updatePreferredFrameRateRange(now: now, snapshot: physicsEngine.currentSnapshot())
        }
    }

    public func setPlaying(_ playing: Bool) {
        physicsEngine.setPlaying(playing)
        if playing {
            notifyInteractionBegan()
        }
    }

    public func setPitchFactor(_ factor: Double) {
        physicsEngine.setPitchFactor(factor)
        notifyInteractionBegan()
    }

    /// Updates the 64-sample radial waveform ring consumed by fragment `buffer(1)`.
    public func updateWaveformSamples(_ samples: [Float]) {
        guard !samples.isEmpty else {
            hasExternalWaveform = false
            return
        }
        let count = min(samples.count, JogWaveformRing.sampleCount)
        for idx in 0..<count {
            let v = samples[idx]
            latestWaveformSamples[idx] = v.isFinite ? min(max(v, 0.0), 1.0) : 0.0
        }
        if count < JogWaveformRing.sampleCount {
            for idx in count..<JogWaveformRing.sampleCount {
                latestWaveformSamples[idx] = 0.0
            }
        }
        hasExternalWaveform = true
    }

    /// Immediately elevates display cadence back to 120 Hz (or thermal cap) at touch start.
    public func notifyInteractionBegan() {
        let now = CACurrentMediaTime()
        lastActiveTimestamp = now
        updatePreferredFrameRateRange(now: now, snapshot: physicsEngine.currentSnapshot())
    }

    public func setPaused(_ paused: Bool) {
        isLifecyclePaused = paused
        displayLinkDriver?.isPaused = paused
        if !paused {
            physicsEngine.resetClockBaseline()
            notifyInteractionBegan()
        }
    }

    public func updateDrawableSize(_ size: CGSize, scale: CGFloat) {
        guard let layer = metalLayer else { return }
        let safeScale = max(scale, 1.0)
        layer.contentsScale = safeScale
        let pixelWidth = max(1, Int(round(size.width * safeScale)))
        let pixelHeight = max(1, Int(round(size.height * safeScale)))
        let nextSize = CGSize(width: pixelWidth, height: pixelHeight)
        if layer.drawableSize != nextSize {
            layer.drawableSize = nextSize
        }
    }

    // MARK: - Setup

    private func configureMetalLayer(_ layer: CAMetalLayer, profile: ThermalRenderProfile) {
        layer.device = device
        layer.pixelFormat = profile.preferredPixelFormat
        layer.colorspace = CGColorSpace(name: CGColorSpace.extendedLinearDisplayP3)
        layer.wantsExtendedDynamicRangeContent = true
        layer.isOpaque = true
        layer.presentsWithTransaction = false
        layer.maximumDrawableCount = Self.maxInFlightFrames
        layer.framebufferOnly = true
        layer.backgroundColor = UIColor.white.cgColor
    }

    private func setupThermalObserver() {
        thermalObserverToken = thermalGovernor.addObserver { [weak self] profile in
            guard let self = self else { return }
            self.applyThermalProfile(profile)
        }
    }

    private func applyThermalProfile(_ profile: ThermalRenderProfile) {
        activeThermalProfile = profile
        if let layer = metalLayer, layer.pixelFormat != profile.preferredPixelFormat {
            layer.pixelFormat = profile.preferredPixelFormat
            msaaTexture = nil
            residencyNeedsRefresh = true
            staticSkinBaker.invalidate()
        }
        updatePreferredFrameRateRange(now: CACurrentMediaTime(), snapshot: physicsEngine.currentSnapshot())
    }

    private func setupDisplayLink(metalLayer: CAMetalLayer) {
        let frameHandler: (CAMetalDrawable, CFTimeInterval) -> Void = { [weak self] drawable, targetTimestamp in
            self?.renderFrame(drawable: drawable, targetPresentationTimestamp: targetTimestamp)
        }

        if #available(iOS 17.0, *) {
            let modern = ModernMetalDisplayLinkDriver(metalLayer: metalLayer, onFrame: frameHandler)
            self.displayLinkDriver = modern
        } else {
            let legacy = LegacyCADisplayLinkDriver(metalLayer: metalLayer, onFrame: frameHandler)
            self.displayLinkDriver = legacy
        }
        updatePreferredFrameRateRange(now: CACurrentMediaTime(), snapshot: physicsEngine.currentSnapshot())
        displayLinkDriver?.start()
    }

    private func updatePreferredFrameRateRange(now: CFTimeInterval, snapshot: JogPhysicsSnapshot) {
        let thermalCap = activeThermalProfile.maxFrameRate
        let absOmega = abs(snapshot.angularVelocity)

        if snapshot.isTouching || snapshot.isPlaying || absOmega >= 0.005 {
            lastActiveTimestamp = now
        }

        let isActive = snapshot.isTouching
            || snapshot.isPlaying
            || absOmega > 0.01
            || (now - lastActiveTimestamp) <= Self.idleFrameRateDelaySeconds

        let range: CAFrameRateRange
        if isActive {
            let cap = max(60.0, thermalCap)
            range = CAFrameRateRange(minimum: 60, maximum: cap, preferred: cap)
            currentTargetFrameRate = cap
        } else {
            range = CAFrameRateRange(minimum: 20, maximum: 30, preferred: 30)
            currentTargetFrameRate = 30.0
        }

        if let driver = displayLinkDriver {
            let existing = driver.preferredFrameRateRange
            if existing.minimum != range.minimum
                || existing.maximum != range.maximum
                || existing.preferred != range.preferred {
                driver.preferredFrameRateRange = range
            }
        }
    }

    // MARK: - Memoryless MSAA Attachment (TBDR)

    private func ensureMemorylessMSAATexture(
        width: Int,
        height: Int,
        pixelFormat: MTLPixelFormat,
        sampleCount: Int
    ) -> MTLTexture? {
        guard width > 0, height > 0 else { return nil }
        if sampleCount <= 1 {
            msaaTexture = nil
            return nil
        }

        let targetSize = CGSize(width: width, height: height)
        if let existing = msaaTexture,
           msaaSize == targetSize,
           msaaSampleCount == sampleCount,
           msaaPixelFormat == pixelFormat {
            return existing
        }

        let desc = MTLTextureDescriptor()
        desc.textureType = .type2DMultisample
        desc.pixelFormat = pixelFormat
        desc.width = width
        desc.height = height
        desc.sampleCount = sampleCount
        desc.storageMode = .memoryless
        desc.usage = .renderTarget

        guard let texture = device.makeTexture(descriptor: desc) else {
            msaaTexture = nil
            return nil
        }
        texture.label = "ARTSS.JogMSAA.\(deckSide.label).\(sampleCount)x.Memoryless"
        msaaTexture = texture
        msaaSize = targetSize
        msaaSampleCount = sampleCount
        msaaPixelFormat = pixelFormat
        residencyNeedsRefresh = true
        return texture
    }

    private func synchronizeBackendResidencyIfNeeded(
        staticTexture: MTLTexture,
        coverTexture: MTLTexture,
        msaaTexture: MTLTexture?
    ) {
        let staticId = ObjectIdentifier(staticTexture as AnyObject)
        let coverId = ObjectIdentifier(coverTexture as AnyObject)
        let msaaId = msaaTexture.map { ObjectIdentifier($0 as AnyObject) }

        guard residencyNeedsRefresh
            || staticId != lastResidentStaticId
            || coverId != lastResidentCoverId
            || msaaId != lastResidentMsaaId else {
            return
        }

        var textures: [MTLTexture] = [staticTexture, coverTexture]
        if let msaa = msaaTexture {
            textures.append(msaa)
        }
        var buffers: [MTLBuffer] = []
        buffers.reserveCapacity(uniformBuffers.count + waveformBuffers.count)
        buffers.append(contentsOf: uniformBuffers)
        buffers.append(contentsOf: waveformBuffers)

        backend.updateResidency(textures: textures, buffers: buffers)
        lastResidentStaticId = staticId
        lastResidentCoverId = coverId
        lastResidentMsaaId = msaaId
        residencyNeedsRefresh = false
    }

    // MARK: - Single Render Pass Encoding

    private func renderFrame(drawable: CAMetalDrawable, targetPresentationTimestamp: CFTimeInterval) {
        guard !isLifecyclePaused else { return }

        // Guard semaphore with bounded wait so app backgrounding or deinit can never deadlock.
        let waitResult = inFlightSemaphore.wait(timeout: .now() + .milliseconds(32))
        guard waitResult == .success else { return }

        var releasedByCommandBuffer = false
        defer {
            if !releasedByCommandBuffer {
                inFlightSemaphore.signal()
            }
        }

        let texture = drawable.texture
        let width = texture.width
        let height = texture.height
        guard width > 0, height > 0 else { return }

        // Step deterministic 240 Hz physics strictly to `targetPresentationTimestamp`
        // for minimal motion-to-photon latency.
        var snapshot = physicsEngine.step(toHostTime: targetPresentationTimestamp)
        audioEngine?.publishPhysicsState(snapshot, for: deckSide)

        // Read lock-free AVAudioTime + A2DP phase sync & real RMS audio energy (zero allocations).
        let audioSync = audioEngine?.audioSynchronizedAngle(
            for: deckSide,
            targetPresentationTimestamp: targetPresentationTimestamp
        ) ?? .invalid

        if audioSync.isValid {
            let omegaTarget = JogPhysicsEngine.omega0 * (1.0 + snapshot.pitchDelta)
            if snapshot.isPlaying && !snapshot.isTouching && abs(snapshot.angularVelocity - omegaTarget) < 0.15 {
                physicsEngine.nudgePhaseTowardAudio(referenceAngle: audioSync.referenceAngle)
                snapshot = physicsEngine.currentSnapshot()
            }
        }

        let now = CACurrentMediaTime()
        updatePreferredFrameRateRange(now: now, snapshot: snapshot)

        // Emit full frame-rate telemetry during active scratch/touch/bend (60/120 Hz);
        // throttle to ~20 Hz only while untouched and steady.
        if let sink = onTelemetrySnapshot {
            let stateChanged = (snapshot.activeZone != lastTelemetryZone) || (snapshot.isPlaying != lastTelemetryPlaying)
            let activeInteraction = snapshot.isTouching || snapshot.isScratching || abs(snapshot.pitchDelta) > 0.0005
            if stateChanged || activeInteraction || (now - lastTelemetryEmitTimestamp) >= 0.05 {
                lastTelemetryZone = snapshot.activeZone
                lastTelemetryPlaying = snapshot.isPlaying
                lastTelemetryEmitTimestamp = now
                sink(snapshot)
            }
        }

        let pixelFormat = texture.pixelFormat
        let requestedSamples = activeThermalProfile.preferredSampleCount
        let resolvedSamples = pipelineLibrary.resolvedSampleCount(requested: requestedSamples)

        let resolvedMSAA = ensureMemorylessMSAATexture(
            width: width,
            height: height,
            pixelFormat: pixelFormat,
            sampleCount: resolvedSamples
        )

        // Write triple-buffered uniforms & 64-sample radial waveform ring BEFORE Pass 0 bake
        // so both Metal 4 and Metal 3 backends read the exact current palette, variantId, and viewportSize.
        let slotIndex = frameSlot
        frameSlot = (frameSlot + 1) % Self.maxInFlightFrames
        let uniformBuffer = uniformBuffers[slotIndex]
        let waveformBuffer = waveformBuffers[slotIndex]

        let rawHeadroom: Float
        if #available(iOS 16.0, *) {
            rawHeadroom = Float(hostView?.window?.screen.currentEDRHeadroom ?? 1.0)
        } else {
            rawHeadroom = 1.0
        }
        let palette = selection.palette
        let effectiveEDR = min(max(rawHeadroom, 1.0), min(2.2, min(activeThermalProfile.edrCap, palette.edrMultiplier)))

        let coverBinding = coverTextureStore.renderBinding(for: deckSide, device: device)

        var flags: JogRenderFlags = []
        if snapshot.isPlaying { flags.insert(.isPlaying) }
        if snapshot.isTouching { flags.insert(.isTouching) }
        if snapshot.isScratching { flags.insert(.isScratching) }
        if deckSide == .deckB { flags.insert(.isDeckB) }
        if activeThermalProfile.isLowPower { flags.insert(.isLowPower) }
        if coverBinding.hasCustomCover { flags.insert(.hasCustomCover) }
        if coverBinding.isTintEnabled { flags.insert(.coverTintEnabled) }
        if isDarkObsidianSurface { flags.insert(.darkObsidianSurface) }

        let timeSec = Float(targetPresentationTimestamp.truncatingRemainder(dividingBy: 3600.0))
        let dynamicEnergy: Float
        if audioSync.isValid {
            dynamicEnergy = min(max(max(audioSync.rmsEnergy * 1.45, audioEnergy), 0.0), 1.0)
        } else if snapshot.isPlaying {
            dynamicEnergy = max(audioEnergy, min(1.0, Float(abs(snapshot.angularVelocity) / JogPhysicsEngine.omega0) * 0.45))
        } else {
            dynamicEnergy = min(1.0, Float(abs(snapshot.angularVelocity) / 14.0) * 0.55)
        }

        var uniforms = JogFrameUniforms(
            platterAngle: Float(snapshot.renderAngle),
            angularVelocity: Float(snapshot.angularVelocity),
            edrHeadroom: effectiveEDR,
            audioEnergy: dynamicEnergy,
            pitchDelta: Float(snapshot.pitchDelta),
            beatPhase: beatPhase,
            timeSeconds: timeSec,
            flags: flags.rawValue,
            skinFamilyId: selection.family.rawValue,
            skinVariantId: selection.variantId,
            viewportSize: SIMD2<Float>(Float(width), Float(height)),
            primaryColorP3: palette.primaryColorP3,
            secondaryColorP3: palette.secondaryColorP3,
            emissiveAccentP3: palette.emissiveAccentP3
        )
        memcpy(uniformBuffer.contents(), &uniforms, MemoryLayout<JogFrameUniforms>.stride)
        populateWaveformBuffer(waveformBuffer, timeSeconds: timeSec, snapshot: snapshot, energy: dynamicEnergy)

        // Reserve Pass 0 .private static skin texture (baked natively by active Metal 4 or Metal 3 backend on miss).
        guard let bakeReservation = staticSkinBaker.reserveBakedTexture(
            selection: selection,
            width: width,
            height: height,
            pixelFormat: pixelFormat
        ) else {
            return
        }

        guard let coverTexture = coverBinding.texture else {
            return
        }

        synchronizeBackendResidencyIfNeeded(
            staticTexture: bakeReservation.texture,
            coverTexture: coverTexture,
            msaaTexture: resolvedMSAA
        )

        let targetMinFrameDuration: CFTimeInterval = 1.0 / Double(max(currentTargetFrameRate, 30.0))
        let packet = JogRenderFramePacket(
            slotIndex: slotIndex,
            skinFamily: selection.family,
            pixelFormat: pixelFormat,
            sampleCount: resolvedSamples,
            uniformBuffer: uniformBuffer,
            waveformBuffer: waveformBuffer,
            bakedStaticTexture: bakeReservation.texture,
            coverTexture: coverTexture,
            linearSampler: linearSampler,
            msaaTexture: resolvedMSAA,
            targetMinFrameDuration: targetMinFrameDuration,
            requiresStaticBake: bakeReservation.requiresBake,
            staticBakeTarget: bakeReservation.requiresBake ? bakeReservation.texture : nil
        )

        let semaphore = inFlightSemaphore
        let committed = backend.encodeAndPresentFrame(drawable: drawable, packet: packet) {
            semaphore.signal()
        }
        if committed {
            releasedByCommandBuffer = true
        } else if bakeReservation.requiresBake {
            staticSkinBaker.invalidate()
        }
    }

    /// Zero-allocation fill of the 64-sample radial waveform buffer bound at `fragmentBuffer(1)`.
    private func populateWaveformBuffer(
        _ buffer: MTLBuffer,
        timeSeconds: Float,
        snapshot: JogPhysicsSnapshot,
        energy: Float
    ) {
        let ptr = buffer.contents().assumingMemoryBound(to: Float.self)
        if !hasExternalWaveform,
           let audio = audioEngine,
           audio.copyWaveformRing(for: deckSide, into: ptr) {
            return
        }

        if hasExternalWaveform {
            for idx in 0..<JogWaveformRing.sampleCount {
                ptr[idx] = latestWaveformSamples[idx]
            }
            return
        }

        let deckOffset: Float = deckSide == .deckB ? 1.73 : 0.0
        let spinFactor = min(abs(Float(snapshot.angularVelocity)) / Float(JogPhysicsEngine.omega0), 2.5)
        let energyScale: Float = snapshot.isPlaying
            ? (0.35 + 0.65 * max(energy, 0.35))
            : (0.20 + 0.35 * min(spinFactor, 1.0))
        let phaseShift = Float(snapshot.renderAngle) * 0.85 + timeSeconds * (snapshot.isPlaying ? 1.8 : 0.35) + deckOffset

        for idx in 0..<JogWaveformRing.sampleCount {
            let norm = Float(idx) / Float(JogWaveformRing.sampleCount)
            let theta = norm * Float.pi * 2.0
            let fundamental = 0.5 + 0.5 * sin(theta * 4.0 + phaseShift)
            let harmonic2 = 0.5 + 0.5 * cos(theta * 11.0 - phaseShift * 1.35)
            let transient = pow(max(0.0, sin(theta * 2.0 + beatPhase * Float.pi * 2.0)), 4.0)
            let sample = (0.18 + 0.44 * fundamental + 0.24 * harmonic2 + 0.22 * transient) * energyScale
            ptr[idx] = min(max(sample, 0.0), 1.0)
        }
    }
}
