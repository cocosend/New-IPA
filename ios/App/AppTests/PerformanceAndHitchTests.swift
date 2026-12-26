import Darwin.Mach
import Metal
import QuartzCore
import XCTest
import os.signpost
import simd
@testable import App

/// Stage 6 — Suite 4: Frame-pacing / hitch audit (`os_signpost` + `XCTOSSignpostMetric`)
/// and 500-cycle skin-switch GPU/VRAM memory leak stress test (`task_vm_info -> phys_footprint`).
final class PerformanceAndHitchTests: XCTestCase {
    private static let perfSubsystem = "com.artss.djcreator.perf"
    private static let perfCategory = "JogRender"
    private static let signpostName: StaticString = "DualDeckScratchAndSkinSwitch"

    private let renderSize = 256

    private func requireAppleGPUMetalRuntime() throws {
        #if targetEnvironment(simulator)
        throw XCTSkip("GPU performance audits require an Apple GPU architecture unavailable in iOS Simulator.")
        #endif
    }

    // MARK: - 1. Signpost & Hitch Ratio Verification (<= 5.0 ms/s)

    func testDualDeckScratchAndSkinSwitchMaintainsLowHitchRatio() throws {
        try requireAppleGPUMetalRuntime()
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice(), "Metal GPU device unavailable")
        let commandQueue = try XCTUnwrap(device.makeCommandQueue(), "Failed to create MTLCommandQueue")
        let appBundle = Bundle(for: MetalJogRenderer.self)
        let pipelineLibrary = JogPipelineLibrary(device: device, bundle: appBundle)
        let linearSampler = try makeLinearSampler(device: device)

        let targetA = try makeOffscreenTexture(device: device, size: renderSize)
        let targetB = try makeOffscreenTexture(device: device, size: renderSize)
        let uniformBufA = try XCTUnwrap(device.makeBuffer(length: MemoryLayout<JogFrameUniforms>.stride, options: .storageModeShared))
        let uniformBufB = try XCTUnwrap(device.makeBuffer(length: MemoryLayout<JogFrameUniforms>.stride, options: .storageModeShared))
        let waveBufA = try makeWaveformBuffer(device: device, phaseOffset: 0.0)
        let waveBufB = try makeWaveformBuffer(device: device, phaseOffset: 1.4)

