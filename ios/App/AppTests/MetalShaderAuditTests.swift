import Metal
import XCTest
import simd
@testable import App

/// Stage 6 — Suite 2: Offscreen Apple Metal GPU audit covering pipeline compilation,
/// all 4 families (2 SilverCarbon + 2 SilkFlow + 8 MiniDiscCollector + 1 MiniDiscObsidian),
/// zero NaN/Inf, pure `#FFFFFF` corners, wide-gamut Display P3 chromaticity,
/// strict monochrome neutrality on MiniDiscObsidian, and EDR > 1.05 headroom lift.
final class MetalShaderAuditTests: XCTestCase {
    private let renderSize = 256

    private func requireAppleGPUMetalRuntime() throws {
        #if targetEnvironment(simulator)
        throw XCTSkip("Metal shader pipeline audits require an Apple GPU architecture unavailable in iOS Simulator.")
        #endif
    }

    // MARK: - 1. All 4 Dynamic + 4 Static Bake Pipelines Compile from App's default.metallib

    func testAllFourDynamicAndFourBakePipelinesCompileCleanly() throws {
        try requireAppleGPUMetalRuntime()
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice(), "Metal GPU device unavailable")
        let appBundle = Bundle(for: MetalJogRenderer.self)
        let library = try device.makeDefaultLibrary(bundle: appBundle)
        XCTAssertNotNil(library.makeFunction(name: "jogFullscreenVertex"), "Missing jogFullscreenVertex in App default.metallib")

