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
            using var userRoot = new X509Store(StoreName.Root, StoreLocation.CurrentUser);
            userRoot.Open(OpenFlags.ReadOnly);
            if (userRoot.Certificates.Find(X509FindType.FindByThumbprint, target.Thumbprint, false).Count > 0)
                return true;

            using var machineRoot = new X509Store(StoreName.Root, StoreLocation.LocalMachine);
            machineRoot.Open(OpenFlags.ReadOnly);
            return machineRoot.Certificates.Find(X509FindType.FindByThumbprint, target.Thumbprint, false).Count > 0;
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

    public static (int clearedCount, List<string> errors) ClearFigmaCache()
    {
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var figmaRoot = Path.Combine(appData, "Figma");
        var profileRoot = Path.Combine(figmaRoot, "DesktopProfile");
        var cleared = 0;
        var errors = new List<string>();

        var searchRoots = new List<string>();
        if (Directory.Exists(figmaRoot))
            searchRoots.Add(figmaRoot);
        if (Directory.Exists(profileRoot))
            searchRoots.AddRange(Directory.GetDirectories(profileRoot));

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
                if (!Directory.Exists(target)) continue;
                try
                {
                    Directory.Delete(target, true);
                    Directory.CreateDirectory(target);
                    cleared++;
                }
                catch (Exception ex)
                {
                    errors.Add($"{target}: {ex.Message}");
                }
            }
        }
        return (cleared, errors);
    }
}
