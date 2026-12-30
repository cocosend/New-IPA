import Foundation
import Metal

/// Shared pipeline cache & `MTLBinaryArchive` manager reused across Deck A and Deck B.
/// Prewarms all 4 dynamic `JogSkinFamily` render pipeline states AND all 4 `StaticSkinBaker`
/// bake pipeline states off the main thread so switching jog families is O(1) with zero stutter.
public final class JogPipelineLibrary {
    private struct PipelineKey: Hashable {
        let family: JogSkinFamily
        let pixelFormat: MTLPixelFormat
        let sampleCount: Int
        let isBakePass: Bool
    }

    private static let sharedLock = NSLock()
    private static var sharedInstance: JogPipelineLibrary?

    public let device: MTLDevice
    private let library: MTLLibrary?
    private let binaryArchive: MTLBinaryArchive?
    private let binaryArchiveURL: URL?

    private let cacheLock = NSLock()
    private var pipelineCache: [PipelineKey: MTLRenderPipelineState] = [:]
    private var cachedMetal4Compiler: AnyObject?
    private let prewarmQueue = DispatchQueue(label: "com.artss.metal.jogPipelinePrewarm", qos: .utility)
    private var didStartPrewarm = false

    public static func shared(for device: MTLDevice) -> JogPipelineLibrary {
        sharedLock.lock()
        defer { sharedLock.unlock() }
        if let existing = sharedInstance, existing.device.registryID == device.registryID {
            return existing
        }
        let created = JogPipelineLibrary(device: device)
        sharedInstance = created
        return created
    }

    public init(device: MTLDevice, bundle: Bundle = Bundle(for: JogPipelineLibrary.self)) {
        self.device = device
        if let bundleLibrary = try? device.makeDefaultLibrary(bundle: bundle) {
            self.library = bundleLibrary
        } else {
            self.library = device.makeDefaultLibrary()
        }
        let archiveURL = Self.resolveBinaryArchiveURL()
        self.binaryArchiveURL = archiveURL
        self.binaryArchive = Self.openOrCreateBinaryArchive(device: device, url: archiveURL)
    }

    /// Starts background precompilation of the 4 active dynamic PSOs and 4 static-bake PSOs
    /// (thermal fallback formats compile lazily on demand to minimize launch RAM pressure).
    public func prewarmAllFamiliesInBackground() {
        cacheLock.lock()
        if didStartPrewarm {
            cacheLock.unlock()
            return
        }
        didStartPrewarm = true
        cacheLock.unlock()

        prewarmQueue.async { [weak self] in
            guard let self = self else { return }
            let primarySamples = self.resolvedSampleCount(requested: 4)
            let dynamicConfigs: [(MTLPixelFormat, Int)] = [
                (.rgba16Float, primarySamples)
            ]
            let bakeFormats: [MTLPixelFormat] = [.rgba16Float]

            var addedAnyToArchive = false
            for (format, samples) in dynamicConfigs {
                for family in JogSkinCatalog.allFamilies {
                    let result = self.compileAndCachePipeline(
                        family: family,
                        pixelFormat: format,
                        sampleCount: samples,
                        isBakePass: false,
                        registerInArchive: true
                    )
                    if result.addedToArchive {
                        addedAnyToArchive = true
                    }
                }
            }

            for format in bakeFormats {
                for family in JogSkinCatalog.allFamilies {
                    let result = self.compileAndCachePipeline(
                        family: family,
                        pixelFormat: format,
                        sampleCount: 1,
                        isBakePass: true,
                        registerInArchive: true
                    )
                    if result.addedToArchive {
                        addedAnyToArchive = true
                    }
                }
            }

            if addedAnyToArchive {
                self.persistBinaryArchive()
            }
        }
    }