        let pipelineLibrary = JogPipelineLibrary(device: device, bundle: appBundle)
        for family in JogSkinCatalog.allFamilies {
            let bakePso = pipelineLibrary.bakePipelineState(for: family, pixelFormat: .rgba16Float)
            XCTAssertNotNil(bakePso, "Failed to compile static bake PSO for family \(family)")

            let dynamicPso = pipelineLibrary.pipelineState(for: family, pixelFormat: .rgba16Float, sampleCount: 1)
            XCTAssertNotNil(dynamicPso, "Failed to compile dynamic PSO for family \(family)")
        }
    }

    // MARK: - 2. Offscreen RGBA16Float Pixel Audit Across Every Reference Skin

    func testOffscreenRenderAllReferenceSkinsForZeroNaNPureWhiteCornersDisplayP3AndEDR() throws {
        try requireAppleGPUMetalRuntime()
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice(), "Metal GPU device unavailable")
        let commandQueue = try XCTUnwrap(device.makeCommandQueue(), "Failed to create MTLCommandQueue")
        let appBundle = Bundle(for: MetalJogRenderer.self)
        let pipelineLibrary = JogPipelineLibrary(device: device, bundle: appBundle)

        let samplerDesc = MTLSamplerDescriptor()
        samplerDesc.minFilter = .linear
        samplerDesc.magFilter = .linear
        samplerDesc.mipFilter = .notMipmapped
        samplerDesc.sAddressMode = .clampToEdge
        samplerDesc.tAddressMode = .clampToEdge
        let linearSampler = try XCTUnwrap(device.makeSamplerState(descriptor: samplerDesc))

        let colorDesc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba16Float,
            width: renderSize,
            height: renderSize,
            mipmapped: false
        )
        colorDesc.storageMode = .shared
        colorDesc.usage = [.renderTarget, .shaderRead]
        let offscreenTexture = try XCTUnwrap(device.makeTexture(descriptor: colorDesc))

        let uniformBuffer = try XCTUnwrap(device.makeBuffer(length: MemoryLayout<JogFrameUniforms>.stride, options: .storageModeShared))
        let waveformBuffer = try XCTUnwrap(device.makeBuffer(length: JogWaveformRing.byteSize, options: .storageModeShared))

        let wavePtr = waveformBuffer.contents().assumingMemoryBound(to: Float.self)
        for idx in 0..<JogWaveformRing.sampleCount {
            wavePtr[idx] = 0.35 + 0.55 * abs(sin(Float(idx) * 0.25))
        }

        struct AuditCase {
            let label: String
            let deckSide: JogDeckSide
            let selection: JogSkinSelection
            let expectWideGamutP3: Bool
            let expectEDRLift: Bool
            let expectStrictMonochrome: Bool
        }

        var cases: [AuditCase] = [
            AuditCase(
                label: "SilverCarbon.IceCyan",
                deckSide: .deckA,
                selection: JogSkinSelection(family: .silverCarbon, silverCarbonVariant: .silverCarbonCyan),
                expectWideGamutP3: true,
                expectEDRLift: true,
                expectStrictMonochrome: false
            ),
            AuditCase(
                label: "SilverCarbon.Crimson",
                deckSide: .deckB,
                selection: JogSkinSelection(family: .silverCarbon, silverCarbonVariant: .silverCarbonCrimson),
                expectWideGamutP3: true,
                expectEDRLift: true,
                expectStrictMonochrome: false
            ),
            AuditCase(
                label: "SilkFlow.Crimson",
                deckSide: .deckA,
                selection: JogSkinSelection(family: .silkFlow, silkVariant: .silkCrimson),
                expectWideGamutP3: true,
                expectEDRLift: true,
                expectStrictMonochrome: false
            ),
            AuditCase(
                label: "SilkFlow.Ultraviolet",
                deckSide: .deckB,
                selection: JogSkinSelection(family: .silkFlow, silkVariant: .silkUltraviolet),
                expectWideGamutP3: true,
                expectEDRLift: true,
                expectStrictMonochrome: false
            ),
            AuditCase(
                label: "MiniDiscObsidian",
                deckSide: .deckA,
                selection: JogSkinSelection(family: .miniDiscObsidian),
                expectWideGamutP3: false,
                expectEDRLift: false,
                expectStrictMonochrome: true
            ),
        ]

        let expectedCollectorEditions: [MiniDiscCollectorEdition] = [
            .crystalFrost,
            .goldPro,
            .deepCobalt,
            .ultraviolet74,
            .cyberCyan,
            .acidEmerald,
            .solarTangerine,
            .rubyCrimson,
        ]
        XCTAssertEqual(
            MiniDiscCollectorEdition.allCases,
            expectedCollectorEditions,
            "MiniDiscCollectorEdition must match the exact 8 Part 1 collector editions"
        )

        for edition in expectedCollectorEditions {
            cases.append(
                AuditCase(
                    label: "MiniDiscCollector.\(edition.rawValue)",
                    deckSide: .deckA,
                    selection: JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: edition),
                    expectWideGamutP3: true,
                    expectEDRLift: true,
                    expectStrictMonochrome: false
                )
            )
        }

        XCTAssertEqual(cases.count, 13, "Must audit all 4 families (2 SilverCarbon + 2 SilkFlow + 8 MiniDiscCollector + 1 MiniDiscObsidian)")

        let bakerA = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckA)
        let bakerB = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckB)
        let placeholderCoverTex = try XCTUnwrap(
            DeckCoverTextureStore.makePlaceholderCoverTexture(device: device, commandQueue: commandQueue),
            "Failed to allocate 1x1 .private placeholder cover texture"
        )
        defer {
            bakerA.invalidate()
            bakerB.invalidate()
        }

        for auditCase in cases {
            let activeBaker = (auditCase.deckSide == .deckB) ? bakerB : bakerA
            // Pass A: SDR headroom = 1.0 (pure white exterior, zero NaN, Display P3 wide gamut / monochrome)
            let sdrPixels = try renderAndReadback(
                selection: auditCase.selection,
                deckSide: auditCase.deckSide,
                edrHeadroom: 1.0,
                coverTexture: placeholderCoverTex,
                hasCustomCover: false,
                coverTintEnabled: false,
                baker: activeBaker,
                pipelineLibrary: pipelineLibrary,
                commandQueue: commandQueue,
                offscreenTexture: offscreenTexture,
                uniformBuffer: uniformBuffer,
                waveformBuffer: waveformBuffer,
                sampler: linearSampler
            )

            validatePixelBuffer(
                sdrPixels,
                label: "\(auditCase.label) [EDR=1.0]",
                expectWideGamutP3: auditCase.expectWideGamutP3,
                expectEDRLift: false,
                expectStrictMonochrome: auditCase.expectStrictMonochrome
            )

            // Pass B: EDR headroom = 2.0 (verify emissive lift > 1.05 without blowing out disc)
            if auditCase.expectEDRLift {
                let edrPixels = try renderAndReadback(
                    selection: auditCase.selection,
                    deckSide: auditCase.deckSide,
                    edrHeadroom: 2.0,
                    coverTexture: placeholderCoverTex,
                    hasCustomCover: false,
                    coverTintEnabled: false,
                    baker: activeBaker,
                    pipelineLibrary: pipelineLibrary,
                    commandQueue: commandQueue,
                    offscreenTexture: offscreenTexture,
                    uniformBuffer: uniformBuffer,
                    waveformBuffer: waveformBuffer,
                    sampler: linearSampler
                )

                validatePixelBuffer(
                    edrPixels,
                    label: "\(auditCase.label) [EDR=2.0]",
                    expectWideGamutP3: false,
                    expectEDRLift: true,
                    expectStrictMonochrome: false
                )
            }
        }
    }

    // MARK: - 3. Custom Deck Cover Rendering (Pure vs Tinted & All 4 Families)

    func testCustomDeckCoverRenderingPureAndTinted() throws {
        try requireAppleGPUMetalRuntime()
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice(), "Metal GPU device unavailable")
        let commandQueue = try XCTUnwrap(device.makeCommandQueue(), "Failed to create MTLCommandQueue")
        let appBundle = Bundle(for: MetalJogRenderer.self)
        let pipelineLibrary = JogPipelineLibrary(device: device, bundle: appBundle)

        let samplerDesc = MTLSamplerDescriptor()
        samplerDesc.minFilter = .linear
        samplerDesc.magFilter = .linear
        samplerDesc.mipFilter = .notMipmapped
        samplerDesc.sAddressMode = .clampToEdge
        samplerDesc.tAddressMode = .clampToEdge
        let linearSampler = try XCTUnwrap(device.makeSamplerState(descriptor: samplerDesc))

        let colorDesc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba16Float,
            width: renderSize,
            height: renderSize,
            mipmapped: false
        )
        colorDesc.storageMode = .shared
        colorDesc.usage = [.renderTarget, .shaderRead]
        let offscreenTexture = try XCTUnwrap(device.makeTexture(descriptor: colorDesc))

        let uniformBuffer = try XCTUnwrap(device.makeBuffer(length: MemoryLayout<JogFrameUniforms>.stride, options: .storageModeShared))
        let waveformBuffer = try XCTUnwrap(device.makeBuffer(length: JogWaveformRing.byteSize, options: .storageModeShared))
        let wavePtr = waveformBuffer.contents().assumingMemoryBound(to: Float.self)
        for idx in 0..<JogWaveformRing.sampleCount {
            wavePtr[idx] = 0.40 + 0.45 * abs(sin(Float(idx) * 0.22))
        }

        let placeholderTex = try XCTUnwrap(
            DeckCoverTextureStore.makePlaceholderCoverTexture(device: device, commandQueue: commandQueue)
        )
        let syntheticCoverA = try XCTUnwrap(
            DeckCoverTextureStore.makeSyntheticTestCoverTexture(device: device, deckSide: .deckA)
        )
        XCTAssertEqual(syntheticCoverA.storageMode, .private, "Synthetic cover must live in MTLStorageMode.private")
        XCTAssertEqual(syntheticCoverA.pixelFormat, .rgba8Unorm_srgb, "Cover texture must use .rgba8Unorm_srgb")
        XCTAssertEqual(syntheticCoverA.width, DeckCoverTextureStore.coverDimension)
        XCTAssertEqual(syntheticCoverA.height, DeckCoverTextureStore.coverDimension)

        let bakerA = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckA)
        defer { bakerA.invalidate() }

        let silverCyan = JogSkinSelection(family: .silverCarbon, silverCarbonVariant: .silverCarbonCyan)

        let noCoverPixels = try renderAndReadback(
            selection: silverCyan,
            deckSide: .deckA,
            edrHeadroom: 1.0,
            coverTexture: placeholderTex,
            hasCustomCover: false,
            coverTintEnabled: false,
            baker: bakerA,
            pipelineLibrary: pipelineLibrary,
            commandQueue: commandQueue,
            offscreenTexture: offscreenTexture,
            uniformBuffer: uniformBuffer,
            waveformBuffer: waveformBuffer,
            sampler: linearSampler
        )

        let pureCoverPixels = try renderAndReadback(
            selection: silverCyan,
            deckSide: .deckA,
            edrHeadroom: 1.0,
            coverTexture: syntheticCoverA,
            hasCustomCover: true,
            coverTintEnabled: false,
            baker: bakerA,
            pipelineLibrary: pipelineLibrary,
            commandQueue: commandQueue,
            offscreenTexture: offscreenTexture,
            uniformBuffer: uniformBuffer,
            waveformBuffer: waveformBuffer,
            sampler: linearSampler
        )

        let tintedCoverPixels = try renderAndReadback(
            selection: silverCyan,
            deckSide: .deckA,
            edrHeadroom: 1.0,
            coverTexture: syntheticCoverA,
            hasCustomCover: true,
            coverTintEnabled: true,
            baker: bakerA,
            pipelineLibrary: pipelineLibrary,
            commandQueue: commandQueue,
            offscreenTexture: offscreenTexture,
            uniformBuffer: uniformBuffer,
            waveformBuffer: waveformBuffer,
            sampler: linearSampler
        )

        let pureCoverEdrPixels = try renderAndReadback(
            selection: silverCyan,
            deckSide: .deckA,
            edrHeadroom: 2.0,
            coverTexture: syntheticCoverA,
            hasCustomCover: true,
            coverTintEnabled: false,
            baker: bakerA,
            pipelineLibrary: pipelineLibrary,
            commandQueue: commandQueue,
            offscreenTexture: offscreenTexture,
            uniformBuffer: uniformBuffer,
            waveformBuffer: waveformBuffer,
            sampler: linearSampler
        )

        let tintedCoverEdrPixels = try renderAndReadback(
            selection: silverCyan,
            deckSide: .deckA,
            edrHeadroom: 2.0,
            coverTexture: syntheticCoverA,
            hasCustomCover: true,
            coverTintEnabled: true,
            baker: bakerA,
            pipelineLibrary: pipelineLibrary,
            commandQueue: commandQueue,
            offscreenTexture: offscreenTexture,
            uniformBuffer: uniformBuffer,
            waveformBuffer: waveformBuffer,
            sampler: linearSampler
        )

        // Validate corners >= 0.995, zero NaN/Inf, Display P3 gamut & EDR > 1.05 lift on PURE & TINTED cover passes
        validatePixelBuffer(
            pureCoverPixels,
            label: "SilverCarbon.CustomCover.PURE [EDR=1.0]",
            expectWideGamutP3: true,
            expectEDRLift: false,
            expectStrictMonochrome: false
        )
        validatePixelBuffer(
            tintedCoverPixels,
            label: "SilverCarbon.CustomCover.TINTED [EDR=1.0]",
            expectWideGamutP3: true,
            expectEDRLift: false,
            expectStrictMonochrome: false
        )
        validatePixelBuffer(
            pureCoverEdrPixels,
            label: "SilverCarbon.CustomCover.PURE [EDR=2.0]",
            expectWideGamutP3: false,
            expectEDRLift: true,
            expectStrictMonochrome: false
        )
        validatePixelBuffer(
            tintedCoverEdrPixels,
            label: "SilverCarbon.CustomCover.TINTED [EDR=2.0]",
            expectWideGamutP3: false,
            expectEDRLift: true,
            expectStrictMonochrome: false
        )

        // Verify measurable pixel difference inside platter window: pure cover vs baseline, and tinted vs pure
        let center = Float(renderSize) * 0.5
        let minR = Float(renderSize) * 0.16
        let maxR = Float(renderSize) * 0.34
        var pureVsBaselineSum: Double = 0.0
        var tintedVsPureSum: Double = 0.0
        var pureVsBaselineMax: Float = 0.0
        var tintedVsPureMax: Float = 0.0
        var sampleCount = 0

        for y in 0..<renderSize {
            for x in 0..<renderSize {
                let rad = hypot(Float(x) - center, Float(y) - center)
                guard rad >= minR && rad <= maxR else { continue }
                let idx = y * renderSize + x
                let a = noCoverPixels[idx]
                let b = pureCoverPixels[idx]
                let c = tintedCoverPixels[idx]

                let diffBase = abs(b.x - a.x) + abs(b.y - a.y) + abs(b.z - a.z)
                let diffTint = abs(c.x - b.x) + abs(c.y - b.y) + abs(c.z - b.z)
                pureVsBaselineSum += Double(diffBase / 3.0)
                tintedVsPureSum += Double(diffTint / 3.0)
                pureVsBaselineMax = max(pureVsBaselineMax, diffBase / 3.0)
                tintedVsPureMax = max(tintedVsPureMax, diffTint / 3.0)
                sampleCount += 1
            }
        }

        let meanDiffBase = pureVsBaselineSum / Double(max(sampleCount, 1))
        let meanDiffTint = tintedVsPureSum / Double(max(sampleCount, 1))
        XCTAssertGreaterThan(meanDiffBase, 0.04, "Custom cover must visibly render inside jog platter (meanDiff=\(meanDiffBase))")
        XCTAssertGreaterThan(pureVsBaselineMax, 0.12, "Custom cover peak interior delta too low (\(pureVsBaselineMax))")
        XCTAssertGreaterThan(meanDiffTint, 0.008, "Tinted cover mode must apply measurable deck glass tint (meanDiff=\(meanDiffTint))")
        XCTAssertGreaterThan(tintedVsPureMax, 0.025, "Tinted cover peak delta too low (\(tintedVsPureMax))")

        // Verify all remaining 3 families render cleanly with custom cover active (0 NaN, #FFFFFF exterior)
        let otherFamilies: [JogSkinSelection] = [
            JogSkinSelection(family: .silkFlow, silkVariant: .silkCrimson),
            JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: .cyberCyan),
            JogSkinSelection(family: .miniDiscObsidian),
        ]
        for sel in otherFamilies {
            let coverPx = try renderAndReadback(
                selection: sel,
                deckSide: .deckA,
                edrHeadroom: 1.0,
                coverTexture: syntheticCoverA,
                hasCustomCover: true,
                coverTintEnabled: true,
                baker: bakerA,
                pipelineLibrary: pipelineLibrary,
                commandQueue: commandQueue,
                offscreenTexture: offscreenTexture,
                uniformBuffer: uniformBuffer,
                waveformBuffer: waveformBuffer,
                sampler: linearSampler
            )
            validatePixelBuffer(
                coverPx,
                label: "\(sel.displayName).CustomCover",
                expectWideGamutP3: false,
                expectEDRLift: false,
                expectStrictMonochrome: false
            )
        }
    }

    // MARK: - 4. Pixel-Exact Metal 4 vs Metal 3 Offscreen Parity (< 1e-3 FP16 Tolerance)

    func testMetal4AndMetal3OffscreenParity() throws {
        try requireAppleGPUMetalRuntime()
#if ARTSS_METAL4_SDK_AVAILABLE
        if #available(iOS 26.0, *) {
            try runMetal4AndMetal3OffscreenParityAudit()
        } else {
            throw XCTSkip("Metal 4 offscreen parity requires iOS 26.0+")
        }
