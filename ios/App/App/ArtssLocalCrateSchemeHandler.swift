import Foundation
import WebKit

/// Zero-Base64 streaming `WKURLSchemeHandler` for `artss-crate://`.
///
/// Supports:
/// - `artss-crate://track/<trackId>` (registered by `LocalCratePlugin` under active security scope)
/// - `artss-crate://skin/<safeKey>` (JPEG skins stored in `Documents/Skins/`)
///
/// Key iOS WebKit safety invariants:
/// - File IO runs strictly on serial `DispatchQueue(label: "artss.crate.io", qos: .userInitiated)`
///   inside `NSFileCoordinator`, reading <= 4 MB slices via `FileHandle.seek` + `readData(ofLength:)`.
/// - ALL `urlSchemeTask.didReceive / didFinish / didFailWithError` calls run strictly on
///   `DispatchQueue.main` guarded by an active/cancelled registry updated in `stop(_:)`.
/// - Strictly ZERO base64 encoding on audio read paths.
public final class ArtssLocalCrateSchemeHandler: NSObject, WKURLSchemeHandler {
    public static let shared = ArtssLocalCrateSchemeHandler()
    public static let scheme = "artss-crate"
    public static let maxChunkBytes = 4 * 1024 * 1024 // 4 MB

    private struct TrackEntry {
        let url: URL
        let mimeType: String
        let sizeBytes: UInt64
    }

    private let ioQueue = DispatchQueue(label: "artss.crate.io", qos: .userInitiated)
    private let registryLock = NSLock()
    private var tracks: [String: TrackEntry] = [:]
    private var activeScopedFolderURL: URL?

    // Accessed strictly on DispatchQueue.main
    private var stoppedTaskIds = Set<ObjectIdentifier>()

    private override init() {
        super.init()
    }

    public func setActiveScopedFolder(_ url: URL?) {
        registryLock.lock()
        activeScopedFolderURL = url
        registryLock.unlock()
    }

    public func replaceTracks(_ entries: [(id: String, url: URL, mimeType: String, sizeBytes: UInt64)]) {
        registryLock.lock()
        tracks.removeAll(keepingCapacity: true)
        for item in entries {
            tracks[item.id] = TrackEntry(url: item.url, mimeType: item.mimeType, sizeBytes: item.sizeBytes)
        }
        registryLock.unlock()
    }

    public func clearTracks() {
        registryLock.lock()
        tracks.removeAll()
        registryLock.unlock()
    }

    private func lookupTrack(id: String) -> TrackEntry? {
        registryLock.lock()
        let entry = tracks[id]
        registryLock.unlock()
        return entry
    }

