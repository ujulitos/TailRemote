#include "transfer/FileBrowser.h"
#include "WinFs.h"
#include <shlobj.h>
#include <shellapi.h>
#include <algorithm>
#include <cctype>
#include <cwctype>

namespace tv::filebrowser {
namespace {

std::wstring utf8ToWide(std::string_view s) {
    if (s.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), int(s.size()), nullptr, 0);
    if (n <= 0) return {};
    std::wstring w(size_t(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), int(s.size()), w.data(), n);
    return w;
}

std::string wideToUtf8(std::wstring_view w) {
    if (w.empty()) return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), int(w.size()), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return {};
    std::string s(size_t(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), int(w.size()), s.data(), n, nullptr, nullptr);
    return s;
}

std::string percentDecode(std::string_view s) {
    std::string out;
    out.reserve(s.size());
    auto hex = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    for (size_t i = 0; i < s.size(); ++i) {
        if (s[i] == '%' && i + 2 < s.size()) {
            int hi = hex(s[i + 1]);
            int lo = hex(s[i + 2]);
            if (hi >= 0 && lo >= 0) {
                out.push_back(static_cast<char>((hi << 4) | lo));
                i += 2;
                continue;
            }
        }
        out.push_back(s[i]);
    }
    return out;
}

std::wstring knownFolder(REFKNOWNFOLDERID id) {
    PWSTR raw = nullptr;
    if (FAILED(SHGetKnownFolderPath(id, 0, nullptr, &raw)) || !raw) return {};
    std::wstring path(raw);
    CoTaskMemFree(raw);
    return fs::normalize(path);
}

std::wstring homeDir() {
    auto p = knownFolder(FOLDERID_Profile);
    if (!p.empty()) return p;
    wchar_t buf[MAX_PATH]{};
    DWORD n = GetEnvironmentVariableW(L"USERPROFILE", buf, ARRAYSIZE(buf));
    if (n > 0 && n < ARRAYSIZE(buf)) return fs::normalize(std::wstring_view(buf, n));
    return L"C:\\";
}

bool normalizeAbsolute(const std::string& raw, std::wstring& out, std::string& err, int& status) {
    if (raw.empty() || raw.find('\0') != std::string::npos) {
        err = "Invalid path.";
        status = 400;
        return false;
    }
    std::wstring w = utf8ToWide(raw);
    if (w.empty() || !fs::isAbsolute(w)) {
        err = "Invalid path.";
        status = 400;
        return false;
    }
    out = fs::normalize(w);
    return true;
}

bool validateSegment(std::wstring_view seg) {
    if (seg.empty() || seg == L"." || seg == L".." || seg.size() > 255) return false;
    if (seg.back() == L' ' || seg.back() == L'.') return false;
    for (wchar_t c : seg) {
        if (c < 0x20 || c == L'\\' || c == L'/' || c == L':' || c == L'*' ||
            c == L'?' || c == L'"' || c == L'<' || c == L'>' || c == L'|') {
            return false;
        }
    }
    std::wstring upper;
    for (wchar_t c : seg) {
        if (c == L'.') break;
        upper.push_back(static_cast<wchar_t>(towupper(c)));
    }
    if (upper == L"CON" || upper == L"PRN" || upper == L"AUX" || upper == L"NUL") return false;
    if (upper.size() == 4 &&
        (upper.starts_with(L"COM") || upper.starts_with(L"LPT")) &&
        upper[3] >= L'1' && upper[3] <= L'9') {
        return false;
    }
    return true;
}

bool isProtectedPath(const std::wstring& p) {
    if (fs::isRootPath(p)) return true;
    std::wstring norm = fs::stripTrailingSeparators(fs::normalize(p));
    std::wstring home = fs::stripTrailingSeparators(homeDir());
    if (_wcsicmp(norm.c_str(), home.c_str()) == 0) return true;
    std::wstring winDir = knownFolder(FOLDERID_Windows);
    if (!winDir.empty() && _wcsicmp(norm.c_str(), fs::stripTrailingSeparators(winDir).c_str()) == 0) return true;
    return false;
}