    /// O(1) lookup for a prewarmed dynamic render PSO.
    public func pipelineState(
        for family: JogSkinFamily,
        pixelFormat: MTLPixelFormat,
        sampleCount: Int
    ) -> MTLRenderPipelineState? {
        let clampedSamples = resolvedSampleCount(requested: sampleCount)
        let key = PipelineKey(
            family: family,
            pixelFormat: pixelFormat,
            sampleCount: clampedSamples,
            isBakePass: false
        )

        cacheLock.lock()
        if let cached = pipelineCache[key] {
            cacheLock.unlock()
            return cached
        }
        cacheLock.unlock()

        return compileAndCachePipeline(
            family: family,
            pixelFormat: pixelFormat,
            sampleCount: clampedSamples,
            isBakePass: false,
            registerInArchive: false
        ).state
    }

    /// O(1) lookup for a prewarmed single-sample static-skin bake PSO.
    public func bakePipelineState(
        for family: JogSkinFamily,
        pixelFormat: MTLPixelFormat
    ) -> MTLRenderPipelineState? {
        let key = PipelineKey(
            family: family,
            pixelFormat: pixelFormat,
            sampleCount: 1,
            isBakePass: true
        )

        cacheLock.lock()
        if let cached = pipelineCache[key] {
            cacheLock.unlock()
            return cached
        }
        cacheLock.unlock()

        return compileAndCachePipeline(
            family: family,
            pixelFormat: pixelFormat,
            sampleCount: 1,
            isBakePass: true,
            registerInArchive: false
        ).state
    }

    public func resolvedSampleCount(requested: Int) -> Int {
        if requested >= 4 && device.supportsTextureSampleCount(4) {
            return 4
        }
        if requested >= 2 && device.supportsTextureSampleCount(2) {
            return 2
        }
        return 1
    }

    // MARK: - Private Compilation & Binary Archive Helpers

    private func compileAndCachePipeline(
        family: JogSkinFamily,
        pixelFormat: MTLPixelFormat,
        sampleCount: Int,
        isBakePass: Bool,
        registerInArchive: Bool
    ) -> (state: MTLRenderPipelineState?, addedToArchive: Bool) {
        let key = PipelineKey(
            family: family,
            pixelFormat: pixelFormat,
            sampleCount: sampleCount,
            isBakePass: isBakePass
        )
        cacheLock.lock()
        if let existing = pipelineCache[key] {
            cacheLock.unlock()
            return (existing, false)
        }
        cacheLock.unlock()

        let fragmentName = isBakePass ? family.metalBakeFunctionName : family.metalFragmentFunctionName
        guard let library = library,
              let vertexFn = library.makeFunction(name: "jogFullscreenVertex"),
              let fragmentFn = library.makeFunction(name: fragmentName) else {
            return (nil, false)
        }

        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.label = "ARTSS.Jog.\(fragmentName).\(sampleCount)x"
        descriptor.vertexFunction = vertexFn
        descriptor.fragmentFunction = fragmentFn
        descriptor.rasterSampleCount = sampleCount
        descriptor.colorAttachments[0].pixelFormat = pixelFormat
        descriptor.colorAttachments[0].isBlendingEnabled = false

        var addedToArchive = false
        if let archive = binaryArchive {
            if registerInArchive {
                do {
                    try archive.addRenderPipelineFunctions(descriptor: descriptor)
                    addedToArchive = true
                } catch {
                    // Fall back cleanly to standard runtime compilation when binary archive rejects descriptor.
                }
            }
            descriptor.binaryArchives = [archive]
        }

        let builtState: MTLRenderPipelineState?
        #if ARTSS_METAL4_SDK_AVAILABLE && !targetEnvironment(simulator)
        if #available(iOS 26.0, *),
           device.supportsFamily(.apple7),
           device.supportsFamily(.metal4),
           let metal4State = compileWithMetal4Compiler(
               library: library,
               fragmentName: fragmentName,
               pixelFormat: pixelFormat,
               sampleCount: sampleCount
           ) {
            builtState = metal4State
        } else {
            do {
                builtState = try device.makeRenderPipelineState(descriptor: descriptor)
            } catch {
                descriptor.binaryArchives = nil
                builtState = try? device.makeRenderPipelineState(descriptor: descriptor)
            }
        }
        #else
        do {
            builtState = try device.makeRenderPipelineState(descriptor: descriptor)
        } catch {
            descriptor.binaryArchives = nil
            builtState = try? device.makeRenderPipelineState(descriptor: descriptor)
        }
        #endif

        if let state = builtState {
            cacheLock.lock()
            pipelineCache[key] = state
            cacheLock.unlock()
        }
        return (builtState, addedToArchive)
    }

