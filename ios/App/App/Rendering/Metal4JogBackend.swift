#if ARTSS_METAL4_SDK_AVAILABLE
import Foundation
import Metal
import QuartzCore

/// Next-generation Apple Metal 4 rendering backend (`iOS 26.0+`, Apple GPU Family 7 / A14+):
/// - `MTL4CommandQueue` + reusable `MTL4CommandBuffer` + 3-slot `MTL4CommandAllocator` ring (0 per-frame command allocations at 120 Hz)
/// - 3-slot `MTL4ArgumentTable` ring for batch fragment binding (`buffer(0/1)`, `texture(0/1)`, `sampler(0)`)
/// - Explicit `MTLResidencySet` bound to queue (mutated ONLY when resource composition changes)
/// - Explicit cross-pass barrier between Pass 0 static skin bake and Pass 1 dynamic TBDR pass
/// - Strict Metal 4 presentation sequence: `endCommandBuffer()` -> `waitForDrawable` -> `commit` -> `signalDrawable` -> `signalEvent` -> `drawable.present()`
@available(iOS 26.0, *)
public final class Metal4JogBackend: JogRenderBackend, @unchecked Sendable {
    private static let ringSlotCount = 3

    public let kind: JogBackendKind = .metal4

    public let device: MTLDevice
    private let pipelineLibrary: JogPipelineLibrary
    private let deckLabel: String

    private let commandQueue: any MTL4CommandQueue
    private let commandBuffer: any MTL4CommandBuffer
    private let commandAllocators: [any MTL4CommandAllocator]
    private let argumentTables: [any MTL4ArgumentTable]
    private let bakeArgumentTables: [any MTL4ArgumentTable]
    private let dynamicPassDescriptors: [MTL4RenderPassDescriptor]
    private let bakePassDescriptors: [MTL4RenderPassDescriptor]
    private let residencySet: any MTLResidencySet
    private let offscreenResidencySet: any MTLResidencySet

    private let completionEvent: any MTLSharedEvent
    private let completionEventListener: MTLSharedEventListener
    private let completionQueue: DispatchQueue
    private var nextEventValue: UInt64 = 0

    private let residencyLock = NSLock()
    private var lastResidencySignature: [ObjectIdentifier] = []
    private var isShutDown: Bool = false