    private func safeSkinURL(for key: String) -> URL? {
        let sanitized = key.unicodeScalars.filter { scalar in
            let v = scalar.value
            return (v >= 48 && v <= 57) || (v >= 65 && v <= 90) || (v >= 97 && v <= 122) || v == 45 || v == 95
        }.map(Character.init)
        let safeKey = String(sanitized)
        guard !safeKey.isEmpty, safeKey == key else { return nil }
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return nil
        }
        return docs.appendingPathComponent("Skins", isDirectory: true).appendingPathComponent("\(safeKey).jpg")
    }

    private func corsHeaders(extra: [String: String] = [:]) -> [String: String] {
        var headers: [String: String] = [
            "Access-Control-Allow-Origin": "capacitor://localhost",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Range",
            "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
            "Accept-Ranges": "bytes",
        ]
        for (k, v) in extra {
            headers[k] = v
        }
        return headers
    }

    private func isTaskStopped(_ taskId: ObjectIdentifier) -> Bool {
        stoppedTaskIds.contains(taskId)
    }

    private func markTaskFinished(_ taskId: ObjectIdentifier) {
        stoppedTaskIds.remove(taskId)
    }

    private func deliverError(_ task: WKURLSchemeTask, taskId: ObjectIdentifier, statusCode: Int, message: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, !self.isTaskStopped(taskId) else {
                self?.markTaskFinished(taskId)
                return
            }
            let err = NSError(
                domain: "ArtssLocalCrateSchemeHandler",
                code: statusCode,
                userInfo: [NSLocalizedDescriptionKey: message]
            )
            task.didFailWithError(err)
            self.markTaskFinished(taskId)
        }
    }

    private func parseByteRange(_ header: String?, totalSize: UInt64) -> (start: UInt64, end: UInt64, isPartial: Bool)? {
        guard totalSize > 0 else {
            return (0, 0, false)
        }
        guard let raw = header?.trimmingCharacters(in: .whitespacesAndNewlines),
              raw.lowercased().hasPrefix("bytes=") else {
            return (0, totalSize - 1, false)
        }
        let spec = String(raw.dropFirst(6))
        if spec.contains(",") {
            // Multi-range not needed for audio streaming; serve full or first valid range
            let first = spec.split(separator: ",").first.map(String.init) ?? ""
            return parseByteRange("bytes=\(first)", totalSize: totalSize)
        }
        let parts = spec.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2 else { return nil }
        let startStr = parts[0].trimmingCharacters(in: .whitespaces)
        let endStr = parts[1].trimmingCharacters(in: .whitespaces)

        if startStr.isEmpty {
            guard let suffix = UInt64(endStr), suffix > 0 else { return nil }
            let clamped = min(suffix, totalSize)
            return (totalSize - clamped, totalSize - 1, true)
        }
        guard let start = UInt64(startStr), start < totalSize else { return nil }
        if endStr.isEmpty {
            return (start, totalSize - 1, true)
        }
        guard let parsedEnd = UInt64(endStr), parsedEnd >= start else { return nil }
        return (start, min(parsedEnd, totalSize - 1), true)
    }

    public func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let taskId = ObjectIdentifier(urlSchemeTask)
        stoppedTaskIds.remove(taskId)

        let request = urlSchemeTask.request
        guard let url = request.url else {
            deliverError(urlSchemeTask, taskId: taskId, statusCode: 400, message: "Missing URL")
            return
        }

        let method = (request.httpMethod ?? "GET").uppercased()
        if method == "OPTIONS" {
            let response = HTTPURLResponse(
                url: url,
                statusCode: 204,
                httpVersion: "HTTP/1.1",
                headerFields: corsHeaders()
            )!
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.isTaskStopped(taskId) else {
                    self?.markTaskFinished(taskId)
                    return
                }
                urlSchemeTask.didReceive(response)
                urlSchemeTask.didFinish()
                self.markTaskFinished(taskId)
            }
            return
        }

        guard method == "GET" || method == "HEAD" else {
            deliverError(urlSchemeTask, taskId: taskId, statusCode: 405, message: "Unsupported method")
            return
        }

        let host = url.host ?? ""
        let trimmedPath = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !trimmedPath.isEmpty else {
            deliverError(urlSchemeTask, taskId: taskId, statusCode: 404, message: "Empty path")
            return
        }

        var targetURL: URL?
        var mimeType = "application/octet-stream"
        var knownSize: UInt64 = 0

        if host == "track" {
            guard let entry = lookupTrack(id: trimmedPath) else {
                deliverError(urlSchemeTask, taskId: taskId, statusCode: 404, message: "Track not found")
                return
            }
            targetURL = entry.url
            mimeType = entry.mimeType
            knownSize = entry.sizeBytes
        } else if host == "skin" {
            guard let skinURL = safeSkinURL(for: trimmedPath),
                  FileManager.default.fileExists(atPath: skinURL.path) else {
                deliverError(urlSchemeTask, taskId: taskId, statusCode: 404, message: "Skin not found")
                return
            }
            targetURL = skinURL
            mimeType = "image/jpeg"
        } else {
            deliverError(urlSchemeTask, taskId: taskId, statusCode: 404, message: "Unknown route")
            return
        }

        guard let fileURL = targetURL else {
            deliverError(urlSchemeTask, taskId: taskId, statusCode: 404, message: "File unavailable")
            return
        }

        let rangeHeader = request.value(forHTTPHeaderField: "Range")
        let isHeadOnly = method == "HEAD"

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.streamFile(
                fileURL: fileURL,
                requestURL: url,
                mimeType: mimeType,
                fallbackSize: knownSize,
                rangeHeader: rangeHeader,
                isHeadOnly: isHeadOnly,
                task: urlSchemeTask,
                taskId: taskId
            )
        }
    }

    public func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let taskId = ObjectIdentifier(urlSchemeTask)
        stoppedTaskIds.insert(taskId)
    }

    private func streamFile(
        fileURL: URL,
        requestURL: URL,
        mimeType: String,
        fallbackSize: UInt64,
        rangeHeader: String?,
        isHeadOnly: Bool,
        task: WKURLSchemeTask,
        taskId: ObjectIdentifier
    ) {
        var cancelled = false
        DispatchQueue.main.sync { [weak self] in
            cancelled = self?.isTaskStopped(taskId) ?? true
        }
        if cancelled { return }

        // Ensure security scope remains live on the exact resolved folder URL
        registryLock.lock()
        let scopedFolder = activeScopedFolderURL
        registryLock.unlock()
        let didStartExtraScope = (scopedFolder == nil) ? fileURL.startAccessingSecurityScopedResource() : false
        defer {
            if didStartExtraScope {
                fileURL.stopAccessingSecurityScopedResource()
            }
        }

        var coordinatorError: NSError?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: fileURL, options: [], error: &coordinatorError) { coordinatedURL in
            do {
                let attrs = try FileManager.default.attributesOfItem(atPath: coordinatedURL.path)
                let fileSize = (attrs[.size] as? NSNumber)?.uint64Value ?? fallbackSize

                guard let range = self.parseByteRange(rangeHeader, totalSize: fileSize) else {
                    self.deliverError(task, taskId: taskId, statusCode: 416, message: "Range Not Satisfiable")
                    return
                }

                let contentLength = fileSize == 0 ? 0 : (range.end - range.start + 1)
                let statusCode = range.isPartial ? 206 : 200
                var extraHeaders: [String: String] = [
                    "Content-Type": mimeType,
                    "Content-Length": String(contentLength),
                    "Cache-Control": "no-store",
                ]
                if range.isPartial && fileSize > 0 {
                    extraHeaders["Content-Range"] = "bytes \(range.start)-\(range.end)/\(fileSize)"
                }

                guard let response = HTTPURLResponse(
                    url: requestURL,
                    statusCode: statusCode,
                    httpVersion: "HTTP/1.1",
                    headerFields: self.corsHeaders(extra: extraHeaders)
                ) else {
                    self.deliverError(task, taskId: taskId, statusCode: 500, message: "Response creation failed")
                    return
                }

                var aborted = false
                DispatchQueue.main.sync { [weak self] in
                    guard let self = self, !self.isTaskStopped(taskId) else {
                        self?.markTaskFinished(taskId)
                        aborted = true
                        return
                    }
                    task.didReceive(response)
                }
                if aborted { return }

                if isHeadOnly || contentLength == 0 {
                    DispatchQueue.main.async { [weak self] in
                        guard let self = self, !self.isTaskStopped(taskId) else {
                            self?.markTaskFinished(taskId)
                            return
                        }
                        task.didFinish()
                        self.markTaskFinished(taskId)
                    }
                    return
                }

                let handle = try FileHandle(forReadingFrom: coordinatedURL)
                defer {
                    try? handle.close()
                }
                try handle.seek(toOffset: range.start)

                var remaining = contentLength
                while remaining > 0 {
                    let readLen = Int(min(remaining, UInt64(Self.maxChunkBytes)))
                    let chunk = try handle.read(upToCount: readLen) ?? Data()
                    if chunk.isEmpty { break }

                    var stoppedMidStream = false
                    DispatchQueue.main.sync { [weak self] in
                        guard let self = self, !self.isTaskStopped(taskId) else {
                            self?.markTaskFinished(taskId)
                            stoppedMidStream = true
                            return
                        }
                        task.didReceive(chunk)
                    }
                    if stoppedMidStream { return }
                    remaining -= UInt64(chunk.count)
                }

                DispatchQueue.main.async { [weak self] in
                    guard let self = self, !self.isTaskStopped(taskId) else {
                        self?.markTaskFinished(taskId)
                        return
                    }
                    task.didFinish()
                    self.markTaskFinished(taskId)
                }
            } catch {
                self.deliverError(task, taskId: taskId, statusCode: 500, message: error.localizedDescription)
            }
        }

        if let err = coordinatorError {
            deliverError(task, taskId: taskId, statusCode: 500, message: err.localizedDescription)
        }
    }
}
