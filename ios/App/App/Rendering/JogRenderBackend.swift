import Combine
import Foundation
import Metal
import QuartzCore

// MARK: - Active Metal Backend Classification

/// Identifies which Apple Metal rendering pipeline is actively driving the DJ jog surfaces.
public enum JogBackendKind: String, Sendable, Equatable {
    case metal4 = "Metal 4"
    case metal3 = "Metal 3"
}

// MARK: - Zero-Allocation Per-Frame Render Packet

/// Stack-allocated value packet transferred from `MetalJogRenderer` into either
/// `Metal4JogBackend` or `Metal3JogBackend` with zero per-frame heap allocations.
public struct JogRenderFramePacket {
    public let slotIndex: Int
    public let skinFamily: JogSkinFamily
    public let pixelFormat: MTLPixelFormat
    public let sampleCount: Int
    public let uniformBuffer: MTLBuffer
    public let waveformBuffer: MTLBuffer
    public let bakedStaticTexture: MTLTexture
    public let coverTexture: MTLTexture
    public let linearSampler: MTLSamplerState
    public let msaaTexture: MTLTexture?
    public let targetMinFrameDuration: CFTimeInterval
    public let targetPresentationTimestamp: CFTimeInterval
    public let requiresStaticBake: Bool
    public let staticBakeTarget: MTLTexture?

    public init(
        slotIndex: Int,
        skinFamily: JogSkinFamily,
        pixelFormat: MTLPixelFormat,
        sampleCount: Int,
        uniformBuffer: MTLBuffer,
        waveformBuffer: MTLBuffer,
        bakedStaticTexture: MTLTexture,
        coverTexture: MTLTexture,
        linearSampler: MTLSamplerState,
        msaaTexture: MTLTexture?,
        targetMinFrameDuration: CFTimeInterval,
        targetPresentationTimestamp: CFTimeInterval,
        requiresStaticBake: Bool,
        staticBakeTarget: MTLTexture?
    ) {
        self.slotIndex = slotIndex
        self.skinFamily = skinFamily
        self.pixelFormat = pixelFormat
        self.sampleCount = sampleCount
        self.uniformBuffer = uniformBuffer
        self.waveformBuffer = waveformBuffer
        self.bakedStaticTexture = bakedStaticTexture
        self.coverTexture = coverTexture
        self.linearSampler = linearSampler
        self.msaaTexture = msaaTexture
        self.targetMinFrameDuration = targetMinFrameDuration
        self.targetPresentationTimestamp = targetPresentationTimestamp
        self.requiresStaticBake = requiresStaticBake
        self.staticBakeTarget = staticBakeTarget
    }
}

// MARK: - Unified Dual-Tier Apple Metal Backend Protocol

/// Abstract GPU execution contract implemented by both `Metal4JogBackend` (iOS 26+ Apple GPU Family 7+)
/// and `Metal3JogBackend` (universal Metal 3 fallback).
public protocol JogRenderBackend: AnyObject {
    /// Active backend tier (`Metal 4` or `Metal 3`).
    var kind: JogBackendKind { get }

    /// Explicitly synchronizes GPU resource residency (`MTLResidencySet` in Metal 4; no-op in Metal 3).
    /// Must only be invoked when the active resource set changes (skin switch, cover reload, resize, MSAA change).
    func updateResidency(textures: [MTLTexture], buffers: [MTLBuffer])

    /// Encodes optional Pass 0 (static skin bake) + Pass 1 (TBDR dynamic jog pass) and presents `drawable`.
    /// Returns `true` when GPU work was committed and `onCompleted` is guaranteed to fire upon completion.
    func encodeAndPresentFrame(
        drawable: CAMetalDrawable,
        packet: JogRenderFramePacket,
        onCompleted: @escaping @Sendable () -> Void
    ) -> Bool

    /// Executes a synchronous offscreen GPU render pass into `targetTexture` (`rgba16Float`, `.store`)
    /// using the exact same shaders and resource bindings as on-screen rendering (used for Metal 4 vs Metal 3 parity verification).
    func renderOffscreen(
        targetTexture: MTLTexture,
        packet: JogRenderFramePacket
    ) -> Bool

    /// Deterministically releases GPU queues, allocators, argument tables, and residency sets.
    func shutdown()
}

// MARK: - Persistent Metal 4 Preference & Live Diagnostic Status

/// Lightweight `UserDefaults`-backed toggle and status publisher for the dual-tier Metal 4 / Metal 3 renderer.
public final class MetalBackendPreferences: ObservableObject {
    public static let shared = MetalBackendPreferences()
    public static let preferMetal4StorageKey = "artss.metal.preferMetal4Backend.v1"
    public static let preferenceDidChangeNotification = Notification.Name("com.artss.metal.preferMetal4Changed")

    private let userDefaults: UserDefaults

    @Published public var preferMetal4: Bool {
        didSet {
            guard preferMetal4 != oldValue else { return }
            userDefaults.set(preferMetal4, forKey: Self.preferMetal4StorageKey)
            NotificationCenter.default.post(
                name: Self.preferenceDidChangeNotification,
                object: self,
                userInfo: ["preferMetal4": preferMetal4]
            )
        }
    }

    @Published public private(set) var activeBackendKind: JogBackendKind
    public let isMetal4HardwareSupported: Bool

    public var statusDisplayText: String {
        switch activeBackendKind {
        case .metal4:
            return "GPU: METAL 4"
        case .metal3:
            return "GPU: METAL 3 (FALLBACK)"
        }
    }

    public init(
        userDefaults: UserDefaults = .standard,
        device: MTLDevice? = MTLCreateSystemDefaultDevice()
    ) {
        self.userDefaults = userDefaults
        let savedPreference: Bool
        if userDefaults.object(forKey: Self.preferMetal4StorageKey) != nil {
            savedPreference = userDefaults.bool(forKey: Self.preferMetal4StorageKey)
        } else {
            savedPreference = true
        }
        self.preferMetal4 = savedPreference

        let hwSupported = Self.supportsMetal4(device: device)
        self.isMetal4HardwareSupported = hwSupported
        self.activeBackendKind = (hwSupported && savedPreference) ? .metal4 : .metal3
    }

    public func reportActiveBackend(_ kind: JogBackendKind) {
        if Thread.isMainThread {
            if activeBackendKind != kind {
                activeBackendKind = kind
            }
        } else {
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.activeBackendKind != kind else { return }
                self.activeBackendKind = kind
            }
        }
    }

    public static func supportsMetal4(device: MTLDevice?) -> Bool {
        guard let device = device else { return false }
        #if ARTSS_METAL4_SDK_AVAILABLE
        if #available(iOS 26.0, *) {
            return device.supportsFamily(.metal4)
        }
        #endif
        return false
    }
}