    public init?(
        device: MTLDevice,
        pipelineLibrary: JogPipelineLibrary,
        deckLabel: String = "Deck"
    ) {
        // Require Apple GPU Family 7+ (A14 Bionic / iPhone 12 Pro+) and Metal 4 runtime support.
        guard device.supportsFamily(.apple7), device.supportsFamily(.metal4) else {
            return nil
        }

        guard let queue = device.makeMTL4CommandQueue(),
              let cmdBuffer = device.makeCommandBuffer(),
              let sharedEvent = device.makeSharedEvent() else {
            return nil
        }
        cmdBuffer.label = "ARTSS.Metal4.JogCommandBuffer.\(deckLabel)"
        sharedEvent.label = "ARTSS.Metal4.JogCompletionEvent.\(deckLabel)"

        var allocators: [any MTL4CommandAllocator] = []
        allocators.reserveCapacity(Self.ringSlotCount)
        var tables: [any MTL4ArgumentTable] = []
        tables.reserveCapacity(Self.ringSlotCount)
        var bakeTables: [any MTL4ArgumentTable] = []
        bakeTables.reserveCapacity(Self.ringSlotCount)
        var dynamicPasses: [MTL4RenderPassDescriptor] = []
        dynamicPasses.reserveCapacity(Self.ringSlotCount)
        var bakePasses: [MTL4RenderPassDescriptor] = []
        bakePasses.reserveCapacity(Self.ringSlotCount)

        let tableDescriptor = MTL4ArgumentTableDescriptor()
        tableDescriptor.maxBufferBindCount = 2
        tableDescriptor.maxTextureBindCount = 2
        tableDescriptor.maxSamplerStateBindCount = 1

        let bakeTableDescriptor = MTL4ArgumentTableDescriptor()
        bakeTableDescriptor.maxBufferBindCount = 1
        bakeTableDescriptor.maxTextureBindCount = 0
        bakeTableDescriptor.maxSamplerStateBindCount = 0

        for _ in 0..<Self.ringSlotCount {
            guard let allocator = device.makeCommandAllocator(),
                  let argTable = try? device.makeArgumentTable(descriptor: tableDescriptor),
                  let bakeArgTable = try? device.makeArgumentTable(descriptor: bakeTableDescriptor) else {
                return nil
            }
            allocators.append(allocator)
            tables.append(argTable)
            bakeTables.append(bakeArgTable)

            let dynPass = MTL4RenderPassDescriptor()
            dynPass.depthAttachment = nil
            dynPass.stencilAttachment = nil
            dynPass.colorAttachments[0].loadAction = .clear
            dynPass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
            dynamicPasses.append(dynPass)

            let bPass = MTL4RenderPassDescriptor()
            bPass.depthAttachment = nil
            bPass.stencilAttachment = nil
            bPass.colorAttachments[0].loadAction = .clear
            bPass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
            bPass.colorAttachments[0].storeAction = .store
            bakePasses.append(bPass)
        }

        let residencyDesc = MTLResidencySetDescriptor()
        residencyDesc.label = "ARTSS.Metal4.JogResidency.\(deckLabel)"
        residencyDesc.initialCapacity = 16
        guard let mainResidency = try? device.makeResidencySet(descriptor: residencyDesc) else {
            return nil
        }

        let offscreenDesc = MTLResidencySetDescriptor()
        offscreenDesc.label = "ARTSS.Metal4.JogOffscreenResidency.\(deckLabel)"
        offscreenDesc.initialCapacity = 16
        guard let offscreenResidency = try? device.makeResidencySet(descriptor: offscreenDesc) else {
            return nil
        }

        queue.addResidencySets([mainResidency, offscreenResidency])

        let eventQueue = DispatchQueue(
            label: "com.artss.metal4.completion.\(deckLabel)",
            qos: .userInteractive
        )
        let listener = MTLSharedEventListener(dispatchQueue: eventQueue)

        self.device = device
        self.pipelineLibrary = pipelineLibrary
        self.deckLabel = deckLabel
        self.commandQueue = queue
        self.commandBuffer = cmdBuffer
        self.commandAllocators = allocators
        self.argumentTables = tables
        self.bakeArgumentTables = bakeTables
        self.dynamicPassDescriptors = dynamicPasses
        self.bakePassDescriptors = bakePasses
        self.residencySet = mainResidency
        self.offscreenResidencySet = offscreenResidency
        self.completionEvent = sharedEvent
        self.completionEventListener = listener
        self.completionQueue = eventQueue
    }

    deinit {
        shutdown()
    }

    // MARK: - Explicit Residency Management (Mutated Only on Resource Composition Change)

    public func updateResidency(textures: [MTLTexture], buffers: [MTLBuffer]) {
        residencyLock.lock()
        defer { residencyLock.unlock() }
        guard !isShutDown else { return }

        var signature: [ObjectIdentifier] = []
        signature.reserveCapacity(textures.count + buffers.count)
        for tex in textures {
            signature.append(ObjectIdentifier(tex as AnyObject))
        }
        for buf in buffers {
            signature.append(ObjectIdentifier(buf as AnyObject))
        }

        // Skip commit when the exact same allocations are already resident.
        if signature == lastResidencySignature {
            return
        }

        var allocations: [any MTLAllocation] = []
        allocations.reserveCapacity(textures.count + buffers.count)
        for tex in textures {
            allocations.append(tex)
        }
        for buf in buffers {
            allocations.append(buf)
        }

        residencySet.removeAllAllocations()
        if !allocations.isEmpty {
            residencySet.addAllocations(allocations)
        }
        residencySet.commit()
        lastResidencySignature = signature
    }

    // MARK: - On-Screen Metal 4 Frame Encoding & Presentation

