#pragma once

#include <windows.h>
#include <cstdint>
#include <string>
#include <vector>

namespace tv::filebrowser {

struct RootEntry {
    std::string name;
    std::string path;
    std::string kind;
};

struct RootsResult {
    std::string home;
    std::vector<RootEntry> roots;
};

struct ListEntry {
    std::string name;
    std::string path;
    bool isDir = false;
    uint64_t size = 0;
    int64_t mtime = 0;
};

struct ListResult {
    std::string path;
    std::string parent;
    std::vector<ListEntry> entries;
};

struct UploadTarget {
    HANDLE handle = INVALID_HANDLE_VALUE;
    std::wstring path;
    std::string name;
    std::string utf8Path;
};

struct DownloadTarget {
    std::wstring path;
    std::string name;
};

RootsResult getRoots();

bool listDirectory(const std::string& rawPath, ListResult& out, std::string& err, int& status);

bool resolveDownload(const std::string& rawPath, DownloadTarget& out, std::string& err, int& status);

bool createUpload(const std::string& rawDir,
                  const std::string& rawFilename,
                  const std::string& rawRelativePath,
                  bool overwrite,
                  UploadTarget& out,
                  std::string& err,
                  int& status);

bool makeDirectory(const std::string& rawParent,
                   const std::string& rawName,
                   std::string& outName,
                   std::string& outPath,
                   std::string& err,
                   int& status);

bool renameItem(const std::string& rawPath,
                const std::string& rawNewName,
                std::string& outName,
                std::string& outPath,
                std::string& err,
                int& status);

bool deleteItems(const std::vector<std::string>& rawPaths,
                 std::vector<std::string>& deletedOut,
                 std::string& err,
                 int& status);

} // namespace tv::filebrowser

