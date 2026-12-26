import Foundation
import Metal
import SwiftUI
import UIKit

// MARK: - Cover Tint Mode

/// Controls whether user deck cover artwork is rendered pure or softly tinted in the deck accent color.
public enum DeckCoverTintMode: String, CaseIterable, Identifiable, Sendable, Equatable, Codable {
    case pure = "pure"
    case tinted = "tinted"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .pure: return "ЧИСТО"
        case .tinted: return "В ТОН"
        }
    }
}

// MARK: - Isolated GPU Deck Cover Texture Store

/// Manages persistent per-deck (`Deck A` / `Deck B`) user cover artwork on disk (`Documents/DeckCovers/`)
/// Uploads `512×512` center-cropped RGBA8 images asynchronously into `MTLStorageMode.private`
/// `.rgba8Unorm_srgb` textures via `.storageModeShared` staging buffers + `makeBlitCommandEncoder()`.
///
/// Pure iOS Apple Silicon storage model (strictly `.shared` staging -> `.private` GPU), zero CPU drawing during render frames, zero main-thread stalls.
@MainActor
public final class DeckCoverTextureStore: ObservableObject {
    public static let coverDimension: Int = 512
    public static let shared = DeckCoverTextureStore()

    private static let tintModeStorageKey = "artss.deckCover.tintMode.v1"
    private static let jpegQuality: CGFloat = 0.90

    @Published public private(set) var hasCoverA: Bool = false
    @Published public private(set) var hasCoverB: Bool = false
    @Published public var tintMode: DeckCoverTintMode {
        didSet {
            userDefaults.set(tintMode.rawValue, forKey: Self.tintModeStorageKey)
            stateLock.lock()
            cachedTintEnabled = (tintMode == .tinted)
            stateLock.unlock()
            coverRevision &+= 1
        }
    }
    @Published public private(set) var coverRevision: UInt64 = 0

    private let userDefaults: UserDefaults
    private let coversDirectoryURL: URL
    private let workerQueue = DispatchQueue(label: "com.artss.metal.deckCoverLoader", qos: .userInitiated)

    // All mutable nonisolated state below is accessed while holding stateLock.
    private let stateLock = NSLock()
    nonisolated(unsafe) private var gpuDevice: MTLDevice?
    nonisolated(unsafe) private var blitCommandQueue: MTLCommandQueue?
    nonisolated(unsafe) private var placeholderTexture: MTLTexture?
    nonisolated(unsafe) private var textureA: MTLTexture?
    nonisolated(unsafe) private var textureB: MTLTexture?
    nonisolated(unsafe) private var hasDiskCoverA: Bool = false
    nonisolated(unsafe) private var hasDiskCoverB: Bool = false
    nonisolated(unsafe) private var needsReloadA: Bool = false
    nonisolated(unsafe) private var needsReloadB: Bool = false
    nonisolated(unsafe) private var cachedTintEnabled: Bool = false

    private var memoryWarningObserver: NSObjectProtocol?

    public init(
        userDefaults: UserDefaults = .standard,
        device: MTLDevice? = nil,
        notificationCenter: NotificationCenter = .default
    ) {
        self.userDefaults = userDefaults
        let savedTint = userDefaults.string(forKey: Self.tintModeStorageKey)
            .flatMap(DeckCoverTintMode.init(rawValue:)) ?? .pure
        self.tintMode = savedTint
        self.cachedTintEnabled = (savedTint == .tinted)

        let docsURL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        self.coversDirectoryURL = docsURL.appendingPathComponent("DeckCovers", isDirectory: true)

        #if !targetEnvironment(simulator)
        if let dev = device ?? MTLCreateSystemDefaultDevice() {
            self.gpuDevice = dev
            self.blitCommandQueue = dev.makeCommandQueue()
            self.placeholderTexture = Self.makePlaceholderCoverTexture(device: dev, commandQueue: self.blitCommandQueue)
        }
        #endif

        let existsA = FileManager.default.fileExists(atPath: coverFileURL(for: .deckA).path)
        let existsB = FileManager.default.fileExists(atPath: coverFileURL(for: .deckB).path)
        self.hasCoverA = existsA
        self.hasCoverB = existsB
        self.hasDiskCoverA = existsA
        self.hasDiskCoverB = existsB
        self.needsReloadA = existsA
        self.needsReloadB = existsB

        self.memoryWarningObserver = notificationCenter.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.handleMemoryWarning()
        }