#else
        throw XCTSkip("Metal 4 APIs are unavailable in this SDK")
#endif
    }

#if ARTSS_METAL4_SDK_AVAILABLE
    @available(iOS 26.0, *)
    private func runMetal4AndMetal3OffscreenParityAudit() throws {
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice(), "Metal GPU device unavailable")
        guard device.supportsFamily(.metal4) else {
            throw XCTSkip("Metal device does not support MTLGPUFamily.metal4")
        }

        let appBundle = Bundle(for: MetalJogRenderer.self)
        let pipelineLibrary = JogPipelineLibrary(device: device, bundle: appBundle)
        let metal4Backend = try XCTUnwrap(
            Metal4JogBackend(device: device, pipelineLibrary: pipelineLibrary, deckLabel: "ParityM4"),
            "Metal4JogBackend failed to initialize on Metal 4 capable device"
        )
        let metal3Backend = try XCTUnwrap(
            Metal3JogBackend(device: device, pipelineLibrary: pipelineLibrary, deckLabel: "ParityM3"),
            "Metal3JogBackend failed to initialize"
        )
        defer {
            metal4Backend.shutdown()
            metal3Backend.shutdown()
        }

        let samplerDesc = MTLSamplerDescriptor()
        samplerDesc.minFilter = .linear
        samplerDesc.magFilter = .linear
        samplerDesc.mipFilter = .notMipmapped
        samplerDesc.sAddressMode = .clampToEdge
        samplerDesc.tAddressMode = .clampToEdge
        let linearSampler = try XCTUnwrap(device.makeSamplerState(descriptor: samplerDesc))

        let targetDesc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba16Float,
            width: renderSize,
            height: renderSize,
            mipmapped: false
        )
        targetDesc.storageMode = .shared
        targetDesc.usage = [.renderTarget, .shaderRead]
        let targetM4 = try XCTUnwrap(device.makeTexture(descriptor: targetDesc))
        let targetM3 = try XCTUnwrap(device.makeTexture(descriptor: targetDesc))

        let uniformBuffer = try XCTUnwrap(
            device.makeBuffer(length: MemoryLayout<JogFrameUniforms>.stride, options: .storageModeShared)
        )
        let waveformBuffer = try XCTUnwrap(
            device.makeBuffer(length: JogWaveformRing.byteSize, options: .storageModeShared)
        )
        let wavePtr = waveformBuffer.contents().assumingMemoryBound(to: Float.self)
        for idx in 0..<JogWaveformRing.sampleCount {
            wavePtr[idx] = 0.35 + 0.55 * abs(sin(Float(idx) * 0.25))
        }

        let placeholderCoverTex = try XCTUnwrap(
            DeckCoverTextureStore.makePlaceholderCoverTexture(device: device),
            "Failed to create placeholder cover texture for parity audit"
        )
        let bakerM4 = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckA)
        let bakerM3 = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckA)
        defer {
            bakerM4.invalidate()
            bakerM3.invalidate()
        }

        let paritySelections: [JogSkinSelection] = [
            JogSkinSelection(family: .silverCarbon, silverCarbonVariant: .silverCarbonCyan),
            JogSkinSelection(family: .silkFlow, silkVariant: .silkCrimson),
            JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: .cyberCyan),
            JogSkinSelection(family: .miniDiscObsidian),
        ]

        let maxAllowedDiff: Float = 1e-3

        for (slotIndex, selection) in paritySelections.enumerated() {
            let palette = selection.palette
            let flags: JogRenderFlags = [.isPlaying]

            var uniforms = JogFrameUniforms(
                platterAngle: 0.72,
                angularVelocity: Float(JogPhysicsEngine.omega0),
                edrHeadroom: 1.0,
                audioEnergy: 0.85,
                pitchDelta: 0.04,
                beatPhase: 0.25,
                timeSeconds: 1.25,
                flags: flags.rawValue,
                skinFamilyId: selection.family.rawValue,
                skinVariantId: selection.variantId,
                viewportSize: SIMD2<Float>(Float(renderSize), Float(renderSize)),
                primaryColorP3: palette.primaryColorP3,
                secondaryColorP3: palette.secondaryColorP3,
                emissiveAccentP3: palette.emissiveAccentP3
            )
            memcpy(uniformBuffer.contents(), &uniforms, MemoryLayout<JogFrameUniforms>.stride)

            let bakeM4 = try XCTUnwrap(
                bakerM4.reserveBakedTexture(
                    selection: selection,
                    width: renderSize,
                    height: renderSize,
                    pixelFormat: .rgba16Float
                ),
                "Failed to reserve Metal 4 static bake texture for \(selection.displayName)"
            )
            let bakeM3 = try XCTUnwrap(
                bakerM3.reserveBakedTexture(
                    selection: selection,
                    width: renderSize,
                    height: renderSize,
                    pixelFormat: .rgba16Float
                ),
                "Failed to reserve Metal 3 static bake texture for \(selection.displayName)"
            )

            let packetM4 = JogRenderFramePacket(
                slotIndex: slotIndex,
                skinFamily: selection.family,
                pixelFormat: .rgba16Float,
                sampleCount: 1,
                uniformBuffer: uniformBuffer,
                waveformBuffer: waveformBuffer,
                bakedStaticTexture: bakeM4.texture,
                coverTexture: placeholderCoverTex,
                linearSampler: linearSampler,
                msaaTexture: nil,
                targetMinFrameDuration: 1.0 / 60.0,
                requiresStaticBake: bakeM4.requiresBake,
                staticBakeTarget: bakeM4.requiresBake ? bakeM4.texture : nil
            )
            let packetM3 = JogRenderFramePacket(
                slotIndex: slotIndex,
                skinFamily: selection.family,
                pixelFormat: .rgba16Float,
                sampleCount: 1,
                uniformBuffer: uniformBuffer,
                waveformBuffer: waveformBuffer,
                bakedStaticTexture: bakeM3.texture,
                coverTexture: placeholderCoverTex,
                linearSampler: linearSampler,
                msaaTexture: nil,
                targetMinFrameDuration: 1.0 / 60.0,
                requiresStaticBake: bakeM3.requiresBake,
                staticBakeTarget: bakeM3.requiresBake ? bakeM3.texture : nil
            )

            XCTAssertTrue(
                metal4Backend.renderOffscreen(targetTexture: targetM4, packet: packetM4),
                "Metal4JogBackend.renderOffscreen failed for \(selection.displayName)"
            )
            XCTAssertTrue(
                metal3Backend.renderOffscreen(targetTexture: targetM3, packet: packetM3),
                "Metal3JogBackend.renderOffscreen failed for \(selection.displayName)"
            )

            let pixelsM4 = readbackRGBA16Float(targetM4)
            let pixelsM3 = readbackRGBA16Float(targetM3)
            XCTAssertEqual(pixelsM4.count, pixelsM3.count)

            var maxAbsDiffRGB: Float = 0.0
            var worstCoord: (Int, Int) = (0, 0)
            for y in 0..<renderSize {
                for x in 0..<renderSize {
                    let idx = y * renderSize + x
                    let px4 = pixelsM4[idx]
                    let px3 = pixelsM3[idx]
                    XCTAssertTrue(
                        px4.x.isFinite && px4.y.isFinite && px4.z.isFinite && px4.w.isFinite,
                        "Metal 4 emitted NaN/Inf for \(selection.displayName) at (\(x),\(y)): \(px4)"
                    )
                    XCTAssertTrue(
                        px3.x.isFinite && px3.y.isFinite && px3.z.isFinite && px3.w.isFinite,
                        "Metal 3 emitted NaN/Inf for \(selection.displayName) at (\(x),\(y)): \(px3)"
                    )
                    let diffRGB = max(abs(px4.x - px3.x), max(abs(px4.y - px3.y), abs(px4.z - px3.z)))
                    if diffRGB > maxAbsDiffRGB {
                        maxAbsDiffRGB = diffRGB
                        worstCoord = (x, y)
                    }
                }
            }

            XCTAssertLessThan(
                maxAbsDiffRGB,
                maxAllowedDiff,
                "Metal 4 vs Metal 3 offscreen parity exceeded \(maxAllowedDiff) for \(selection.displayName): maxAbsDiffRGB=\(maxAbsDiffRGB) at \(worstCoord)"
            )
        }
    }
