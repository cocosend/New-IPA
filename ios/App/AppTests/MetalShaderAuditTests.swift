import Metal
import XCTest
import simd
@testable import App

/// Stage 6 — Suite 2: Offscreen Apple Metal GPU audit covering pipeline compilation,
/// all 4 families + 7 MiniDisc neon colors, zero NaN/Inf, pure `#FFFFFF` corners,
/// wide-gamut Display P3 chromaticity, and EDR > 1.05 headroom lift.
final class MetalShaderAuditTests: XCTestCase {
    private let renderSize = 256

    // MARK: - 1. All 4 Dynamic + 4 Static Bake Pipelines Compile from App's default.metallib

    func testAllFourDynamicAndFourBakePipelinesCompileCleanly() throws {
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
        }

        var cases: [AuditCase] = [
            AuditCase(
                label: "SilkFlow.Crimson",
                deckSide: .deckA,
                selection: JogSkinSelection(family: .silkFlow, silkVariant: .silkCrimson),
                expectWideGamutP3: true,
                expectEDRLift: true
            ),
            AuditCase(
                label: "SilkFlow.Ultraviolet",
                deckSide: .deckB,
                selection: JogSkinSelection(family: .silkFlow, silkVariant: .silkUltraviolet),
                expectWideGamutP3: true,
                expectEDRLift: true
            ),
            AuditCase(
                label: "AutoCluster.EcoPro",
                deckSide: .deckA,
                selection: JogSkinSelection(family: .autoCluster, autoVariant: .autoEcoPro),
                expectWideGamutP3: true,
                expectEDRLift: true
            ),
            AuditCase(
                label: "AutoCluster.Sport",
                deckSide: .deckB,
                selection: JogSkinSelection(family: .autoCluster, autoVariant: .autoSport),
                expectWideGamutP3: true,
                expectEDRLift: true
            ),
            AuditCase(
                label: "MiniDiscObsidian",
                deckSide: .deckA,
                selection: JogSkinSelection(family: .miniDiscObsidian),
                expectWideGamutP3: false,
                expectEDRLift: false
            ),
        ]

        for neon in MiniDiscNeonColor.allCases {
            cases.append(
                AuditCase(
                    label: "MiniDiscNeon.\(neon.rawValue)",
                    deckSide: .deckA,
                    selection: JogSkinSelection(family: .miniDiscNeon, miniDiscColor: neon),
                    expectWideGamutP3: true,
                    expectEDRLift: true
                )
            )
        }

        XCTAssertEqual(cases.count, 12, "Must audit all 4 families including all 7 MiniDiscNeon colors")

        let bakerA = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckA)
        let bakerB = StaticSkinBaker(device: device, pipelineLibrary: pipelineLibrary, deckSide: .deckB)
        defer {
            bakerA.invalidate()
            bakerB.invalidate()
        }

        for auditCase in cases {
            let activeBaker = (auditCase.deckSide == .deckB) ? bakerB : bakerA
            // Pass A: SDR headroom = 1.0 (pure white exterior, zero NaN, Display P3 wide gamut)
            let sdrPixels = try renderAndReadback(
                selection: auditCase.selection,
                deckSide: auditCase.deckSide,
                edrHeadroom: 1.0,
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
                expectEDRLift: false
            )

            // Pass B: EDR headroom = 2.0 (verify emissive lift > 1.05 without blowing out disc)
            if auditCase.expectEDRLift {
                let edrPixels = try renderAndReadback(
                    selection: auditCase.selection,
                    deckSide: auditCase.deckSide,
                    edrHeadroom: 2.0,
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
                    expectEDRLift: true
                )
            }
        }
    }

    // MARK: - Offscreen GPU Render + Half-Float Readback

    private func renderAndReadback(
        selection: JogSkinSelection,
        deckSide: JogDeckSide,
        edrHeadroom: Float,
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
        encoder.setFragmentSamplerState(sampler, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()

        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()
        XCTAssertNil(commandBuffer.error, "GPU commandBuffer error: \(String(describing: commandBuffer.error))")

        let pixelCount = renderSize * renderSize
        var rawHalfs = [UInt16](repeating: 0, count: pixelCount * 4)
        let bytesPerRow = renderSize * 4 * MemoryLayout<UInt16>.stride
        offscreenTexture.getBytes(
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
        expectEDRLift: Bool
    ) {
        var interiorMinLuma: Float = .greatestFiniteMagnitude
        var interiorMaxLuma: Float = -.greatestFiniteMagnitude
        var interiorLumaSum: Double = 0.0
        var interiorCount = 0
        var wideGamutPixelCount = 0
        var edrPeakChannel: Float = 0.0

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
}