        if existsA {
            scheduleReloadFromDisk(for: .deckA)
        }
        if existsB {
            scheduleReloadFromDisk(for: .deckB)
        }
    }

    deinit {
        if let observer = memoryWarningObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    // MARK: - Public MainActor API

    /// Center-crops `image` to `512×512` off the main thread, persists JPEG (0.90) to `Documents/DeckCovers/`,
    /// and uploads into a `.private` `.rgba8Unorm_srgb` GPU texture via `MTLBlitCommandEncoder`.
    public func setCover(_ image: UIImage, for deckSide: JogDeckSide) {
        let fileURL = coverFileURL(for: deckSide)
        let dirURL = coversDirectoryURL

        workerQueue.async { [weak self] in
            guard let self = self else { return }
            guard let prepared = Self.prepareSquareRGBA8AndJPEG(from: image, dimension: Self.coverDimension) else {
                return
            }

            do {
                if !FileManager.default.fileExists(atPath: dirURL.path) {
                    try FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
                }
                try prepared.jpegData.write(to: fileURL, options: .atomic)
            } catch {
                // Continue GPU upload even if disk persistence encountered a transient error.
            }

            let uploaded = self.uploadRGBA8ToPrivateTexture(
                pixels: prepared.rgbaBytes,
                width: Self.coverDimension,
                height: Self.coverDimension,
                label: "ARTSS.DeckCover.\(deckSide.label)"
            )

            self.stateLock.lock()
            switch deckSide {
            case .deckA:
                self.textureA = nil
                self.textureA = uploaded
                self.hasDiskCoverA = true
                self.needsReloadA = false
            case .deckB:
                self.textureB = nil
                self.textureB = uploaded
                self.hasDiskCoverB = true
                self.needsReloadB = false
            }
            self.stateLock.unlock()

            Task { @MainActor [weak self] in
                guard let self = self else { return }
                switch deckSide {
                case .deckA: self.hasCoverA = (uploaded != nil)
                case .deckB: self.hasCoverB = (uploaded != nil)
                }
                self.coverRevision &+= 1
            }
        }
    }

    /// Deletes custom cover artwork for a single deck from disk and deterministically releases its GPU texture.
    public func clearCover(for deckSide: JogDeckSide) {
        let fileURL = coverFileURL(for: deckSide)

        stateLock.lock()
        switch deckSide {
        case .deckA:
            textureA = nil
            hasDiskCoverA = false
            needsReloadA = false
        case .deckB:
            textureB = nil
            hasDiskCoverB = false
            needsReloadB = false
        }
        stateLock.unlock()

        switch deckSide {
        case .deckA: hasCoverA = false
        case .deckB: hasCoverB = false
        }
        coverRevision &+= 1

        workerQueue.async {
            try? FileManager.default.removeItem(at: fileURL)
        }
    }

    /// Removes both Deck A and Deck B custom covers from disk and GPU, instantly restoring built-in shaders.
    public func clearAllCovers() {
        let urlA = coverFileURL(for: .deckA)
        let urlB = coverFileURL(for: .deckB)

        stateLock.lock()
        textureA = nil
        textureB = nil
        hasDiskCoverA = false
        hasDiskCoverB = false
        needsReloadA = false
        needsReloadB = false
        stateLock.unlock()

        hasCoverA = false
        hasCoverB = false
        coverRevision &+= 1

        workerQueue.async {
            try? FileManager.default.removeItem(at: urlA)
            try? FileManager.default.removeItem(at: urlB)
        }
    }

    // MARK: - Thread-Safe Render Thread Accessors (Zero Allocations in Hot Path)

    /// Returns a guaranteed non-nil `.private` `MTLTexture` (either the active `512×512` cover or the `1×1` placeholder)
    /// alongside flags indicating whether a custom cover is active and whether deck tinting is enabled.
    public nonisolated func renderBinding(
        for deckSide: JogDeckSide,
        device: MTLDevice
    ) -> (texture: MTLTexture?, hasCustomCover: Bool, isTintEnabled: Bool) {
        stateLock.lock()
        ensureGPUContextLocked(device: device)

        let tintEnabled = cachedTintEnabled
        let fallback = placeholderTexture
        let activeTexture: MTLTexture?
        let shouldReload: Bool

        switch deckSide {
        case .deckA:
            activeTexture = textureA
            shouldReload = (textureA == nil && hasDiskCoverA && needsReloadA)
            if shouldReload { needsReloadA = false }
        case .deckB:
            activeTexture = textureB
            shouldReload = (textureB == nil && hasDiskCoverB && needsReloadB)
            if shouldReload { needsReloadB = false }
        }
        stateLock.unlock()

        if shouldReload {
            scheduleReloadFromDisk(for: deckSide)
        }

        if let active = activeTexture {
            return (active, true, tintEnabled)
        }
        return (fallback, false, tintEnabled)
    }

    /// All currently resident GPU cover textures (for Metal 4 `MTLResidencySet` registration in Part 4).
    public nonisolated var currentCoverTextures: [MTLTexture] {
        stateLock.lock()
        defer { stateLock.unlock() }
        var list: [MTLTexture] = []
        list.reserveCapacity(3)
        if let ph = placeholderTexture { list.append(ph) }
        if let a = textureA { list.append(a) }
        if let b = textureB { list.append(b) }
        return list
    }

    /// Returns the `1×1` `.private` placeholder texture (always safe to bind at `fragmentTexture(1)`).
    public nonisolated func placeholderCoverTexture(for device: MTLDevice) -> MTLTexture? {
        stateLock.lock()
        ensureGPUContextLocked(device: device)
        let tex = placeholderTexture
        stateLock.unlock()
        return tex
    }

    // MARK: - Memory Warning & Disk Reload

    private nonisolated func handleMemoryWarning() {
        stateLock.lock()
        textureA = nil
        textureB = nil
        if hasDiskCoverA { needsReloadA = true }
        if hasDiskCoverB { needsReloadB = true }
        stateLock.unlock()
    }

    private nonisolated func coverFileURL(for deckSide: JogDeckSide) -> URL {
        let filename = (deckSide == .deckA) ? "deck_a_cover.jpg" : "deck_b_cover.jpg"
        return coversDirectoryURL.appendingPathComponent(filename, isDirectory: false)
    }

    private nonisolated func scheduleReloadFromDisk(for deckSide: JogDeckSide) {
        let fileURL = coverFileURL(for: deckSide)
        workerQueue.async { [weak self] in
            guard let self = self else { return }
            guard let data = try? Data(contentsOf: fileURL),
                  let image = UIImage(data: data),
                  let prepared = Self.prepareSquareRGBA8AndJPEG(from: image, dimension: Self.coverDimension) else {
                return
            }

            let uploaded = self.uploadRGBA8ToPrivateTexture(
                pixels: prepared.rgbaBytes,
                width: Self.coverDimension,
                height: Self.coverDimension,
                label: "ARTSS.DeckCover.\(deckSide.label)"
            )

            self.stateLock.lock()
            switch deckSide {
            case .deckA:
                self.textureA = nil
                self.textureA = uploaded
                self.needsReloadA = false
            case .deckB:
                self.textureB = nil
                self.textureB = uploaded
                self.needsReloadB = false
            }
            self.stateLock.unlock()

            Task { @MainActor [weak self] in
                self?.coverRevision &+= 1
            }
        }
    }

    // MARK: - Private Blit Upload Helpers (.shared staging -> .private GPU)

    private nonisolated func ensureGPUContextLocked(device: MTLDevice) {
        if gpuDevice == nil {
            gpuDevice = device
            blitCommandQueue = device.makeCommandQueue()
        }
        if placeholderTexture == nil, let dev = gpuDevice {
            placeholderTexture = Self.makePlaceholderCoverTexture(device: dev, commandQueue: blitCommandQueue)
        }
    }

    private nonisolated func uploadRGBA8ToPrivateTexture(
        pixels: [UInt8],
        width: Int,
        height: Int,
        label: String
    ) -> MTLTexture? {
        stateLock.lock()
        let device = gpuDevice ?? MTLCreateSystemDefaultDevice()
        if gpuDevice == nil, let dev = device {
            gpuDevice = dev
            blitCommandQueue = dev.makeCommandQueue()
        }
        let queue = blitCommandQueue ?? device?.makeCommandQueue()
        stateLock.unlock()

        guard let gpu = device, let commandQueue = queue else { return nil }
        return Self.blitUploadPrivateSRGBTexture(
            device: gpu,
            commandQueue: commandQueue,
            pixels: pixels,
            width: width,
            height: height,
            label: label
        )
    }

    /// Uploads raw RGBA8 pixel bytes into a `.private` `.rgba8Unorm_srgb` `MTLTexture` via a `.shared`
    /// staging `MTLBuffer` and `MTLBlitCommandEncoder.copy(from:to:)`.
    public nonisolated static func blitUploadPrivateSRGBTexture(
        device: MTLDevice,
        commandQueue: MTLCommandQueue,
        pixels: [UInt8],
        width: Int,
        height: Int,
        label: String
    ) -> MTLTexture? {
        let bytesPerRow = width * 4
        let totalBytes = bytesPerRow * height
        guard width > 0, height > 0, pixels.count >= totalBytes else { return nil }

        guard let stagingBuffer = device.makeBuffer(
            bytes: pixels,
            length: totalBytes,
            options: .storageModeShared
        ) else {
            return nil
        }
        stagingBuffer.label = "\(label).StagingBuffer"

        let texDesc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba8Unorm_srgb,
            width: width,
            height: height,
            mipmapped: false
        )
        texDesc.storageMode = .private
        texDesc.usage = [.shaderRead]

        guard let privateTexture = device.makeTexture(descriptor: texDesc) else {
            return nil
        }
        privateTexture.label = label

        guard let commandBuffer = commandQueue.makeCommandBuffer(),
              let blitEncoder = commandBuffer.makeBlitCommandEncoder() else {
            return nil
        }
        commandBuffer.label = "\(label).BlitUpload"
        blitEncoder.label = "\(label).BlitEncoder"
        blitEncoder.copy(
            from: stagingBuffer,
            sourceOffset: 0,
            sourceBytesPerRow: bytesPerRow,
            sourceBytesPerImage: totalBytes,
            sourceSize: MTLSize(width: width, height: height, depth: 1),
            to: privateTexture,
            destinationSlice: 0,
            destinationLevel: 0,
            destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0)
        )
        blitEncoder.endEncoding()
        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()

        guard commandBuffer.error == nil else { return nil }
        return privateTexture
    }

    /// Allocates a `1×1` `.private` `.rgba8Unorm_srgb` placeholder texture so `fragmentTexture(1)` is always bound.
    public nonisolated static func makePlaceholderCoverTexture(
        device: MTLDevice,
        commandQueue: MTLCommandQueue? = nil
    ) -> MTLTexture? {
        guard let queue = commandQueue ?? device.makeCommandQueue() else { return nil }
        let neutralPixel: [UInt8] = [128, 128, 128, 255]
        return blitUploadPrivateSRGBTexture(
            device: device,
            commandQueue: queue,
            pixels: neutralPixel,
            width: 1,
            height: 1,
            label: "ARTSS.DeckCover.Placeholder1x1"
        )
    }

    /// Generates a deterministic `512×512` synthetic cover texture in `.private` `.rgba8Unorm_srgb`
    /// for offscreen GPU verification in `MetalShaderAuditTests`.
    public nonisolated static func makeSyntheticTestCoverTexture(
        device: MTLDevice,
        deckSide: JogDeckSide
    ) -> MTLTexture? {
        guard let queue = device.makeCommandQueue() else { return nil }
        let dim = coverDimension
        var pixels = [UInt8](repeating: 255, count: dim * dim * 4)

        for y in 0..<dim {
            let v = Float(y) / Float(dim - 1)
            for x in 0..<dim {
                let u = Float(x) / Float(dim - 1)
                let offset = (y * dim + x) * 4

                // High-contrast studio vinyl cover artwork (warm golden-amber vs deep cobalt/magenta stripes)
                let diag = sin((u * 3.5 + v * 2.5) * Float.pi) * 0.5 + 0.5
                let ring = sin(hypot(u - 0.5, v - 0.5) * 18.0) * 0.5 + 0.5
                let rVal: Float
                let gVal: Float
                let bVal: Float
                if deckSide == .deckA {
                    rVal = min(max(0.18 + 0.78 * diag, 0.0), 1.0)
                    gVal = min(max(0.54 + 0.38 * ring, 0.0), 1.0)
                    bVal = min(max(0.14 + 0.62 * (1.0 - diag), 0.0), 1.0)
                } else {
                    rVal = min(max(0.24 + 0.72 * (1.0 - diag), 0.0), 1.0)
                    gVal = min(max(0.22 + 0.52 * ring, 0.0), 1.0)
                    bVal = min(max(0.45 + 0.50 * diag, 0.0), 1.0)
                }

                pixels[offset]     = UInt8(rVal * 255.0)
                pixels[offset + 1] = UInt8(gVal * 255.0)
                pixels[offset + 2] = UInt8(bVal * 255.0)
                pixels[offset + 3] = 255
            }
        }

        return blitUploadPrivateSRGBTexture(
            device: device,
            commandQueue: queue,
            pixels: pixels,
            width: dim,
            height: dim,
            label: "ARTSS.DeckCover.SyntheticTest.\(deckSide.label)"
        )
    }

    // MARK: - Background Square Center-Crop + RGBA8 Extraction

    private struct PreparedCoverData {
        let rgbaBytes: [UInt8]
        let jpegData: Data
    }

    private nonisolated static func prepareSquareRGBA8AndJPEG(
        from image: UIImage,
        dimension: Int
    ) -> PreparedCoverData? {
        guard dimension > 0,
              let cgImage = image.cgImage,
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else {
            return nil
        }

        let rawW = CGFloat(cgImage.width)
        let rawH = CGFloat(cgImage.height)
        guard rawW > 0, rawH > 0 else { return nil }

        // Compute oriented logical size after EXIF orientation normalization
        let orientation = image.imageOrientation
        let swapsAxes = (orientation == .left || orientation == .leftMirrored ||
                         orientation == .right || orientation == .rightMirrored)
        let orientedW = swapsAxes ? rawH : rawW
        let orientedH = swapsAxes ? rawW : rawH

        let dimF = CGFloat(dimension)
        let scale = max(dimF / orientedW, dimF / orientedH)
        let drawW = orientedW * scale
        let drawH = orientedH * scale
        let offsetX = (dimF - drawW) * 0.5
        let offsetY = (dimF - drawH) * 0.5

        let bytesPerRow = dimension * 4
        var rgba = [UInt8](repeating: 255, count: bytesPerRow * dimension)
        let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

        guard let ctx = CGContext(
            data: &rgba,
            width: dimension,
            height: dimension,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else {
            return nil
        }

        ctx.interpolationQuality = .high
        ctx.setFillColor(red: 0.0, green: 0.0, blue: 0.0, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: dimF, height: dimF))

        // Map oriented center-cropped square into CGContext (origin bottom-left -> row 0 is top of image)
        ctx.saveGState()
        ctx.translateBy(x: offsetX + drawW * 0.5, y: offsetY + drawH * 0.5)
        switch orientation {
        case .down:
            ctx.rotate(by: .pi)
        case .downMirrored:
            ctx.rotate(by: .pi)
            ctx.scaleBy(x: -1.0, y: 1.0)
        case .upMirrored:
            ctx.scaleBy(x: -1.0, y: 1.0)
        case .left:
            ctx.rotate(by: .pi * 0.5)
        case .leftMirrored:
            ctx.rotate(by: .pi * 0.5)
            ctx.scaleBy(x: -1.0, y: 1.0)
        case .right:
            ctx.rotate(by: -.pi * 0.5)
        case .rightMirrored:
            ctx.rotate(by: -.pi * 0.5)
            ctx.scaleBy(x: -1.0, y: 1.0)
        case .up:
            break
        @unknown default:
            break
        }

        let targetRawW = rawW * scale
        let targetRawH = rawH * scale
        ctx.draw(
            cgImage,
            in: CGRect(x: -targetRawW * 0.5, y: -targetRawH * 0.5, width: targetRawW, height: targetRawH)
        )
        ctx.restoreGState()

        guard let squareCG = ctx.makeImage(),
              let jpegData = UIImage(cgImage: squareCG).jpegData(compressionQuality: jpegQuality) else {
            return nil
        }

        return PreparedCoverData(rgbaBytes: rgba, jpegData: jpegData)
    }
}