int64_t filetimeToUnixSeconds(const FILETIME& ft) {
    ULARGE_INTEGER uli{};
    uli.LowPart = ft.dwLowDateTime;
    uli.HighPart = ft.dwHighDateTime;
    constexpr uint64_t kEpochDiff = 116444736000000000ULL;
    if (uli.QuadPart < kEpochDiff) return 0;
    return static_cast<int64_t>((uli.QuadPart - kEpochDiff) / 10000000ULL);
}

bool iequalsLess(const std::string& a, const std::string& b) {
    size_t n = std::min(a.size(), b.size());
    for (size_t i = 0; i < n; ++i) {
        unsigned char ca = static_cast<unsigned char>(std::tolower(static_cast<unsigned char>(a[i])));
        unsigned char cb = static_cast<unsigned char>(std::tolower(static_cast<unsigned char>(b[i])));
        if (ca != cb) return ca < cb;
    }
    return a.size() < b.size();
}

} // namespace

RootsResult getRoots() {
    RootsResult res;
    std::wstring home = homeDir();
    res.home = wideToUtf8(home);

    DWORD mask = GetLogicalDrives();
    for (int i = 0; i < 26; ++i) {
        if ((mask & (1u << i)) == 0) continue;
        wchar_t drive[4] = {static_cast<wchar_t>(L'A' + i), L':', L'\\', L'\0'};
        UINT type = GetDriveTypeW(drive);
        if (type == DRIVE_UNKNOWN || type == DRIVE_NO_ROOT_DIR) continue;
        wchar_t volName[MAX_PATH]{};
        std::string label;
        if (GetVolumeInformationW(drive, volName, ARRAYSIZE(volName), nullptr, nullptr, nullptr, nullptr, 0) && volName[0] != L'\0') {
            label = wideToUtf8(volName) + " (" + char('A' + i) + ":)";
        } else {
            label = std::string(1, char('A' + i)) + ":\\";
        }
        res.roots.push_back({label, wideToUtf8(drive), "volume"});
    }
    return res;
}

