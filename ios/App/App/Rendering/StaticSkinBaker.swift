import Foundation
import Metal
import UIKit

/// One-time GPU static layer baker for each deck's active jog skin.
///
/// Renders non-rotating static geometry & surface micro-detail (bezels, laser ticks,
/// 2×2 carbon weave, scale markings, translucent MiniDisc shells, shutters, and
/// pure-white `#FFFFFF` exterior masks) directly on the GPU into a single
/// `MTLStorageMode.private` texture with zero CPU CoreGraphics involvement.
public final class StaticSkinBaker {
    public struct BakeKey: Hashable, Sendable {
        public let family: JogSkinFamily
        public let variantId: UInt32
        public let isDeckB: Bool
        public let width: Int
        public let height: Int
        public let pixelFormat: MTLPixelFormat

        public init(
            family: JogSkinFamily,
            variantId: UInt32,
            isDeckB: Bool,
            width: Int,
            height: Int,
            pixelFormat: MTLPixelFormat
        ) {
            self.family = family
            self.variantId = variantId
            self.isDeckB = isDeckB
            self.width = width
            self.height = height
            self.pixelFormat = pixelFormat
        }
    }

    private let device: MTLDevice
    private let pipelineLibrary: JogPipelineLibrary
    private let deckSide: JogDeckSide
    private let lock = NSLock()

    private var cachedKey: BakeKey?
    private var cachedTexture: MTLTexture?
    private var memoryWarningObserver: NSObjectProtocol?

    public init(
        device: MTLDevice,
        pipelineLibrary: JogPipelineLibrary,
        deckSide: JogDeckSide,
        notificationCenter: NotificationCenter = .default
    ) {
        self.device = device
        self.pipelineLibrary = pipelineLibrary
        self.deckSide = deckSide

        self.memoryWarningObserver = notificationCenter.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.invalidate()
        }
    }

    deinit {
        if let observer = memoryWarningObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        invalidate()
    }

    /// Deterministically releases the cached `.private` GPU texture to prevent VRAM retention.
    public func invalidate() {
        lock.lock()
        cachedTexture = nil
        cachedKey = nil
        lock.unlock()
    }

    /// Returns the cached static GPU texture if `BakeKey` matches, or deterministically
    /// replaces it and encodes a single GPU bake pass into `commandBuffer` ahead of the dynamic pass.
    public func obtainBakedTexture(
        selection: JogSkinSelection,
        width: Int,
        height: Int,
        pixelFormat: MTLPixelFormat,
        uniformBuffer: MTLBuffer,
        commandBuffer: MTLCommandBuffer
    ) -> MTLTexture? {
        guard width > 0, height > 0 else { return nil }

        let key = BakeKey(
            family: selection.family,
            variantId: selection.variantId,
            isDeckB: deckSide == .deckB,
            width: width,
            height: height,
            pixelFormat: pixelFormat
        )

        lock.lock()
        if let existingKey = cachedKey, existingKey == key, let existingTex = cachedTexture {
            lock.unlock()
            return existingTex
        }
        // Deterministically drop the previous texture before allocating a new one so 500+ switches never accumulate VRAM.
        cachedTexture = nil
        cachedKey = nil
        lock.unlock()

        guard let bakePipeline = pipelineLibrary.bakePipelineState(
            for: selection.family,
            pixelFormat: pixelFormat
        ) else {
            return nil
        }

        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: pixelFormat,
            width: width,
            height: height,
            mipmapped: false
        )
        descriptor.storageMode = .private
        descriptor.usage = [.renderTarget, .shaderRead]

        guard let privateTexture = device.makeTexture(descriptor: descriptor) else {
            return nil
        }
        privateTexture.label = "ARTSS.StaticSkin.\(deckSide.label).\(selection.family.rawValue).v\(selection.variantId)"

        let renderPass = MTLRenderPassDescriptor()
        renderPass.depthAttachment = nil
        renderPass.stencilAttachment = nil
        renderPass.colorAttachments[0].texture = privateTexture
        renderPass.colorAttachments[0].loadAction = .clear
        renderPass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
        renderPass.colorAttachments[0].storeAction = .store

        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: renderPass) else {
            return nil
        }
        encoder.label = "ARTSS.StaticSkinBakePass.\(deckSide.label)"
        encoder.setRenderPipelineState(bakePipeline)
        encoder.setFragmentBuffer(uniformBuffer, offset: 0, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        lock.lock()
        cachedKey = key
        cachedTexture = privateTexture
        lock.unlock()

        return privateTexture
    }
}