    public func encodeAndPresentFrame(
        drawable: CAMetalDrawable,
        packet: JogRenderFramePacket,
        onCompleted: @escaping @Sendable () -> Void
    ) -> Bool {
        guard !isShutDown else { return false }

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

        let slot = ((packet.slotIndex % Self.ringSlotCount) + Self.ringSlotCount) % Self.ringSlotCount
        let allocator = commandAllocators[slot]
        let argTable = argumentTables[slot]
        let bakeArgTable = bakeArgumentTables[slot]

        // Zero per-frame command allocations: recycle the slot's MTL4CommandAllocator & MTL4CommandBuffer.
        allocator.reset()
        commandBuffer.beginCommandBuffer(allocator: allocator)

        // Pass 0 (cache miss only): static skin bake into MTLStorageMode.private texture.
        var didEncodeBakePass = false
        if packet.requiresStaticBake, let bakeTarget = packet.staticBakeTarget {
            guard encodeStaticBakePass(
                slot: slot,
                bakeTarget: bakeTarget,
                packet: packet,
                argTable: bakeArgTable
            ) else {
                commandBuffer.endCommandBuffer()
                return false
            }
            didEncodeBakePass = true
        }

        // Batch-bind Pass 1 resources into the slot's dedicated dynamic MTL4ArgumentTable.
        argTable.setAddress(packet.uniformBuffer.gpuAddress, index: 0)
        argTable.setAddress(packet.waveformBuffer.gpuAddress, index: 1)
        argTable.setTexture(packet.bakedStaticTexture.gpuResourceID, index: 0)
        argTable.setTexture(packet.coverTexture.gpuResourceID, index: 1)
        argTable.setSamplerState(packet.linearSampler.gpuResourceID, index: 0)

        // Pass 1 (TBDR single pass, zero descriptor allocation): .memoryless MSAA -> .multisampleResolve into drawable.texture.
        let renderPass = dynamicPassDescriptors[slot]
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
            renderPass.colorAttachments[0].resolveTexture = nil
            renderPass.colorAttachments[0].loadAction = .clear
            renderPass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
            renderPass.colorAttachments[0].storeAction = .store
        }

        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: renderPass) else {
            renderPass.colorAttachments[0].texture = nil
            renderPass.colorAttachments[0].resolveTexture = nil
            commandBuffer.endCommandBuffer()
            return false
        }
        encoder.label = "ARTSS.M4.JogDynamicPass.\(deckLabel)"

        // Explicit cross-pass barrier ensuring Pass 0 static bake fragment writes are visible to Pass 1 fragment reads.
        if didEncodeBakePass {
            encoder.barrier(
                afterQueueStages: .fragment,
                beforeStages: .fragment,
                visibilityOptions: [.device]
            )
        }

        encoder.setRenderPipelineState(dynamicPipeline)
        encoder.setArgumentTable(argTable, stages: .fragment)
        encoder.drawPrimitives(primitiveType: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        // Release transient drawable/MSAA references from the cached pass descriptor immediately after encoding.
        renderPass.colorAttachments[0].texture = nil
        renderPass.colorAttachments[0].resolveTexture = nil

        // Strict Metal 4 submission & explicit drawable synchronization order:
        // 1. endCommandBuffer -> 2. waitForDrawable -> 3. commit -> 4. signalDrawable -> 5. signalEvent -> 6. present
        commandBuffer.endCommandBuffer()

        nextEventValue &+= 1
        let signalValue = nextEventValue
        completionEvent.notify(completionEventListener, atValue: signalValue) { _, _ in
            onCompleted()
        }

        commandQueue.waitForDrawable(drawable)
        commandQueue.commit([commandBuffer])
        commandQueue.signalDrawable(drawable)
        commandQueue.signalEvent(completionEvent, value: signalValue)
        drawable.present()
        return true
    }

    // MARK: - Synchronous Offscreen Render Pass (Metal 4 vs Metal 3 Parity Verification)

    public func renderOffscreen(
        targetTexture: MTLTexture,
        packet: JogRenderFramePacket
    ) -> Bool {
        guard !isShutDown, targetTexture.width > 0, targetTexture.height > 0 else {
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

        // Ensure all offscreen pass resources + targetTexture are explicitly resident before GPU execution.
        residencyLock.lock()
        var offscreenAllocations: [any MTLAllocation] = [
            targetTexture,
            packet.uniformBuffer,
            packet.waveformBuffer,
            packet.bakedStaticTexture,
            packet.coverTexture,
        ]
        if let msaa = packet.msaaTexture {
            offscreenAllocations.append(msaa)
        }
        if let bakeTarget = packet.staticBakeTarget {
            offscreenAllocations.append(bakeTarget)
        }
        offscreenResidencySet.removeAllAllocations()
        offscreenResidencySet.addAllocations(offscreenAllocations)
        offscreenResidencySet.commit()
        residencyLock.unlock()

        let slot = ((packet.slotIndex % Self.ringSlotCount) + Self.ringSlotCount) % Self.ringSlotCount
        let allocator = commandAllocators[slot]
        let argTable = argumentTables[slot]
        let bakeArgTable = bakeArgumentTables[slot]

        allocator.reset()
        commandBuffer.beginCommandBuffer(allocator: allocator)

        var didEncodeBakePass = false
        if packet.requiresStaticBake, let bakeTarget = packet.staticBakeTarget {
            guard encodeStaticBakePass(
                slot: slot,
                bakeTarget: bakeTarget,
                packet: packet,
                argTable: bakeArgTable
            ) else {
                commandBuffer.endCommandBuffer()
                return false
            }
            didEncodeBakePass = true
        }

        argTable.setAddress(packet.uniformBuffer.gpuAddress, index: 0)
        argTable.setAddress(packet.waveformBuffer.gpuAddress, index: 1)
        argTable.setTexture(packet.bakedStaticTexture.gpuResourceID, index: 0)
        argTable.setTexture(packet.coverTexture.gpuResourceID, index: 1)
        argTable.setSamplerState(packet.linearSampler.gpuResourceID, index: 0)

        let renderPass = MTL4RenderPassDescriptor()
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
            commandBuffer.endCommandBuffer()
            return false
        }
        encoder.label = "ARTSS.M4.JogOffscreenPass.\(deckLabel)"

        if didEncodeBakePass {
            encoder.barrier(
                afterQueueStages: .fragment,
                beforeStages: .fragment,
                visibilityOptions: [.device]
            )
        }

        encoder.setRenderPipelineState(dynamicPipeline)
        encoder.setArgumentTable(argTable, stages: .fragment)
        encoder.drawPrimitives(primitiveType: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        commandBuffer.endCommandBuffer()

        let doneSemaphore = DispatchSemaphore(value: 0)
        nextEventValue &+= 1
        let signalValue = nextEventValue
        completionEvent.notify(completionEventListener, atValue: signalValue) { _, _ in
            doneSemaphore.signal()
        }

        commandQueue.commit([commandBuffer])
        commandQueue.signalEvent(completionEvent, value: signalValue)

        let completed = doneSemaphore.wait(timeout: .now() + .seconds(5)) == .success

        residencyLock.lock()
        offscreenResidencySet.removeAllAllocations()
        offscreenResidencySet.commit()
        residencyLock.unlock()

        return completed
    }

    // MARK: - Deterministic Shutdown

    public func shutdown() {
        residencyLock.lock()
        guard !isShutDown else {
            residencyLock.unlock()
            return
        }
        isShutDown = true
        residencySet.removeAllAllocations()
        residencySet.commit()
        offscreenResidencySet.removeAllAllocations()
        offscreenResidencySet.commit()
        lastResidencySignature.removeAll()
        residencyLock.unlock()

        for pass in dynamicPassDescriptors {
            pass.colorAttachments[0].texture = nil
            pass.colorAttachments[0].resolveTexture = nil
        }
        for pass in bakePassDescriptors {
            pass.colorAttachments[0].texture = nil
        }
        for allocator in commandAllocators {
            allocator.reset()
        }
    }

    // MARK: - Private Pass 0 Static Bake

    private func encodeStaticBakePass(
        slot: Int,
        bakeTarget: MTLTexture,
        packet: JogRenderFramePacket,
        argTable: any MTL4ArgumentTable
    ) -> Bool {
        guard let bakePipeline = pipelineLibrary.bakePipelineState(
            for: packet.skinFamily,
            pixelFormat: bakeTarget.pixelFormat
        ) else {
            return false
        }

        argTable.setAddress(packet.uniformBuffer.gpuAddress, index: 0)

        let bakePass = bakePassDescriptors[slot]
        bakePass.depthAttachment = nil
        bakePass.stencilAttachment = nil
        bakePass.colorAttachments[0].texture = bakeTarget
        bakePass.colorAttachments[0].loadAction = .clear
        bakePass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
        bakePass.colorAttachments[0].storeAction = .store

        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: bakePass) else {
            bakePass.colorAttachments[0].texture = nil
            return false
        }
        encoder.label = "ARTSS.M4.StaticSkinBakePass.\(deckLabel)"
        encoder.setRenderPipelineState(bakePipeline)
        encoder.setArgumentTable(argTable, stages: .fragment)
        encoder.drawPrimitives(primitiveType: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        bakePass.colorAttachments[0].texture = nil
        return true
    }
}
#endif