#endif

    // MARK: - Offscreen GPU Render + Half-Float Readback

    private func renderAndReadback(
        selection: JogSkinSelection,
        deckSide: JogDeckSide,
        edrHeadroom: Float,
        coverTexture: MTLTexture,
        hasCustomCover: Bool,
        coverTintEnabled: Bool,
        baker: StaticSkinBaker,
        pipelineLibrary: JogPipelineLibrary,
        commandQueue: MTLCommandQueue,
        offscreenTexture: MTLTexture,
        uniformBuffer: MTLBuffer,
        waveformBuffer: MTLBuffer,
        sampler: MTLSamplerState
    ) throws -> [SIMD4<Float>] {
        let palette = selection.palette
        var flags: JogRenderFlags = [.isPlaying]
        if deckSide == .deckB { flags.insert(.isDeckB) }
        if hasCustomCover { flags.insert(.hasCustomCover) }
        if coverTintEnabled { flags.insert(.coverTintEnabled) }

        var uniforms = JogFrameUniforms(
            platterAngle: 0.72,
            angularVelocity: Float(JogPhysicsEngine.omega0),
            edrHeadroom: edrHeadroom,
            audioEnergy: 0.85,
            pitchDelta: 0.04,
            beatPhase: 0.25,
            timeSeconds: 1.25,
            flags: flags.rawValue,
            skinFamilyId: selection.family.rawValue,
            skinVariantId: selection.variantId,
            viewportSize: SIMD2<Float>(Float(renderSize), Float(renderSize)),
            primaryColorP3: palette.primaryColorP3,
            secondaryColorP3: palette.secondaryColorP3,
            emissiveAccentP3: palette.emissiveAccentP3
        )
        memcpy(uniformBuffer.contents(), &uniforms, MemoryLayout<JogFrameUniforms>.stride)

        let dynamicPipeline = try XCTUnwrap(
            pipelineLibrary.pipelineState(for: selection.family, pixelFormat: .rgba16Float, sampleCount: 1)
        )
        let commandBuffer = try XCTUnwrap(commandQueue.makeCommandBuffer())

        // Pass 0: real StaticSkinBaker GPU bake into MTLStorageMode.private texture
        let staticTex = try XCTUnwrap(
            baker.obtainBakedTexture(
                selection: selection,
                width: renderSize,
                height: renderSize,
                pixelFormat: .rgba16Float,
                uniformBuffer: uniformBuffer,
                commandBuffer: commandBuffer
            ),
            "StaticSkinBaker failed to bake \(selection.displayName)"
        )

        // Pass 1: dynamic physical shader pass into rgba16Float offscreen target
        let passDesc = MTLRenderPassDescriptor()
        passDesc.colorAttachments[0].texture = offscreenTexture
        passDesc.colorAttachments[0].loadAction = .clear
        passDesc.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
        passDesc.colorAttachments[0].storeAction = .store

        let encoder = try XCTUnwrap(commandBuffer.makeRenderCommandEncoder(descriptor: passDesc))
        encoder.setRenderPipelineState(dynamicPipeline)
        encoder.setFragmentBuffer(uniformBuffer, offset: 0, index: 0)
        encoder.setFragmentBuffer(waveformBuffer, offset: 0, index: 1)
        encoder.setFragmentTexture(staticTex, index: 0)
        encoder.setFragmentTexture(coverTexture, index: 1)
        encoder.setFragmentSamplerState(sampler, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()
        XCTAssertNil(commandBuffer.error, "GPU commandBuffer error: \(String(describing: commandBuffer.error))")

        return readbackRGBA16Float(offscreenTexture)
    }

    private func readbackRGBA16Float(_ texture: MTLTexture) -> [SIMD4<Float>] {
        let pixelCount = renderSize * renderSize
        var rawHalfs = [UInt16](repeating: 0, count: pixelCount * 4)
        let bytesPerRow = renderSize * 4 * MemoryLayout<UInt16>.stride
        texture.getBytes(
            &rawHalfs,
            bytesPerRow: bytesPerRow,
            from: MTLRegionMake2D(0, 0, renderSize, renderSize),
            mipmapLevel: 0
        )

        var decoded = [SIMD4<Float>]()
        decoded.reserveCapacity(pixelCount)
        for i in 0..<pixelCount {
            let base = i * 4
            decoded.append(SIMD4<Float>(
                Self.halfBitsToFloat(rawHalfs[base]),
                Self.halfBitsToFloat(rawHalfs[base + 1]),
                Self.halfBitsToFloat(rawHalfs[base + 2]),
                Self.halfBitsToFloat(rawHalfs[base + 3])
            ))
        }
        return decoded
    }

    private func validatePixelBuffer(
        _ pixels: [SIMD4<Float>],
        label: String,
        expectWideGamutP3: Bool,
        expectEDRLift: Bool,
        expectStrictMonochrome: Bool
    ) {
        var interiorMinLuma: Float = .greatestFiniteMagnitude
        var interiorMaxLuma: Float = -.greatestFiniteMagnitude
        var interiorLumaSum: Double = 0.0
        var interiorCount = 0
        var wideGamutPixelCount = 0
        var edrPeakChannel: Float = 0.0
        var maxChromaDeviation: Float = 0.0

        let center = Float(renderSize) * 0.5
        let innerCheckRadius = Float(renderSize) * 0.38

        for y in 0..<renderSize {
            for x in 0..<renderSize {
                let px = pixels[y * renderSize + x]
                XCTAssertTrue(
                    px.x.isFinite && px.y.isFinite && px.z.isFinite && px.w.isFinite,
                    "NaN/Inf detected in \(label) at (\(x), \(y)): \(px)"
                )

                // Four 4x4 exterior corners must be strictly pure white #FFFFFF (>= 0.995)
                let inCornerX = (x < 4) || (x >= renderSize - 4)
                let inCornerY = (y < 4) || (y >= renderSize - 4)
                if inCornerX && inCornerY {
                    XCTAssertGreaterThanOrEqual(px.x, 0.995, "\(label) corner R < 0.995 at (\(x),\(y))")
                    XCTAssertGreaterThanOrEqual(px.y, 0.995, "\(label) corner G < 0.995 at (\(x),\(y))")
                    XCTAssertGreaterThanOrEqual(px.z, 0.995, "\(label) corner B < 0.995 at (\(x),\(y))")
                }

                let dx = Float(x) - center
                let dy = Float(y) - center
                if hypot(dx, dy) <= innerCheckRadius {
                    let luma = 0.22897 * px.x + 0.69174 * px.y + 0.07929 * px.z
                    interiorMinLuma = min(interiorMinLuma, luma)
                    interiorMaxLuma = max(interiorMaxLuma, luma)
                    interiorLumaSum += Double(luma)
                    interiorCount += 1

                    let chromaDelta = max(abs(px.x - px.y), max(abs(px.y - px.z), abs(px.x - px.z)))
                    if chromaDelta > maxChromaDeviation {
                        maxChromaDeviation = chromaDelta
                    }

                    let maxChan = max(px.x, max(px.y, px.z))
                    if maxChan > edrPeakChannel {
                        edrPeakChannel = maxChan
                    }

                    // Exact Linear Display P3 -> Linear sRGB 3x3 conversion matrix
                    let rSrgb =  1.2249401 * px.x - 0.2249401 * px.y + 0.0000000 * px.z
                    let gSrgb = -0.0420569 * px.x + 1.0420569 * px.y + 0.0000000 * px.z
                    let bSrgb = -0.0196376 * px.x - 0.0786361 * px.y + 1.0982737 * px.z
                    let minSrgb = min(rSrgb, min(gSrgb, bSrgb))
                    let maxSrgb = max(rSrgb, max(gSrgb, bSrgb))
                    if minSrgb < -0.005 || maxSrgb > 1.005 {
                        wideGamutPixelCount += 1
                    }
                }
            }
        }

        // Jog interior must exhibit real dynamic luminance range (not flat black or blown-out white)
        let interiorMeanLuma = interiorLumaSum / Double(max(interiorCount, 1))
        XCTAssertGreaterThan(interiorMaxLuma - interiorMinLuma, 0.12, "\(label) interior lacks visual contrast")
        XCTAssertGreaterThan(interiorMeanLuma, 0.015, "\(label) interior rendered flat black")
        XCTAssertLessThan(interiorMeanLuma, 0.96, "\(label) interior washed out to flat white")

        if expectStrictMonochrome {
            XCTAssertLessThan(
                maxChromaDeviation,
                0.02,
                "\(label) must remain strictly monochrome with zero rainbow dispersion (maxChroma=\(maxChromaDeviation))"
            )
        }

        if expectWideGamutP3 {
            XCTAssertGreaterThan(
                wideGamutPixelCount,
                0,
                "\(label) must emit genuine wide-gamut Display P3 pixels outside narrow sRGB triangle"
            )
        }

        if expectEDRLift {
            XCTAssertGreaterThan(
                edrPeakChannel,
                1.05,
                "\(label) failed to lift emissive accents above 1.05 at EDR headroom 2.0 (peak=\(edrPeakChannel))"
            )
        }
    }

    /// Cross-architecture IEEE-754 binary16 -> Float32 decoder.
    private static func halfBitsToFloat(_ bits: UInt16) -> Float {
        let sign = UInt32(bits & 0x8000) << 16
        let exp = Int((bits >> 10) & 0x1F)
        let mant = UInt32(bits & 0x03FF)

        if exp == 0 {
            if mant == 0 {
                return Float(bitPattern: sign)
            }
            var m = mant
            var e = -14
            while (m & 0x0400) == 0 {
                m <<= 1
                e -= 1
            }
            m &= 0x03FF
            let fExp = UInt32(e + 127) << 23
            return Float(bitPattern: sign | fExp | (m << 13))
        } else if exp == 31 {
            let fExp: UInt32 = 0xFF << 23
            return Float(bitPattern: sign | fExp | (mant << 13))
        } else {
            let fExp = UInt32(exp - 15 + 127) << 23
            return Float(bitPattern: sign | fExp | (mant << 13))
        }
    }

    func testOffscreenCachedVinylThumbnailsGenerateOffMainThread() {
        let exp = expectation(description: "Prewarm 14 vinyl thumbnails off main thread")
        VinylThumbnailCache.shared.prewarmAllThumbnails {
            exp.fulfill()
        }
        wait(for: [exp], timeout: 15.0)

        for skin in ArtssV4VinylSkinId.allCases {
            let thumb = VinylThumbnailCache.shared.cachedThumbnail(for: skin)
            XCTAssertNotNil(thumb, "Missing cached thumbnail for \(skin.rawValue)")
        }
    }
}
