import Foundation
import Metal
import QuartzCore

/// Universal Apple Metal 3 rendering backend (`MTLCommandQueue` + `MTLRenderCommandEncoder` + TBDR `.memoryless` MSAA).
/// Serves both as the baseline renderer on iOS 16–25 / pre-A14 GPUs and as an instant runtime fallback on iOS 26+.
public final class Metal3JogBackend: JogRenderBackend {
    public let kind: JogBackendKind = .metal3

    public let device: MTLDevice
    private let commandQueue: MTLCommandQueue
    private let pipelineLibrary: JogPipelineLibrary
    private let deckLabel: String

    public init?(
        device: MTLDevice,
        pipelineLibrary: JogPipelineLibrary,
        deckLabel: String = "Deck"
    ) {
        guard let queue = device.makeCommandQueue() else {
            return nil
        }
        queue.label = "ARTSS.Metal3.JogQueue.\(deckLabel)"
        self.device = device
        self.commandQueue = queue
        self.pipelineLibrary = pipelineLibrary
        self.deckLabel = deckLabel
    }

    /// Metal 3 tracks resource residency implicitly per command buffer; explicit residency sets are a no-op here.
    public func updateResidency(textures: [MTLTexture], buffers: [MTLBuffer]) {
        _ = textures
        _ = buffers
    }

    public func encodeAndPresentFrame(
        drawable: CAMetalDrawable,
        packet: JogRenderFramePacket,
        onCompleted: @escaping @Sendable () -> Void
    ) -> Bool {
        let targetTexture = drawable.texture
        guard targetTexture.width > 0, targetTexture.height > 0 else {
            return false
        }

        let resolvedSamples = packet.msaaTexture != nil
            ? pipelineLibrary.resolvedSampleCount(requested: packet.sampleCount)
            : 1

        guard let dynamicPipeline = pipelineLibrary.pipelineState(
            for: packet.skinFamily,
            pixelFormat: packet.pixelFormat,
            sampleCount: resolvedSamples
        ) else {
            return false
        }

        guard let commandBuffer = commandQueue.makeCommandBuffer() else {
            return false
        }
        commandBuffer.label = "ARTSS.M3.JogFrame.\(deckLabel).Slot\(packet.slotIndex)"

        // Pass 0 (cache miss only): bake static skin geometry into MTLStorageMode.private texture.
        if packet.requiresStaticBake, let bakeTarget = packet.staticBakeTarget {
            guard encodeStaticBakePass(
                commandBuffer: commandBuffer,
                bakeTarget: bakeTarget,
                packet: packet
            ) else {
                return false
            }
        }

        // Pass 1 (TBDR single pass): .memoryless MSAA -> .multisampleResolve into drawable.texture.
        let renderPass = MTLRenderPassDescriptor()
        renderPass.depthAttachment = nil
        renderPass.stencilAttachment = nil
        if let msaa = packet.msaaTexture {
            renderPass.colorAttachments[0].texture = msaa
            renderPass.colorAttachments[0].resolveTexture = targetTexture
            renderPass.colorAttachments[0].loadAction = .clear
            renderPass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
            renderPass.colorAttachments[0].storeAction = .multisampleResolve
        } else {
            renderPass.colorAttachments[0].texture = targetTexture
            renderPass.colorAttachments[0].loadAction = .clear
            renderPass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
            renderPass.colorAttachments[0].storeAction = .store
        }

        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: renderPass) else {
            return false
        }
        encoder.label = "ARTSS.M3.JogDynamicPass.\(deckLabel)"
        encoder.setRenderPipelineState(dynamicPipeline)
        encoder.setFragmentBuffer(packet.uniformBuffer, offset: 0, index: 0)
        encoder.setFragmentBuffer(packet.waveformBuffer, offset: 0, index: 1)
        encoder.setFragmentTexture(packet.bakedStaticTexture, index: 0)
        encoder.setFragmentTexture(packet.coverTexture, index: 1)
        encoder.setFragmentSamplerState(packet.linearSampler, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.addCompletedHandler { _ in
            onCompleted()
        }
        if packet.targetPresentationTimestamp.isFinite, packet.targetPresentationTimestamp > 0 {
            commandBuffer.present(drawable, atTime: packet.targetPresentationTimestamp)
        } else {
            commandBuffer.present(drawable)
        }
        commandBuffer.commit()
        return true
    }

