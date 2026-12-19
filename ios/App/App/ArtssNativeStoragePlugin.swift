import Foundation
import Capacitor

/// Durable native iOS storage plugin backed by app `Documents/` directories:
/// - `Documents/Skins/`: atomic JPEG + JSON metadata persistence
/// - `Documents/Recordings/`: streaming `FileHandle` WAV writer with RIFF header checkpoints every 8 chunks
/// - `Documents/Session/session.json`: atomic lightweight session snapshot (< 32 KB, immune to ITP)
///
/// All disk IO executes strictly on a dedicated serial `DispatchQueue`.
@objc(ArtssNativeStoragePlugin)
public final class ArtssNativeStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ArtssNativeStoragePlugin"
    public let jsName = "ArtssNativeStorage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "saveSkin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadSkin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteSkin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listSkins", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openRecording", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appendRecordingChunk", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finalizeRecording", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "abortRecording", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadSession", returnType: CAPPluginReturnPromise),
    ]

    private struct RecordingSession {
        let id: String
        let fileURL: URL
        let relativePath: String
        let handle: FileHandle
        let sampleRate: UInt32
        let bitDepth: UInt16
        var dataBytes: UInt64
        var chunksSinceCheckpoint: Int
    }

    private static let wavHeaderBytes = 44
    private static let checkpointIntervalChunks = 8
    private static let maxSessionBytes = 32 * 1024

    private let ioQueue = DispatchQueue(label: "artss.native.storage", qos: .utility)
    private var recordingSessions: [String: RecordingSession] = [:]

    deinit {
        for (_, session) in recordingSessions {
            try? session.handle.synchronize()
            try? session.handle.close()
        }
        recordingSessions.removeAll()
    }

    private func documentsDirectory() throws -> URL {
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            throw NSError(domain: "ArtssNativeStorage", code: 1, userInfo: [NSLocalizedDescriptionKey: "Documents directory unavailable"])
        }
        return docs
    }

    private func ensureSubdir(_ name: String) throws -> URL {
        let dir = try documentsDirectory().appendingPathComponent(name, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: nil)
        return dir
    }

    private func sanitizeKey(_ raw: String) -> String {
        let filtered = raw.unicodeScalars.filter { scalar in
            let v = scalar.value
            return (v >= 48 && v <= 57) || (v >= 65 && v <= 90) || (v >= 97 && v <= 122) || v == 45 || v == 95
        }.map(Character.init)
        let out = String(filtered)
        return out.isEmpty ? "item" : String(out.prefix(96))
    }

    private func sanitizeWavFilename(_ raw: String) -> String {
        let base = raw.hasSuffix(".wav") ? String(raw.dropLast(4)) : raw
        let safe = sanitizeKey(base)
        return "\(safe).wav"
    }

    private func buildWavHeader(sampleRate: UInt32, bitDepth: UInt16, dataBytes: UInt64) -> Data {
        let channels: UInt16 = 2
        let bytesPerSample = bitDepth / 8
        let blockAlign = channels * bytesPerSample
        let byteRate = sampleRate * UInt32(blockAlign)
        let clampedData = UInt32(min(dataBytes, UInt64(UInt32.max) - UInt64(Self.wavHeaderBytes)))
        let riffSize = clampedData &+ 36

        var data = Data(capacity: Self.wavHeaderBytes)
        func appendLE16(_ v: UInt16) {
            var le = v.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }
        func appendLE32(_ v: UInt32) {
            var le = v.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }

        data.append(contentsOf: [0x52, 0x49, 0x46, 0x46]) // "RIFF"
        appendLE32(riffSize)
        data.append(contentsOf: [0x57, 0x41, 0x56, 0x45]) // "WAVE"
        data.append(contentsOf: [0x66, 0x6D, 0x74, 0x20]) // "fmt "
        appendLE32(16)
        appendLE16(1) // PCM
        appendLE16(channels)
        appendLE32(sampleRate)
        appendLE32(byteRate)
        appendLE16(blockAlign)
        appendLE16(bitDepth)
        data.append(contentsOf: [0x64, 0x61, 0x74, 0x61]) // "data"
        appendLE32(clampedData)
        return data
    }

    private func patchHeaderAndSync(_ session: RecordingSession) throws {
        let header = buildWavHeader(
            sampleRate: session.sampleRate,
            bitDepth: session.bitDepth,
            dataBytes: session.dataBytes
        )
        try session.handle.seek(toOffset: 0)
        try session.handle.write(contentsOf: header)
        try session.handle.seekToEnd()
        try session.handle.synchronize()
    }

    // MARK: - Skins (`Documents/Skins/`)

    @objc public func saveSkin(_ call: CAPPluginCall) {
        guard let rawKey = call.getString("key"),
              let jpegBase64 = call.getString("jpegBase64"),
              let metaJson = call.getString("metaJson") else {
            call.reject("saveSkin requires key, jpegBase64, metaJson")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let dir = try self.ensureSubdir("Skins")
                let key = self.sanitizeKey(rawKey)
                guard let jpegData = Data(base64Encoded: jpegBase64),
                      let metaData = metaJson.data(using: .utf8) else {
                    call.reject("Invalid base64 JPEG or metadata")
                    return
                }
                let jpgURL = dir.appendingPathComponent("\(key).jpg")
                let metaURL = dir.appendingPathComponent("\(key).json")
                try jpegData.write(to: jpgURL, options: .atomic)
                try metaData.write(to: metaURL, options: .atomic)
                call.resolve([
                    "ok": true,
                    "key": key,
                    "byteLength": jpegData.count,
                    "skinUrl": "\(ArtssLocalCrateSchemeHandler.scheme)://skin/\(key)",
                ])
            } catch {
                call.reject("saveSkin failed: \(error.localizedDescription)")
            }
        }
    }

    @objc public func loadSkin(_ call: CAPPluginCall) {
        guard let rawKey = call.getString("key") else {
            call.resolve(["found": false])
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let dir = try self.ensureSubdir("Skins")
                let key = self.sanitizeKey(rawKey)
                let jpgURL = dir.appendingPathComponent("\(key).jpg")
                let metaURL = dir.appendingPathComponent("\(key).json")
                guard FileManager.default.fileExists(atPath: jpgURL.path),
                      FileManager.default.fileExists(atPath: metaURL.path) else {
                    call.resolve(["found": false])
                    return
                }
                let jpgData = try Data(contentsOf: jpgURL)
                let metaStr = try String(contentsOf: metaURL, encoding: .utf8)
                call.resolve([
                    "found": true,
                    "key": key,
                    "jpegBase64": jpgData.base64EncodedString(),
                    "metaJson": metaStr,
                    "skinUrl": "\(ArtssLocalCrateSchemeHandler.scheme)://skin/\(key)",
                ])
            } catch {
                call.resolve(["found": false])
            }
        }
    }

    @objc public func deleteSkin(_ call: CAPPluginCall) {
        guard let rawKey = call.getString("key") else {
            call.resolve(["ok": true])
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            if let dir = try? self.ensureSubdir("Skins") {
                let key = self.sanitizeKey(rawKey)
                let fm = FileManager.default
                try? fm.removeItem(at: dir.appendingPathComponent("\(key).jpg"))
                try? fm.removeItem(at: dir.appendingPathComponent("\(key).json"))
            }
            call.resolve(["ok": true])
        }
    }

    @objc public func listSkins(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let dir = try self.ensureSubdir("Skins")
                let files = try FileManager.default.contentsOfDirectory(atPath: dir.path)
                let keys = files
                    .filter { $0.hasSuffix(".json") }
                    .map { String($0.dropLast(5)) }
                    .sorted()
                call.resolve(["keys": keys])
            } catch {
                call.resolve(["keys": []])
            }
        }
    }

    // MARK: - Streaming WAV Recordings (`Documents/Recordings/`)

    @objc public func openRecording(_ call: CAPPluginCall) {
        let filename = call.getString("filename") ?? "artss_live_set.wav"
        let sampleRate = UInt32(max(8000, call.getInt("sampleRate") ?? 48000))
        let bitDepth: UInt16 = (call.getInt("bitDepth") == 24) ? 24 : 16

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let dir = try self.ensureSubdir("Recordings")
                let safeName = self.sanitizeWavFilename(filename)
                let fileURL = dir.appendingPathComponent(safeName)
                let relativePath = "Documents/Recordings/\(safeName)"
                let fm = FileManager.default
                if fm.fileExists(atPath: fileURL.path) {
                    try fm.removeItem(at: fileURL)
                }
                fm.createFile(atPath: fileURL.path, contents: nil, attributes: nil)
                let handle = try FileHandle(forWritingTo: fileURL)
                let header = self.buildWavHeader(sampleRate: sampleRate, bitDepth: bitDepth, dataBytes: 0)
                try handle.write(contentsOf: header)
                try handle.synchronize()

                let sessionId = UUID().uuidString
                self.recordingSessions[sessionId] = RecordingSession(
                    id: sessionId,
                    fileURL: fileURL,
                    relativePath: relativePath,
                    handle: handle,
                    sampleRate: sampleRate,
                    bitDepth: bitDepth,
                    dataBytes: 0,
                    chunksSinceCheckpoint: 0
                )
                call.resolve([
                    "sessionId": sessionId,
                    "relativePath": relativePath,
                ])
            } catch {
                call.reject("openRecording failed: \(error.localizedDescription)")
            }
        }
    }

    @objc public func appendRecordingChunk(_ call: CAPPluginCall) {
        guard let sessionId = call.getString("sessionId"),
              let pcmBase64 = call.getString("pcmBase64") else {
            call.reject("appendRecordingChunk requires sessionId and pcmBase64")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self, var session = self.recordingSessions[sessionId] else {
                call.reject("Unknown recording sessionId")
                return
            }
            guard let chunk = Data(base64Encoded: pcmBase64) else {
                call.reject("Invalid pcmBase64 chunk")
                return
            }
            do {
                try session.handle.seekToEnd()
                try session.handle.write(contentsOf: chunk)
                session.dataBytes &+= UInt64(chunk.count)
                session.chunksSinceCheckpoint += 1
                var checkpointed = false
                if session.chunksSinceCheckpoint >= Self.checkpointIntervalChunks {
                    try self.patchHeaderAndSync(session)
                    session.chunksSinceCheckpoint = 0
                    checkpointed = true
                }
                self.recordingSessions[sessionId] = session
                call.resolve([
                    "ok": true,
                    "dataBytes": NSNumber(value: session.dataBytes),
                    "checkpointed": checkpointed,
                ])
            } catch {
                call.reject("appendRecordingChunk failed: \(error.localizedDescription)")
            }
        }
    }

    @objc public func finalizeRecording(_ call: CAPPluginCall) {
        guard let sessionId = call.getString("sessionId") else {
            call.reject("finalizeRecording requires sessionId")
            return
        }
        let requestedDataBytes = call.getInt("dataBytes").map { UInt64(max(0, $0)) }
        ioQueue.async { [weak self] in
            guard let self = self, var session = self.recordingSessions.removeValue(forKey: sessionId) else {
                call.reject("Unknown recording sessionId")
                return
            }
            do {
                if let r = requestedDataBytes, r > 0 {
                    session.dataBytes = r
                }
                try self.patchHeaderAndSync(session)
                try session.handle.close()
                let totalBytes = session.dataBytes + UInt64(Self.wavHeaderBytes)
                call.resolve([
                    "ok": true,
                    "relativePath": session.relativePath,
                    "bytesWritten": NSNumber(value: totalBytes),
                    "dataBytes": NSNumber(value: session.dataBytes),
                ])
            } catch {
                try? session.handle.close()
                call.reject("finalizeRecording failed: \(error.localizedDescription)")
            }
        }
    }

    @objc public func abortRecording(_ call: CAPPluginCall) {
        guard let sessionId = call.getString("sessionId") else {
            call.resolve(["ok": true])
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self, let session = self.recordingSessions.removeValue(forKey: sessionId) else {
                call.resolve(["ok": true])
                return
            }
            try? session.handle.close()
            try? FileManager.default.removeItem(at: session.fileURL)
            call.resolve(["ok": true])
        }
    }

    // MARK: - Atomic Session Persistence (`Documents/Session/session.json`)

    @objc public func saveSession(_ call: CAPPluginCall) {
        guard let json = call.getString("json"),
              let data = json.data(using: .utf8) else {
            call.reject("saveSession requires json string")
            return
        }
        guard data.count <= Self.maxSessionBytes else {
            call.reject("Session snapshot exceeds 32 KB limit")
            return
        }
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let dir = try self.ensureSubdir("Session")
                let url = dir.appendingPathComponent("session.json")
                try data.write(to: url, options: .atomic)
                call.resolve(["ok": true, "bytes": data.count])
            } catch {
                call.reject("saveSession failed: \(error.localizedDescription)")
            }
        }
    }

    @objc public func loadSession(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let dir = try self.ensureSubdir("Session")
                let url = dir.appendingPathComponent("session.json")
                guard FileManager.default.fileExists(atPath: url.path) else {
                    call.resolve(["found": false])
                    return
                }
                let json = try String(contentsOf: url, encoding: .utf8)
                call.resolve(["found": true, "json": json])
            } catch {
                call.resolve(["found": false])
            }
        }
    }
}
