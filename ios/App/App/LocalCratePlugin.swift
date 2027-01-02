import Foundation
import UIKit
import UniformTypeIdentifiers
import Capacitor

/// Native iOS folder crate plugin exposing `a-Shell` (or any chosen folder) via
/// permanent `.minimalBookmark` security-scoped bookmarks and zero-base64
/// `artss-crate://track/<id>` URLs served by `ArtssLocalCrateSchemeHandler`.
@objc(LocalCratePlugin)
public final class LocalCratePlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "LocalCratePlugin"
    public let jsName = "ArtssLocalCrate"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pickCrateFolder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "importAudioFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restoreCrateFolder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listCrateTracks", returnType: CAPPluginReturnPromise),
    ]

    private static let bookmarkDefaultsKey = "artss.localCrate.minimalBookmark.v1"
    private static let supportedExtensions: [String: String] = [
        "wav": "audio/wav",
        "aif": "audio/aiff",
        "aiff": "audio/aiff",
        "flac": "audio/flac",
        "mp3": "audio/mpeg",
        "m4a": "audio/mp4",
        "aac": "audio/aac",
    ]

    private let ioQueue = DispatchQueue(label: "artss.localCrate.scan", qos: .userInitiated)
    private var activeFolderURL: URL?
    private var isAccessingSecurityScope = false
    private var pendingPickCall: CAPPluginCall?
    private var pendingImportMode: Bool = false

    deinit {
        releaseActiveSecurityScope()
    }

    private func releaseActiveSecurityScope() {
        if isAccessingSecurityScope, let url = activeFolderURL {
            url.stopAccessingSecurityScopedResource()
        }
        isAccessingSecurityScope = false
        activeFolderURL = nil
        ArtssLocalCrateSchemeHandler.shared.setActiveScopedFolder(nil)
        ArtssLocalCrateSchemeHandler.shared.clearTracks()
    }

    private func saveMinimalBookmark(for url: URL) {
        do {
            // Strictly `.minimalBookmark` on iOS (never macOS-only security scope option)
            let data = try url.bookmarkData(
                options: .minimalBookmark,
                includingResourceValuesForKeys: nil,
                relativeTo: nil
            )
            UserDefaults.standard.set(data, forKey: Self.bookmarkDefaultsKey)
        } catch {
            // Non-fatal; active folder URL remains valid for current session
        }
    }

    private func activateFolder(_ url: URL, persistBookmark: Bool) -> Bool {
        if activeFolderURL != url {
            releaseActiveSecurityScope()
        }
        let started = url.startAccessingSecurityScopedResource()
        activeFolderURL = url
        isAccessingSecurityScope = started
        ArtssLocalCrateSchemeHandler.shared.setActiveScopedFolder(url)
        if persistBookmark {
            saveMinimalBookmark(for: url)
        }
        return true
    }

    private func resolveSavedFolder() -> URL? {
        guard let data = UserDefaults.standard.data(forKey: Self.bookmarkDefaultsKey) else {
            return nil
        }
        var isStale = false
        do {
            let resolved = try URL(
                resolvingBookmarkData: data,
                options: [],
                relativeTo: nil,
                bookmarkDataIsStale: &isStale
            )
            if isStale {
                saveMinimalBookmark(for: resolved)
            }
            return resolved
        } catch {
            UserDefaults.standard.removeObject(forKey: Self.bookmarkDefaultsKey)
            return nil
        }
    }

    private func makeStableTrackId(for url: URL, sizeBytes: UInt64, mtimeMs: Int64) -> String {
        let raw = "\(url.lastPathComponent)|\(sizeBytes)|\(mtimeMs)"
        var hash: UInt64 = 14695981039346656037
        for byte in raw.utf8 {
            hash ^= UInt64(byte)
            hash &*= 1099511628211
        }
        return String(format: "%016llx", hash)
    }

    private func scanFolderTracks(folderURL: URL) -> (folderName: String, tracks: [[String: Any]]) {
        var coordinatedItems: [(id: String, url: URL, mimeType: String, sizeBytes: UInt64)] = []
        var payload: [[String: Any]] = []

        var coordinatorError: NSError?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: folderURL, options: [], error: &coordinatorError) { root in
            let fm = FileManager.default
            guard let enumerator = fm.enumerator(
                at: root,
                includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey],
                options: [.skipsHiddenFiles, .skipsPackageDescendants]
            ) else {
                return
            }

            for case let fileURL as URL in enumerator {
                let ext = fileURL.pathExtension.lowercased()
                guard let mimeType = Self.supportedExtensions[ext] else { continue }
                guard let values = try? fileURL.resourceValues(forKeys: [
                    .isRegularFileKey,
                    .fileSizeKey,
                    .contentModificationDateKey,
                ]), values.isRegularFile == true else {
                    continue
                }

                let sizeBytes = UInt64(max(0, values.fileSize ?? 0))
                let mtimeMs = Int64(((values.contentModificationDate?.timeIntervalSince1970) ?? 0) * 1000.0)
                let trackId = self.makeStableTrackId(for: fileURL, sizeBytes: sizeBytes, mtimeMs: mtimeMs)
                coordinatedItems.append((id: trackId, url: fileURL, mimeType: mimeType, sizeBytes: sizeBytes))
                payload.append([
                    "id": trackId,
                    "name": fileURL.lastPathComponent,
                    "sizeBytes": NSNumber(value: sizeBytes),
                    "mimeType": mimeType,
                    "mtimeMs": NSNumber(value: mtimeMs),
                    "streamUrl": "\(ArtssLocalCrateSchemeHandler.scheme)://track/\(trackId)",
                ])
            }
        }

        coordinatedItems.sort { $0.url.lastPathComponent.localizedCaseInsensitiveCompare($1.url.lastPathComponent) == .orderedAscending }
        payload.sort {
            let a = ($0["name"] as? String) ?? ""
            let b = ($1["name"] as? String) ?? ""
            return a.localizedCaseInsensitiveCompare(b) == .orderedAscending
        }

        ArtssLocalCrateSchemeHandler.shared.replaceTracks(coordinatedItems)
        return (folderName: folderURL.lastPathComponent, tracks: payload)
    }

    @objc public func pickCrateFolder(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("Plugin deallocated")
                return
            }
            guard let presenter = self.bridge?.viewController else {
                call.reject("No active view controller")
                return
            }
            if let prev = self.pendingPickCall {
                prev.resolve(["cancelled": true, "folderName": "", "tracks": []])
                self.pendingPickCall = nil
            }
            self.pendingPickCall = call
            self.pendingImportMode = false

            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.folder], asCopy: false)
            picker.delegate = self
            picker.allowsMultipleSelection = false
            presenter.present(picker, animated: true, completion: nil)
        }
    }

    @objc public func importAudioFiles(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("Plugin deallocated")
                return
            }
            guard let presenter = self.bridge?.viewController else {
                call.reject("No active view controller")
                return
            }
            if let prev = self.pendingPickCall {
                prev.resolve(["cancelled": true, "folderName": "Tracks", "tracks": []])
                self.pendingPickCall = nil
            }
            self.pendingPickCall = call
            self.pendingImportMode = true

            var types: [UTType] = [.audio, .wav, .mp3, .mpeg4Audio, .aiff]
            if let flac = UTType(filenameExtension: "flac") { types.append(flac) }
            if let aac = UTType(filenameExtension: "aac") { types.append(aac) }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: false)
            picker.delegate = self
            picker.allowsMultipleSelection = true
            presenter.present(picker, animated: true, completion: nil)
        }
    }

    @objc public func restoreCrateFolder(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else {
                call.resolve(["linked": false, "folderName": "", "tracks": []])
                return
            }
            guard let resolved = self.resolveSavedFolder() else {
                call.resolve(["linked": false, "folderName": "", "tracks": []])
                return
            }
            _ = self.activateFolder(resolved, persistBookmark: false)
            let scan = self.scanFolderTracks(folderURL: resolved)
            call.resolve([
                "linked": true,
                "folderName": scan.folderName,
                "tracks": scan.tracks,
            ])
        }
    }

    @objc public func listCrateTracks(_ call: CAPPluginCall) {
        ioQueue.async { [weak self] in
            guard let self = self else {
                call.resolve(["linked": false, "folderName": "", "tracks": []])
                return
            }
            guard let folder = self.activeFolderURL ?? self.resolveSavedFolder() else {
                call.resolve(["linked": false, "folderName": "", "tracks": []])
                return
            }
            if self.activeFolderURL == nil {
                _ = self.activateFolder(folder, persistBookmark: false)
            }
            let scan = self.scanFolderTracks(folderURL: folder)
            call.resolve([
                "linked": true,
                "folderName": scan.folderName,
                "tracks": scan.tracks,
            ])
        }
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = pendingPickCall else { return }
        let isImport = pendingImportMode
        pendingPickCall = nil
        pendingImportMode = false

        if isImport {
            ioQueue.async { [weak self] in
                guard let self = self else {
                    call.resolve(["cancelled": true, "folderName": "Tracks", "tracks": []])
                    return
                }
                var importedPayload: [[String: Any]] = []
                for sourceURL in urls {
                    let didAccess = sourceURL.startAccessingSecurityScopedResource()
                    defer {
                        if didAccess {
                            sourceURL.stopAccessingSecurityScopedResource()
                        }
                    }
                    guard let sandboxURL = try? LockFreeScratchAudioEngine.copyIntoSandboxTracksIfNeeded(sourceURL: sourceURL) else {
                        continue
                    }
                    let ext = sandboxURL.pathExtension.lowercased()
                    let mimeType = Self.supportedExtensions[ext] ?? "audio/wav"
                    let attrs = try? FileManager.default.attributesOfItem(atPath: sandboxURL.path)
                    let sizeBytes = (attrs?[.size] as? NSNumber)?.uint64Value ?? 0
                    let mtimeMs = Int64((((attrs?[.modificationDate] as? Date)?.timeIntervalSince1970) ?? 0) * 1000.0)
                    let trackId = self.makeStableTrackId(for: sandboxURL, sizeBytes: sizeBytes, mtimeMs: mtimeMs)
                    importedPayload.append([
                        "id": trackId,
                        "name": sandboxURL.lastPathComponent,
                        "path": sandboxURL.path,
                        "sizeBytes": NSNumber(value: sizeBytes),
                        "mimeType": mimeType,
                        "mtimeMs": NSNumber(value: mtimeMs),
                    ])
                }
                call.resolve([
                    "cancelled": false,
                    "linked": true,
                    "folderName": "Tracks",
                    "tracks": importedPayload,
                ])
            }
            return
        }

        guard let pickedURL = urls.first else {
            call.resolve(["cancelled": true, "folderName": "", "tracks": []])
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else {
                call.resolve(["cancelled": true, "folderName": "", "tracks": []])
                return
            }
            _ = self.activateFolder(pickedURL, persistBookmark: true)
            let scan = self.scanFolderTracks(folderURL: pickedURL)
            call.resolve([
                "cancelled": false,
                "linked": true,
                "folderName": scan.folderName,
                "tracks": scan.tracks,
            ])
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard let call = pendingPickCall else { return }
        pendingPickCall = nil
        pendingImportMode = false
        call.resolve(["cancelled": true, "folderName": "", "tracks": []])
    }
}