    #if ARTSS_METAL4_SDK_AVAILABLE && !targetEnvironment(simulator)
    @available(iOS 26.0, *)
    private func obtainMetal4Compiler() -> (any MTL4Compiler)? {
        cacheLock.lock()
        if let existing = cachedMetal4Compiler as? any MTL4Compiler {
            cacheLock.unlock()
            return existing
        }
        cacheLock.unlock()

        let compilerDescriptor = MTL4CompilerDescriptor()
        compilerDescriptor.label = "ARTSS.Metal4.JogPipelineCompiler"
        guard let created = try? device.makeCompiler(descriptor: compilerDescriptor) else {
            return nil
        }

        cacheLock.lock()
        if let existing = cachedMetal4Compiler as? any MTL4Compiler {
            cacheLock.unlock()
            return existing
        }
        cachedMetal4Compiler = created
        cacheLock.unlock()
        return created
    }

    @available(iOS 26.0, *)
    private func compileWithMetal4Compiler(
        library: MTLLibrary,
        fragmentName: String,
        pixelFormat: MTLPixelFormat,
        sampleCount: Int
    ) -> MTLRenderPipelineState? {
        guard let compiler = obtainMetal4Compiler() else {
            return nil
        }

        let vertexDescriptor = MTL4LibraryFunctionDescriptor()
        vertexDescriptor.library = library
        vertexDescriptor.name = "jogFullscreenVertex"

        let fragmentDescriptor = MTL4LibraryFunctionDescriptor()
        fragmentDescriptor.library = library
        fragmentDescriptor.name = fragmentName

        let pipelineDescriptor = MTL4RenderPipelineDescriptor()
        pipelineDescriptor.label = "ARTSS.M4.Jog.\(fragmentName).\(sampleCount)x"
        pipelineDescriptor.vertexFunctionDescriptor = vertexDescriptor
        pipelineDescriptor.fragmentFunctionDescriptor = fragmentDescriptor
        pipelineDescriptor.rasterSampleCount = sampleCount
        pipelineDescriptor.colorAttachments[0].pixelFormat = pixelFormat
        pipelineDescriptor.colorAttachments[0].blendingState = .disabled

        return try? compiler.makeRenderPipelineState(
            descriptor: pipelineDescriptor,
            dynamicLinkingDescriptor: nil,
            compilerTaskOptions: nil
        )
    }
    #endif

    private func persistBinaryArchive() {
        guard let archive = binaryArchive, let url = binaryArchiveURL else { return }
        do {
            let directory = url.deletingLastPathComponent()
            if !FileManager.default.fileExists(atPath: directory.path) {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            }
            try archive.serialize(to: url)
        } catch {
            // Serialization is a startup optimization; ignore disk errors safely.
        }
    }

    private static func resolveBinaryArchiveURL() -> URL? {
        guard let cachesDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        return cachesDir.appendingPathComponent("artss_jog_pipelines.metallib")
    }

    private static func openOrCreateBinaryArchive(device: MTLDevice, url: URL?) -> MTLBinaryArchive? {
        if let url = url, FileManager.default.fileExists(atPath: url.path) {
            let existingDesc = MTLBinaryArchiveDescriptor()
            existingDesc.url = url
            if let loaded = try? device.makeBinaryArchive(descriptor: existingDesc) {
                return loaded
            }
            try? FileManager.default.removeItem(at: url)
        }

        let freshDesc = MTLBinaryArchiveDescriptor()
        freshDesc.url = nil
        return try? device.makeBinaryArchive(descriptor: freshDesc)
    }
}