    public func renderOffscreen(
        targetTexture: MTLTexture,
        packet: JogRenderFramePacket
    ) -> Bool {
        guard targetTexture.width > 0, targetTexture.height > 0 else {
            return false
        }

        let resolvedSamples = packet.msaaTexture != nil
            ? pipelineLibrary.resolvedSampleCount(requested: packet.sampleCount)
            : 1

        guard let dynamicPipeline = pipelineLibrary.pipelineState(
            for: packet.skinFamily,
            pixelFormat: targetTexture.pixelFormat,
            sampleCount: resolvedSamples
        ) else {
            return false
        }

        guard let commandBuffer = commandQueue.makeCommandBuffer() else {
            return false
        }
        commandBuffer.label = "ARTSS.M3.JogOffscreen.\(deckLabel)"

        if packet.requiresStaticBake, let bakeTarget = packet.staticBakeTarget {
            guard encodeStaticBakePass(
                commandBuffer: commandBuffer,
                bakeTarget: bakeTarget,
                packet: packet
            ) else {
                return false
            }
        }

        let renderPass = MTLRenderPassDescriptor()
        renderPass.depthAttachment = nil
        renderPass.stencilAttachment = nil
        if let msaa = packet.msaaTexture {
            renderPass.colorAttachments[0].texture = msaa
            renderPass.colorAttachments[0].resolveTexture = targetTexture
            renderPass.colorAttachments[0].loadAction = .clear
            renderPass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
            renderPass.colorAttachments[0].storeAction = .multisampleResolve
        } else {
            renderPass.colorAttachments[0].texture = targetTexture
            renderPass.colorAttachments[0].loadAction = .clear
            renderPass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
            renderPass.colorAttachments[0].storeAction = .store
        }

        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: renderPass) else {
            return false
        }
        encoder.label = "ARTSS.M3.JogOffscreenPass.\(deckLabel)"
        encoder.setRenderPipelineState(dynamicPipeline)
        encoder.setFragmentBuffer(packet.uniformBuffer, offset: 0, index: 0)
        encoder.setFragmentBuffer(packet.waveformBuffer, offset: 0, index: 1)
        encoder.setFragmentTexture(packet.bakedStaticTexture, index: 0)
        encoder.setFragmentTexture(packet.coverTexture, index: 1)
        encoder.setFragmentSamplerState(packet.linearSampler, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()
        return commandBuffer.status == .completed
    }

    public func shutdown() {
        // MTLCommandQueue releases deterministically on ARC deallocation once in-flight semaphore drains.
    }

    // MARK: - Private Pass 0 Static Bake

    private func encodeStaticBakePass(
        commandBuffer: MTLCommandBuffer,
        bakeTarget: MTLTexture,
        packet: JogRenderFramePacket
    ) -> Bool {
        guard let bakePipeline = pipelineLibrary.bakePipelineState(
            for: packet.skinFamily,
            pixelFormat: bakeTarget.pixelFormat
        ) else {
            return false
        }

        let bakePass = MTLRenderPassDescriptor()
        bakePass.depthAttachment = nil
        bakePass.stencilAttachment = nil
        bakePass.colorAttachments[0].texture = bakeTarget
        bakePass.colorAttachments[0].loadAction = .clear
        bakePass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
        bakePass.colorAttachments[0].storeAction = .store

        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: bakePass) else {
            return false
        }
        encoder.label = "ARTSS.M3.StaticSkinBakePass.\(deckLabel)"
        encoder.setRenderPipelineState(bakePipeline)
        encoder.setFragmentBuffer(packet.uniformBuffer, offset: 0, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        return true
    }
}
