import Darwin
import Foundation

enum PlatformFileBrowser {
    private static let maxSegmentBytes = 255
    private static let maxRelativeDepth = 32

    private static var homePath: String {
        FileManager.default.homeDirectoryForCurrentUser.standardizedFileURL.path
    }

    private static func normalizeAbsolutePath(_ raw: String) throws -> URL {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.hasPrefix("/"), !trimmed.contains("\0") else {
            throw PlatformError("Invalid path.", status: 400)
        }
        return URL(fileURLWithPath: trimmed).standardizedFileURL
    }

    private static func validateSegment(_ raw: String) throws -> String {
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty,
              name != ".",
              name != "..",
              !name.contains("/"),
              !name.contains("\\"),
              !name.contains("\0"),
              name.utf8.count <= maxSegmentBytes,
              !name.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) else {
            throw PlatformError("Invalid file or folder name.", status: 400)
        }
        return name
    }

    private static func parseSafeRelativeSegments(_ raw: String) throws -> [String] {
        let decoded = raw.removingPercentEncoding ?? raw
        let cleaned = decoded.replacingOccurrences(of: "\\", with: "/")
        guard !cleaned.isEmpty, !cleaned.hasPrefix("/"), !cleaned.contains("\0") else {
            throw PlatformError("Invalid relative path.", status: 400)
        }
        let parts = cleaned.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        guard !parts.isEmpty, parts.count <= maxRelativeDepth else {
            throw PlatformError("Invalid relative path.", status: 400)
        }
        return try parts.map { try validateSegment($0) }
    }

    private static func isProtectedPath(_ url: URL) -> Bool {
        let path = url.resolvingSymlinksInPath().standardizedFileURL.path
        let home = URL(fileURLWithPath: homePath).resolvingSymlinksInPath().standardizedFileURL.path
        return path == "/" || path == home || path == "/Users" || path == "/System" || path == "/Applications" || path == "/Volumes"
    }

    static func roots() -> [String: Any] {
        let fm = FileManager.default
        let home = homePath
        var items: [[String: Any]] = []
        var seen: Set<String> = []
        if let volumes = fm.mountedVolumeURLs(
            includingResourceValuesForKeys: [.volumeNameKey, .volumeIsBrowsableKey],
            options: [.skipHiddenVolumes]
        ) {
            for vol in volumes {
                let p = vol.standardizedFileURL.path
                let vals = try? vol.resourceValues(forKeys: [.volumeNameKey, .volumeIsBrowsableKey])
                if vals?.volumeIsBrowsable == false { continue }
                let name = vals?.volumeName ?? (p == "/" ? fm.displayName(atPath: "/") : vol.lastPathComponent)
                if seen.insert(p).inserted {
                    items.append(["name": name.isEmpty ? (p == "/" ? "Macintosh HD" : vol.lastPathComponent) : name, "path": p, "kind": "volume"])
                }
            }
        }
        if let volEntries = try? fm.contentsOfDirectory(
            at: URL(fileURLWithPath: "/Volumes"),
            includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
            options: [.skipsHiddenFiles]
        ) {
            for entry in volEntries {
                let resolved = entry.resolvingSymlinksInPath().standardizedFileURL.path
                if seen.contains(resolved) { continue }
                var isDir: ObjCBool = false
                if fm.fileExists(atPath: resolved, isDirectory: &isDir), isDir.boolValue {
                    seen.insert(resolved)
                    items.append(["name": entry.lastPathComponent, "path": resolved, "kind": "volume"])
                }
            }
        }
        if !seen.contains("/") {
            let rootName = (try? URL(fileURLWithPath: "/").resourceValues(forKeys: [.volumeNameKey]))?.volumeName ?? fm.displayName(atPath: "/")
            items.insert(["name": rootName.isEmpty ? "Macintosh HD" : rootName, "path": "/", "kind": "volume"], at: 0)
        }
        return [
            "name": Host.current().localizedName ?? "Mac",
            "platform": "macos",
            "separator": "/",
            "home": home,
            "roots": items
        ]
    }

    static func list(rawPath: String?) throws -> [String: Any] {
        let fm = FileManager.default
        let targetURL: URL
        if let rawPath, !rawPath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            targetURL = try normalizeAbsolutePath(rawPath)
        } else {
            targetURL = URL(fileURLWithPath: homePath).standardizedFileURL
        }
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: targetURL.path, isDirectory: &isDir) else {
            throw PlatformError("Folder not found.", status: 404)
        }
        guard isDir.boolValue else {
            throw PlatformError("Path is not a folder.", status: 400)
        }
        let keys: [URLResourceKey] = [
            .isDirectoryKey,
            .isSymbolicLinkKey,
            .fileSizeKey,
            .contentModificationDateKey
        ]
        let contents: [URL]
        do {
            contents = try fm.contentsOfDirectory(at: targetURL, includingPropertiesForKeys: keys, options: [])
        } catch let err as NSError {
            let status = (err.domain == NSCocoaErrorDomain && err.code == NSFileReadNoPermissionError) ? 403 : 500
            throw PlatformError(err.localizedDescription, status: status)
        }

        struct Row {
            let name: String
            let path: String
            let isDir: Bool
            let size: Int64
            let mtime: Int64
        }

        var rows: [Row] = []
        rows.reserveCapacity(contents.count)
        for item in contents {
            let name = item.lastPathComponent
            if name.isEmpty || name == ".DS_Store" { continue }
            let vals = try? item.resourceValues(forKeys: Set(keys))
            var entryIsDir = vals?.isDirectory ?? false
            if vals?.isSymbolicLink == true {
                var targetIsDir: ObjCBool = false
                if fm.fileExists(atPath: item.path, isDirectory: &targetIsDir) {
                    entryIsDir = targetIsDir.boolValue
                }
            }
            let size = entryIsDir ? 0 : Int64(vals?.fileSize ?? 0)
            let mtime = Int64(vals?.contentModificationDate?.timeIntervalSince1970 ?? 0)
            rows.append(Row(name: name, path: item.standardizedFileURL.path, isDir: entryIsDir, size: size, mtime: mtime))
        }

        rows.sort { a, b in
            if a.isDir != b.isDir { return a.isDir }
            return a.name.localizedStandardCompare(b.name) == .orderedAscending
        }

        let currentPath = targetURL.path
        let parentPath = currentPath == "/" ? "" : targetURL.deletingLastPathComponent().standardizedFileURL.path
        let entries: [[String: Any]] = rows.map {
            [
                "name": $0.name,
                "path": $0.path,
                "isDir": $0.isDir,
                "size": $0.size,
                "mtime": $0.mtime
            ]
        }
        return [
            "path": currentPath,
            "parent": parentPath,
            "entries": entries
        ]
    }

    static func resolveDownload(rawPath: String) throws -> (url: URL, name: String) {
        let fm = FileManager.default
        let url = try normalizeAbsolutePath(rawPath)
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: url.path, isDirectory: &isDir) else {
            throw PlatformError("File not found.", status: 404)
        }
        guard !isDir.boolValue else {
            throw PlatformError("Cannot download a folder directly.", status: 400)
        }
        guard fm.isReadableFile(atPath: url.path) else {
            throw PlatformError("Permission denied.", status: 403)
        }
        return (url, url.lastPathComponent)
    }

    static func createUpload(
        directory rawDir: String,
        filename rawFilename: String,
        relativePath rawRelativePath: String?,
        overwrite: Bool
    ) throws -> (url: URL, handle: FileHandle) {
        let fm = FileManager.default
        let dirURL = try normalizeAbsolutePath(rawDir)
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: dirURL.path, isDirectory: &isDir), isDir.boolValue else {
            throw PlatformError("Destination folder not found.", status: 404)
        }

        let segments: [String]
        if let rawRelativePath, !rawRelativePath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            segments = try parseSafeRelativeSegments(rawRelativePath)
        } else {
            let decodedName = rawFilename.removingPercentEncoding ?? rawFilename
            let leaf = URL(fileURLWithPath: decodedName.replacingOccurrences(of: "\\", with: "/")).lastPathComponent
            segments = [try validateSegment(leaf)]
        }

        var parentURL = dirURL
        if segments.count > 1 {
            for sub in segments.dropLast() {
                parentURL = parentURL.appendingPathComponent(sub, isDirectory: true)
            }
            try fm.createDirectory(at: parentURL, withIntermediateDirectories: true)
        }

        let leafName = segments.last!
        if overwrite {
            let target = parentURL.appendingPathComponent(leafName, isDirectory: false)
            let fd = open(target.path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o644)
            guard fd >= 0 else {
                let code = errno
                throw PlatformError("Could not open destination file (\(String(cString: strerror(code)))).", status: code == EACCES ? 403 : 500)
            }
            return (target, FileHandle(fileDescriptor: fd, closeOnDealloc: true))
        }

        let ext = (leafName as NSString).pathExtension
        let stem = ext.isEmpty ? leafName : (leafName as NSString).deletingPathExtension
        for attempt in 0..<1000 {
            let candidateName: String
            if attempt == 0 {
                candidateName = leafName
            } else if ext.isEmpty {
                candidateName = "\(stem) (\(attempt))"
            } else {
                candidateName = "\(stem) (\(attempt)).\(ext)"
            }
            let candidate = parentURL.appendingPathComponent(candidateName, isDirectory: false)
            let fd = open(candidate.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o644)
            if fd >= 0 {
                return (candidate, FileHandle(fileDescriptor: fd, closeOnDealloc: true))
            }
            if errno != EEXIST {
                let code = errno
                throw PlatformError("Could not create destination file (\(String(cString: strerror(code)))).", status: code == EACCES ? 403 : 500)
            }
        }
        throw PlatformError("Too many files with the same name.", status: 409)
    }

    static func mkdir(parentPath: String, name rawName: String) throws -> [String: Any] {
        let fm = FileManager.default
        let dirURL = try normalizeAbsolutePath(parentPath)
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: dirURL.path, isDirectory: &isDir), isDir.boolValue else {
            throw PlatformError("Parent folder not found.", status: 404)
        }
        let name = try validateSegment(rawName)
        let target = dirURL.appendingPathComponent(name, isDirectory: true)
        if fm.fileExists(atPath: target.path) {
            throw PlatformError("An item with that name already exists.", status: 409)
        }
        do {
            try fm.createDirectory(at: target, withIntermediateDirectories: false)
        } catch let err as NSError {
            let status = (err.domain == NSCocoaErrorDomain && err.code == NSFileWriteNoPermissionError) ? 403 : 500
            throw PlatformError(err.localizedDescription, status: status)
        }
        return [
            "name": name,
            "path": target.standardizedFileURL.path,
            "isDir": true
        ]
    }

    static func rename(rawPath: String, newName rawNewName: String) throws -> [String: Any] {
        let fm = FileManager.default
        let srcURL = try normalizeAbsolutePath(rawPath)
        guard !isProtectedPath(srcURL) else {
            throw PlatformError("This folder cannot be renamed.", status: 403)
        }
        guard fm.fileExists(atPath: srcURL.path) else {
            throw PlatformError("Item not found.", status: 404)
        }
        let newName = try validateSegment(rawNewName)
        let dstURL = srcURL.deletingLastPathComponent().appendingPathComponent(newName)
        let sameCaseInsensitive = srcURL.path.caseInsensitiveCompare(dstURL.path) == .orderedSame
        if !sameCaseInsensitive && fm.fileExists(atPath: dstURL.path) {
            throw PlatformError("An item with that name already exists.", status: 409)
        }
        do {
            try fm.moveItem(at: srcURL, to: dstURL)
        } catch let err as NSError {
            let status = (err.domain == NSCocoaErrorDomain && err.code == NSFileWriteNoPermissionError) ? 403 : 500
            throw PlatformError(err.localizedDescription, status: status)
        }
        return [
            "name": newName,
            "path": dstURL.standardizedFileURL.path
        ]
    }

    static func delete(rawPaths: [String]) throws -> [String: Any] {
        guard !rawPaths.isEmpty else {
            throw PlatformError("No paths provided.", status: 400)
        }
        let fm = FileManager.default
        var deleted: [String] = []
        for raw in rawPaths {
            let url = try normalizeAbsolutePath(raw)
            guard !isProtectedPath(url) else {
                throw PlatformError("Protected system or home folder cannot be deleted.", status: 403)
            }
            guard fm.fileExists(atPath: url.path) else {
                throw PlatformError("Item not found: \(url.lastPathComponent)", status: 404)
            }
            do {
                try fm.trashItem(at: url, resultingItemURL: nil)
            } catch let err as NSError where err.domain == NSCocoaErrorDomain && err.code == NSFeatureUnsupportedError {
                try fm.removeItem(at: url)
            } catch let err as NSError {
                let status = (err.domain == NSCocoaErrorDomain && err.code == NSFileWriteNoPermissionError) ? 403 : 500
                throw PlatformError(err.localizedDescription, status: status)
            }
            deleted.append(url.path)
        }
        return ["deleted": deleted]
    }
}