bool listDirectory(const std::string& rawPath, ListResult& out, std::string& err, int& status) {
    std::wstring dir;
    if (rawPath.empty()) {
        dir = homeDir();
    } else if (!normalizeAbsolute(rawPath, dir, err, status)) {
        return false;
    }
    if (!fs::exists(dir)) {
        err = "Folder not found.";
        status = 404;
        return false;
    }
    if (!fs::isDirectory(dir)) {
        err = "Path is not a folder.";
        status = 400;
        return false;
    }

    std::wstring pattern = fs::join(dir, L"*");
    WIN32_FIND_DATAW fd{};
    HANDLE h = FindFirstFileExW(pattern.c_str(), FindExInfoBasic, &fd, FindExSearchNameMatch, nullptr, FIND_FIRST_EX_LARGE_FETCH);
    if (h == INVALID_HANDLE_VALUE) {
        DWORD le = GetLastError();
        if (le == ERROR_ACCESS_DENIED) {
            err = "Permission denied.";
            status = 403;
            return false;
        }
        if (le != ERROR_FILE_NOT_FOUND) {
            err = "Could not list folder.";
            status = 500;
            return false;
        }
    } else {
        do {
            if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
            bool isDir = (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
            std::wstring full = fs::join(dir, fd.cFileName);
            ListEntry e;
            e.name = wideToUtf8(fd.cFileName);
            e.path = wideToUtf8(full);
            e.isDir = isDir;
            e.size = isDir ? 0 : ((static_cast<uint64_t>(fd.nFileSizeHigh) << 32) | fd.nFileSizeLow);
            e.mtime = filetimeToUnixSeconds(fd.ftLastWriteTime);
            out.entries.push_back(std::move(e));
        } while (FindNextFileW(h, &fd));
        FindClose(h);
    }

    std::sort(out.entries.begin(), out.entries.end(), [](const ListEntry& a, const ListEntry& b) {
        if (a.isDir != b.isDir) return a.isDir;
        return iequalsLess(a.name, b.name);
    });

    out.path = wideToUtf8(dir);
    if (fs::isRootPath(dir)) {
        out.parent.clear();
    } else {
        out.parent = wideToUtf8(fs::parentPath(dir));
    }
    return true;
}

bool resolveDownload(const std::string& rawPath, DownloadTarget& out, std::string& err, int& status) {
    std::wstring full;
    if (!normalizeAbsolute(rawPath, full, err, status)) return false;
    if (!fs::exists(full)) {
        err = "File not found.";
        status = 404;
        return false;
    }
    if (fs::isDirectory(full)) {
        err = "Cannot download a folder directly.";
        status = 400;
        return false;
    }
    out.path = full;
    out.name = wideToUtf8(fs::filename(full));
    return true;
}

bool createUpload(const std::string& rawDir,
                  const std::string& rawFilename,
                  const std::string& rawRelativePath,
                  bool overwrite,
                  UploadTarget& out,
                  std::string& err,
                  int& status) {
    std::string decodedDir = percentDecode(rawDir);
    std::wstring dir;
    if (!normalizeAbsolute(decodedDir, dir, err, status)) return false;
    if (!fs::isDirectory(dir)) {
        err = "Destination folder not found.";
        status = 404;
        return false;
    }

    std::vector<std::wstring> segments;
    if (!rawRelativePath.empty()) {
        std::wstring rel = utf8ToWide(percentDecode(rawRelativePath));
        if (rel.empty() || fs::isAbsolute(rel) || fs::isSep(rel[0]) || (rel.size() >= 2 && rel[1] == L':')) {
            err = "Invalid relative path.";
            status = 400;
            return false;
        }
        size_t pos = 0;
        while (pos < rel.size()) {
            while (pos < rel.size() && fs::isSep(rel[pos])) ++pos;
            if (pos >= rel.size()) break;
            size_t end = pos;
            while (end < rel.size() && !fs::isSep(rel[end])) ++end;
            std::wstring seg = rel.substr(pos, end - pos);
            if (!validateSegment(seg)) {
                err = "Invalid relative path.";
                status = 400;
                return false;
            }
            segments.push_back(std::move(seg));
            pos = end;
        }
        if (segments.empty() || segments.size() > 32) {
            err = "Invalid relative path.";
            status = 400;
            return false;
        }
    } else {
        std::wstring name = fs::filename(utf8ToWide(percentDecode(rawFilename)));
        if (!validateSegment(name)) {
            err = "Invalid file name.";
            status = 400;
            return false;
        }
        segments.push_back(std::move(name));
    }

    std::wstring parent = dir;
    for (size_t i = 0; i + 1 < segments.size(); ++i) {
        parent = fs::join(parent, segments[i]);
    }
    if (segments.size() > 1 && !fs::createDirectories(parent)) {
        err = "Could not create destination folder.";
        status = 500;
        return false;
    }

    const std::wstring& leaf = segments.back();
    if (overwrite) {
        std::wstring target = fs::join(parent, leaf);
        HANDLE h = CreateFileW(target.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                               CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) {
            DWORD le = GetLastError();
            err = "Could not open destination file.";
            status = (le == ERROR_ACCESS_DENIED) ? 403 : 500;
            return false;
        }
        out.handle = h;
        out.path = target;
        out.name = wideToUtf8(leaf);
        out.utf8Path = wideToUtf8(target);
        return true;
    }

    std::wstring stem = fs::stem(leaf);
    std::wstring ext = fs::extension(leaf);
    for (int attempt = 0; attempt < 1000; ++attempt) {
        std::wstring candidateName = (attempt == 0)
            ? leaf
            : (stem + L" (" + std::to_wstring(attempt) + L")" + ext);
        std::wstring candidate = fs::join(parent, candidateName);
        HANDLE h = CreateFileW(candidate.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                               CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h != INVALID_HANDLE_VALUE) {
            out.handle = h;
            out.path = candidate;
            out.name = wideToUtf8(candidateName);
            out.utf8Path = wideToUtf8(candidate);
            return true;
        }
        DWORD le = GetLastError();
        if (le != ERROR_FILE_EXISTS && le != ERROR_ALREADY_EXISTS) {
            err = "Could not create destination file.";
            status = (le == ERROR_ACCESS_DENIED) ? 403 : 500;
            return false;
        }
    }
    err = "Too many files with the same name.";
    status = 409;
    return false;
}

bool makeDirectory(const std::string& rawParent,
                   const std::string& rawName,
                   std::string& outName,
                   std::string& outPath,
                   std::string& err,
                   int& status) {
    std::wstring parent;
    if (!normalizeAbsolute(rawParent, parent, err, status)) return false;
    if (!fs::isDirectory(parent)) {
        err = "Parent folder not found.";
        status = 404;
        return false;
    }
    std::wstring name = utf8ToWide(rawName);
    if (!validateSegment(name)) {
        err = "Invalid folder name.";
        status = 400;
        return false;
    }
    std::wstring target = fs::join(parent, name);
    if (fs::exists(target)) {
        err = "An item with that name already exists.";
        status = 409;
        return false;
    }
    if (!CreateDirectoryW(target.c_str(), nullptr)) {
        DWORD le = GetLastError();
        err = "Could not create folder.";
        status = (le == ERROR_ACCESS_DENIED) ? 403 : 500;
        return false;
    }
    outName = wideToUtf8(name);
    outPath = wideToUtf8(target);
    return true;
}

bool renameItem(const std::string& rawPath,
                const std::string& rawNewName,
                std::string& outName,
                std::string& outPath,
                std::string& err,
                int& status) {
    std::wstring src;
    if (!normalizeAbsolute(rawPath, src, err, status)) return false;
    if (isProtectedPath(src)) {
        err = "This folder cannot be renamed.";
        status = 403;
        return false;
    }
    if (!fs::exists(src)) {
        err = "Item not found.";
        status = 404;
        return false;
    }
    std::wstring newName = utf8ToWide(rawNewName);
    if (!validateSegment(newName)) {
        err = "Invalid name.";
        status = 400;
        return false;
    }
    std::wstring dst = fs::join(fs::parentPath(src), newName);
    bool sameCaseInsensitive = (_wcsicmp(src.c_str(), dst.c_str()) == 0);
    if (!sameCaseInsensitive && fs::exists(dst)) {
        err = "An item with that name already exists.";
        status = 409;
        return false;
    }
    if (!MoveFileW(src.c_str(), dst.c_str())) {
        DWORD le = GetLastError();
        err = "Could not rename item.";
        status = (le == ERROR_ACCESS_DENIED) ? 403 : 500;
        return false;
    }
    outName = wideToUtf8(newName);
    outPath = wideToUtf8(dst);
    return true;
}

bool deleteItems(const std::vector<std::string>& rawPaths,
                 std::vector<std::string>& deletedOut,
                 std::string& err,
                 int& status) {
    if (rawPaths.empty()) {
        err = "No paths provided.";
        status = 400;
        return false;
    }
    for (const auto& raw : rawPaths) {
        std::wstring target;
        if (!normalizeAbsolute(raw, target, err, status)) return false;
        if (isProtectedPath(target)) {
            err = "Protected system or home folder cannot be deleted.";
            status = 403;
            return false;
        }
        if (!fs::exists(target)) {
            err = "Item not found.";
            status = 404;
            return false;
        }
        // Double-null-terminated string required by SHFileOperationW.
        std::wstring from = target;
        from.push_back(L'\0');
        from.push_back(L'\0');
        SHFILEOPSTRUCTW op{};
        op.wFunc = FO_DELETE;
        op.pFrom = from.c_str();
        op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT;
        int rc = SHFileOperationW(&op);
        if (rc != 0 || op.fAnyOperationsAborted) {
            err = "Could not move item to Recycle Bin.";
            status = (rc == ERROR_ACCESS_DENIED) ? 403 : 500;
            return false;
        }
        deletedOut.push_back(wideToUtf8(target));
    }
    return true;
}

} // namespace tv::filebrowser