        let bakerA = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckA)
        let bakerB = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckB)
        let placeholderCoverTex = try XCTUnwrap(
            DeckCoverTextureStore.makePlaceholderCoverTexture(device: device, commandQueue: commandQueue)
        )
        defer {
            bakerA.invalidate()
            bakerB.invalidate()
        }

        let physicsA = JogPhysicsEngine(initialPlaying: true)
        let physicsB = JogPhysicsEngine(initialPlaying: true)
        let skinCycle = Self.allReferenceSkins()
        let perfLog = OSLog(subsystem: Self.perfSubsystem, category: Self.perfCategory)

        // Warm up GPU pipelines and initial baked textures before measuring hitch ratio
        for warmIndex in 0..<4 {
            try autoreleasepool {
                try renderDualDeckFrame(
                    frameIndex: warmIndex,
                    selectionA: skinCycle[warmIndex % skinCycle.count],
                    selectionB: skinCycle[(warmIndex + 3) % skinCycle.count],
                    physicsA: physicsA,
                    physicsB: physicsB,
                    bakerA: bakerA,
                    bakerB: bakerB,
                    pipelineLibrary: pipelineLibrary,
                    commandQueue: commandQueue,
                    targetA: targetA,
                    targetB: targetB,
                    uniformBufA: uniformBufA,
                    uniformBufB: uniformBufB,
                    waveBufA: waveBufA,
                    waveBufB: waveBufB,
                    coverTexture: placeholderCoverTex,
                    sampler: linearSampler
                )
            }
        }

        // Part A: XCTOSSignpostMetric instrumentation (captures animation interval & hitch telemetry in Xcode)
        let signpostMetric = XCTOSSignpostMetric(
            subsystem: Self.perfSubsystem,
            category: Self.perfCategory,
            name: "DualDeckScratchAndSkinSwitch"
        )
        let measureOptions = XCTMeasureOptions()
        measureOptions.iterationCount = 3

        measure(metrics: [signpostMetric], options: measureOptions) {
            let spID = OSSignpostID(log: perfLog)
            os_signpost(.begin, log: perfLog, name: Self.signpostName, signpostID: spID)
            defer {
                os_signpost(.end, log: perfLog, name: Self.signpostName, signpostID: spID)
            }

            for frame in 0..<40 {
                autoreleasepool {
                    let selA = skinCycle[(frame / 10) % skinCycle.count]
                    let selB = skinCycle[((frame / 10) + 5) % skinCycle.count]
                    try? renderDualDeckFrame(
                        frameIndex: frame,
                        selectionA: selA,
                        selectionB: selB,
                        physicsA: physicsA,
                        physicsB: physicsB,
                        bakerA: bakerA,
                        bakerB: bakerB,
                        pipelineLibrary: pipelineLibrary,
                        commandQueue: commandQueue,
                        targetA: targetA,
                        targetB: targetB,
                        uniformBufA: uniformBufA,
                        uniformBufB: uniformBufB,
                        waveBufA: waveBufA,
                        waveBufB: waveBufB,
                        coverTexture: placeholderCoverTex,
                        sampler: linearSampler
                    )
                }
            }
        }

        // Part B: Deterministic programmatic hitch-ratio audit over 180 continuous dual-deck frames (3.0 s window)
        let frameBudgetSeconds: Double = 1.0 / 60.0 // 16.6667 ms budget
        var totalHitchSeconds: Double = 0.0
        var totalDurationSeconds: Double = 0.0
        var simulatedWallSeconds: Double = 0.0

        for frame in 0..<180 {
            let t0 = CACurrentMediaTime()
            try autoreleasepool {
                let selA = skinCycle[(frame / 30) % skinCycle.count]
                let selB = skinCycle[((frame / 30) + 6) % skinCycle.count]
                try renderDualDeckFrame(
                    frameIndex: frame,
                    selectionA: selA,
                    selectionB: selB,
                    physicsA: physicsA,
                    physicsB: physicsB,
                    bakerA: bakerA,
                    bakerB: bakerB,
                    pipelineLibrary: pipelineLibrary,
                    commandQueue: commandQueue,
                    targetA: targetA,
                    targetB: targetB,
                    uniformBufA: uniformBufA,
                    uniformBufB: uniformBufB,
                    waveBufA: waveBufA,
                    waveBufB: waveBufB,
                    coverTexture: placeholderCoverTex,
                    sampler: linearSampler
                )
            }
            let elapsed = CACurrentMediaTime() - t0
            totalDurationSeconds += elapsed
            simulatedWallSeconds += max(elapsed, frameBudgetSeconds)
            if elapsed > frameBudgetSeconds {
                totalHitchSeconds += (elapsed - frameBudgetSeconds)
            }
        }

        let hitchTimeRatioMsPerSec = (totalHitchSeconds * 1000.0) / max(simulatedWallSeconds, 1e-6)
        XCTAssertGreaterThan(totalDurationSeconds, 0.0, "Dual-deck GPU frames must execute real work")
        XCTAssertLessThanOrEqual(
            hitchTimeRatioMsPerSec,
            5.0,
            "Dual-deck scratch & skin-switch hitch ratio exceeded 5.0 ms/s (measured=\(String(format: "%.2f", hitchTimeRatioMsPerSec)) ms/s)"
        )
    }

    // MARK: - 2. 500-Cycle Skin-Switch Memory Stability (phys_footprint delta <= 24 MB)

    func test500SkinSwitchCyclesHaveZeroVRAMOrHeapLeak() throws {
        try requireAppleGPUMetalRuntime()
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice(), "Metal GPU device unavailable")
        let commandQueue = try XCTUnwrap(device.makeCommandQueue(), "Failed to create MTLCommandQueue")
        let appBundle = Bundle(for: MetalJogRenderer.self)
        let pipelineLibrary = JogPipelineLibrary(device: device, bundle: appBundle)
        let linearSampler = try makeLinearSampler(device: device)

        let targetA = try makeOffscreenTexture(device: device, size: renderSize)
        let targetB = try makeOffscreenTexture(device: device, size: renderSize)
        let uniformBufA = try XCTUnwrap(device.makeBuffer(length: MemoryLayout<JogFrameUniforms>.stride, options: .storageModeShared))
        let uniformBufB = try XCTUnwrap(device.makeBuffer(length: MemoryLayout<JogFrameUniforms>.stride, options: .storageModeShared))
        let waveBufA = try makeWaveformBuffer(device: device, phaseOffset: 0.0)
        let waveBufB = try makeWaveformBuffer(device: device, phaseOffset: 0.8)

        let bakerA = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckA)
        let bakerB = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckB)
        let placeholderCoverTex = try XCTUnwrap(
            DeckCoverTextureStore.makePlaceholderCoverTexture(device: device, commandQueue: commandQueue)
        )
        defer {
            bakerA.invalidate()
            bakerB.invalidate()
        }

        let physicsA = JogPhysicsEngine(initialPlaying: true)
        let physicsB = JogPhysicsEngine(initialPlaying: true)
        let skinCycle = Self.allReferenceSkins()

        // 20-cycle warmup so Metal PSO cache & autorelease pools reach steady state
        for i in 0..<20 {
            try autoreleasepool {
                try renderDualDeckFrame(
                    frameIndex: i,
                    selectionA: skinCycle[i % skinCycle.count],
                    selectionB: skinCycle[(i + 1) % skinCycle.count],
                    physicsA: physicsA,
                    physicsB: physicsB,
                    bakerA: bakerA,
                    bakerB: bakerB,
                    pipelineLibrary: pipelineLibrary,
                    commandQueue: commandQueue,
                    targetA: targetA,
                    targetB: targetB,
                    uniformBufA: uniformBufA,
                    uniformBufB: uniformBufB,
                    waveBufA: waveBufA,
                    waveBufB: waveBufB,
                    coverTexture: placeholderCoverTex,
                    sampler: linearSampler
                )
            }
        }

        let baselineFootprint = try XCTUnwrap(Self.currentPhysFootprintBytes(), "Unable to query Mach phys_footprint")

        // 500 consecutive skin-switch cycles across SilverCarbon, SilkFlow, 8 MiniDiscCollector & MiniDiscObsidian
        for cycle in 0..<500 {
            try autoreleasepool {
                let selA = skinCycle[cycle % skinCycle.count]
                let selB = skinCycle[(cycle + 5) % skinCycle.count]
                try renderDualDeckFrame(
                    frameIndex: cycle,
                    selectionA: selA,
                    selectionB: selB,
                    physicsA: physicsA,
                    physicsB: physicsB,
                    bakerA: bakerA,
                    bakerB: bakerB,
                    pipelineLibrary: pipelineLibrary,
                    commandQueue: commandQueue,
                    targetA: targetA,
                    targetB: targetB,
                    uniformBufA: uniformBufA,
                    uniformBufB: uniformBufB,
                    waveBufA: waveBufA,
                    waveBufB: waveBufB,
                    coverTexture: placeholderCoverTex,
                    sampler: linearSampler
                )
            }
        }

        let finalFootprint = try XCTUnwrap(Self.currentPhysFootprintBytes(), "Unable to query post-stress Mach phys_footprint")
        let maxAllowedDeltaBytes: Int64 = 24 * 1024 * 1024 // 24 MB ceiling
        let deltaBytes = Int64(finalFootprint) - Int64(baselineFootprint)

        XCTAssertLessThanOrEqual(
            deltaBytes,
            maxAllowedDeltaBytes,
            "Memory footprint grew by \(deltaBytes / (1024 * 1024)) MB across 500 skin switches (limit <= 24 MB)"
        )
    }

    // MARK: - Helpers

    private func renderDualDeckFrame(
        frameIndex: Int,
        selectionA: JogSkinSelection,
        selectionB: JogSkinSelection,
        physicsA: JogPhysicsEngine,
        physicsB: JogPhysicsEngine,
        bakerA: StaticSkinBaker,
        bakerB: StaticSkinBaker,
        pipelineLibrary: JogPipelineLibrary,
        commandQueue: MTLCommandQueue,
        targetA: MTLTexture,
        targetB: MTLTexture,
        uniformBufA: MTLBuffer,
        uniformBufB: MTLBuffer,
        waveBufA: MTLBuffer,
        waveBufB: MTLBuffer,
        coverTexture: MTLTexture,
        sampler: MTLSamplerState
    ) throws {
        let t = 1.0 + Double(frameIndex) * (1.0 / 60.0)
        if frameIndex % 10 == 0 {
            physicsA.beginTouch(zone: .vinylScratch, timestamp: t)
            physicsB.beginTouch(zone: .vinylScratch, timestamp: t)
        }
        let deltaA = (frameIndex % 2 == 0) ? 0.14 : -0.11
        let deltaB = (frameIndex % 3 == 0) ? -0.18 : 0.12
        physicsA.applyScratchDelta(dTheta: deltaA, dt: 1.0 / 60.0, timestamp: t)
        physicsB.applyScratchDelta(dTheta: deltaB, dt: 1.0 / 60.0, timestamp: t)
        if frameIndex % 10 == 8 {
            physicsA.endTouch(timestamp: t)
            physicsB.endTouch(timestamp: t)
        }
        let snapA = physicsA.step(toHostTime: t)
        let snapB = physicsB.step(toHostTime: t)

        let commandBuffer = try XCTUnwrap(commandQueue.makeCommandBuffer())

        try encodeSingleDeck(
            selection: selectionA,
            deckSide: .deckA,
            snapshot: snapA,
            timeSeconds: Float(t),
            baker: bakerA,
            pipelineLibrary: pipelineLibrary,
            commandBuffer: commandBuffer,
            target: targetA,
            uniformBuffer: uniformBufA,
            waveformBuffer: waveBufA,
            coverTexture: coverTexture,
            sampler: sampler
        )

        try encodeSingleDeck(
            selection: selectionB,
            deckSide: .deckB,
            snapshot: snapB,
            timeSeconds: Float(t),
            baker: bakerB,
            pipelineLibrary: pipelineLibrary,
            commandBuffer: commandBuffer,
            target: targetB,
            uniformBuffer: uniformBufB,
            waveformBuffer: waveBufB,
            coverTexture: coverTexture,
            sampler: sampler
        )

        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()
        XCTAssertNil(commandBuffer.error, "Metal command buffer failed during perf stress: \(String(describing: commandBuffer.error))")
    }

    private func encodeSingleDeck(
        selection: JogSkinSelection,
        deckSide: JogDeckSide,
        snapshot: JogPhysicsSnapshot,
        timeSeconds: Float,
        baker: StaticSkinBaker,
        pipelineLibrary: JogPipelineLibrary,
        commandBuffer: MTLCommandBuffer,
        target: MTLTexture,
        uniformBuffer: MTLBuffer,
        waveformBuffer: MTLBuffer,
        coverTexture: MTLTexture,
        sampler: MTLSamplerState
    ) throws {
        let palette = selection.palette
        var flags: JogRenderFlags = []
        if snapshot.isPlaying { flags.insert(.isPlaying) }
        if snapshot.isTouching { flags.insert(.isTouching) }
        if snapshot.isScratching { flags.insert(.isScratching) }
        if deckSide == .deckB { flags.insert(.isDeckB) }

        var uniforms = JogFrameUniforms(
            platterAngle: Float(snapshot.platterAngle),
            angularVelocity: Float(snapshot.angularVelocity),
            edrHeadroom: 1.5,
            audioEnergy: 0.72,
            pitchDelta: Float(snapshot.pitchDelta),
            beatPhase: timeSeconds.truncatingRemainder(dividingBy: 1.0),
            timeSeconds: timeSeconds,
            flags: flags.rawValue,
            skinFamilyId: selection.family.rawValue,
            skinVariantId: selection.variantId,
            viewportSize: SIMD2<Float>(Float(renderSize), Float(renderSize)),
            primaryColorP3: palette.primaryColorP3,
            secondaryColorP3: palette.secondaryColorP3,
            emissiveAccentP3: palette.emissiveAccentP3
        )
        memcpy(uniformBuffer.contents(), &uniforms, MemoryLayout<JogFrameUniforms>.stride)

        let bakedTex = try XCTUnwrap(
            baker.obtainBakedTexture(
                selection: selection,
                width: renderSize,
                height: renderSize,
                pixelFormat: .rgba16Float,
                uniformBuffer: uniformBuffer,
                commandBuffer: commandBuffer
            )
        )
        let dynamicPso = try XCTUnwrap(
            pipelineLibrary.pipelineState(for: selection.family, pixelFormat: .rgba16Float, sampleCount: 1)
        )

        let passDesc = MTLRenderPassDescriptor()
        passDesc.colorAttachments[0].texture = target
        passDesc.colorAttachments[0].loadAction = .clear
        passDesc.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
        passDesc.colorAttachments[0].storeAction = .store

        let encoder = try XCTUnwrap(commandBuffer.makeRenderCommandEncoder(descriptor: passDesc))
        encoder.setRenderPipelineState(dynamicPso)
        encoder.setFragmentBuffer(uniformBuffer, offset: 0, index: 0)
        encoder.setFragmentBuffer(waveformBuffer, offset: 0, index: 1)
        encoder.setFragmentTexture(bakedTex, index: 0)
        encoder.setFragmentTexture(coverTexture, index: 1)
        encoder.setFragmentSamplerState(sampler, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
    }

    private func makeOffscreenTexture(device: MTLDevice, size: Int) throws -> MTLTexture {
        let desc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba16Float,
            width: size,
            height: size,
            mipmapped: false
        )
        desc.storageMode = .private
        desc.usage = [.renderTarget]
        return try XCTUnwrap(device.makeTexture(descriptor: desc))
    }

    private func makeLinearSampler(device: MTLDevice) throws -> MTLSamplerState {
        let desc = MTLSamplerDescriptor()
        desc.minFilter = .linear
        desc.magFilter = .linear
        desc.mipFilter = .notMipmapped
        desc.sAddressMode = .clampToEdge
        desc.tAddressMode = .clampToEdge
        return try XCTUnwrap(device.makeSamplerState(descriptor: desc))
    }

    private func makeWaveformBuffer(device: MTLDevice, phaseOffset: Float) throws -> MTLBuffer {
        let buffer = try XCTUnwrap(device.makeBuffer(length: JogWaveformRing.byteSize, options: .storageModeShared))
        let ptr = buffer.contents().assumingMemoryBound(to: Float.self)
        for i in 0..<JogWaveformRing.sampleCount {
            ptr[i] = 0.25 + 0.65 * abs(sin(Float(i) * 0.22 + phaseOffset))
        }
        return buffer
    }

    private static func allReferenceSkins() -> [JogSkinSelection] {
        var skins: [JogSkinSelection] = [
            JogSkinSelection(family: .silverCarbon, silverCarbonVariant: .silverCarbonCyan),
            JogSkinSelection(family: .silverCarbon, silverCarbonVariant: .silverCarbonCrimson),
            JogSkinSelection(family: .silkFlow, silkVariant: .silkCrimson),
            JogSkinSelection(family: .silkFlow, silkVariant: .silkUltraviolet),
            JogSkinSelection(family: .miniDiscObsidian),
        ]
        for edition in MiniDiscCollectorEdition.allCases {
            skins.append(JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: edition))
        }
        return skins
    }

    /// Reads the process's real physical memory footprint (`task_vm_info.phys_footprint`) from Mach.
    private static func currentPhysFootprintBytes() -> UInt64? {
        var vmInfo = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let result: kern_return_t = withUnsafeMutablePointer(to: &vmInfo) { ptr in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), intPtr, &count)
            }
        }
        guard result == KERN_SUCCESS else {
            return nil
        }
        return vmInfo.phys_footprint
    }
}
