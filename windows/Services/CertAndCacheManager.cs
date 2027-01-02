using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography.X509Certificates;

namespace FigCN.Services;

public static class CertAndCacheManager
{
    public static string DefaultCertPath
    {
        get
        {
            var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            return Path.Combine(home, ".figcn", "ca", "figcn-ca.cer");
        }
    }

    public static bool IsCATrusted()
    {
        if (!File.Exists(DefaultCertPath)) return false;
        try
        {
            using var target = new X509Certificate2(DefaultCertPath);
            using var chain = new X509Chain();
            chain.ChainPolicy.DisableCertificateDownloads = true;
            chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck; // 本地自签根，无远端吊销服务
            return chain.Build(target) && chain.ChainElements.Count == 1
                && chain.ChainElements[0].Certificate.RawData.AsSpan().SequenceEqual(target.RawData);
        }
        catch
        {
            return false;
        }
    }

    public static string InstallCA(string certPath)
    {
        using var cert = new X509Certificate2(certPath);
        using var store = new X509Store(StoreName.Root, StoreLocation.CurrentUser);
        store.Open(OpenFlags.ReadWrite);
        if (store.Certificates.Find(X509FindType.FindByThumbprint, cert.Thumbprint, false).Count == 0)
        {
            store.Add(cert);
        }
        return "证书已导入当前用户受信任根证书颁发机构。";
    }

    private static IEnumerable<string> CacheDirectories(string? rootPath)
    {
        var figmaRoot = rootPath ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Figma");
        static bool Regular(string path) => Directory.Exists(path) && !File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint);
        var profileRoot = Path.Combine(figmaRoot, "DesktopProfile");
        if (!Regular(figmaRoot)) yield break;
        var searchRoots = new List<string>();
        if (Directory.Exists(figmaRoot))
            searchRoots.Add(figmaRoot);
        if (Regular(profileRoot))
            searchRoots.AddRange(Directory.GetDirectories(profileRoot).Where(Regular));

        var cacheSubpaths = new[]
        {
            "Cache",
            "Code Cache",
            Path.Combine("Service Worker", "CacheStorage"),
            Path.Combine("Service Worker", "ScriptCache"),
        };

        foreach (var root in searchRoots)
        {
            foreach (var sub in cacheSubpaths)
            {
                var target = Path.Combine(root, sub);
                if (Regular(target) && Regular(Path.GetDirectoryName(target)!)) yield return target;
            }
        }
    }

    public static bool HasFigmaCache(string? rootPath = null)
    {
        try { return CacheDirectories(rootPath).Any(dir => Directory.EnumerateFileSystemEntries(dir).Any()); }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    public static (int clearedCount, List<string> errors) ClearFigmaCache(string? rootPath = null)
    {
        var cleared = 0;
        var errors = new List<string>();
        foreach (var target in CacheDirectories(rootPath))
        {
            try
            {
                Directory.Delete(target, true);
                Directory.CreateDirectory(target);
                cleared++;
            }
            catch (Exception ex) { errors.Add($"{target}: {ex.Message}"); }
        }
        return (cleared, errors);
    }
}
