using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Win32;

namespace FigCN.Services;

public record SystemProxyBackup(
    int ProxyEnable,
    string? ProxyServer,
    string? ProxyOverride,
    string? AutoConfigURL,
    int? AutoDetect
);

public static class SystemProxyManager
{
    private const string InternetSettingsKey = @"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

    [DllImport("wininet.dll", SetLastError = true)]
    private static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);

    private const int INTERNET_OPTION_SETTINGS_CHANGED = 39;
    private const int INTERNET_OPTION_REFRESH = 37;

    public static string BackupFilePath
    {
        get
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FigCN");
            return Path.Combine(dir, "proxy-backup.json");
        }
    }

    public static bool HasBackupFile => File.Exists(BackupFilePath);

    public static bool IsSystemProxyPointingTo(string host, int port)
    {
        using var key = Registry.CurrentUser.OpenSubKey(InternetSettingsKey, false);
        if (key == null) return false;
        var enabled = Convert.ToInt32(key.GetValue("ProxyEnable", 0)) == 1;
        if (!enabled) return false;
        var server = key.GetValue("ProxyServer")?.ToString() ?? "";
        return ProxyRecovery.OwnsEndpoint(server, host, port);
    }

    public static void SetSystemProxy(string host, int port, bool reclaim = false, int? previousPort = null)
    {
        using var key = Registry.CurrentUser.OpenSubKey(InternetSettingsKey, true)
            ?? throw new InvalidOperationException("无法打开 Windows 代理注册表项。");

        // After another proxy takes ownership, restore its new settings on stop.
        if (ProxyRecovery.NeedsBackup(HasBackupFile, reclaim, IsSystemProxyPointingTo(host, previousPort ?? port)))
        {
            var backup = new SystemProxyBackup(
                ProxyEnable: Convert.ToInt32(key.GetValue("ProxyEnable", 0)),
                ProxyServer: key.GetValue("ProxyServer")?.ToString(),
                ProxyOverride: key.GetValue("ProxyOverride")?.ToString(),
                AutoConfigURL: key.GetValue("AutoConfigURL")?.ToString(),
                AutoDetect: key.GetValue("AutoDetect") is object ad ? Convert.ToInt32(ad) : null
            );
            Directory.CreateDirectory(Path.GetDirectoryName(BackupFilePath)!);
            var temp = BackupFilePath + ".tmp";
            File.WriteAllText(temp, JsonSerializer.Serialize(backup));
            File.Move(temp, BackupFilePath, overwrite: true);
        }

        key.SetValue("ProxyEnable", 1, RegistryValueKind.DWord);
        key.SetValue("ProxyServer", $"{host}:{port}", RegistryValueKind.String);
        key.SetValue("AutoDetect", 0, RegistryValueKind.DWord);
        if (key.GetValue("AutoConfigURL") != null)
        {
            key.DeleteValue("AutoConfigURL", false);
        }

        RefreshWinInet();
    }

    public static bool ReleaseIfOwned(string host, int port)
    {
        if (!HasBackupFile) return false;
        if (IsSystemProxyPointingTo(host, port))
        {
            RestoreSystemProxy();
            return true;
        }
        // External settings are already active. Retire the stale backup without
        // replaying it or leaving the next launch in crash-recovery mode.
        File.Move(BackupFilePath, BackupFilePath + ".previous", overwrite: true);
        return false;
    }

    public static void RestoreSystemProxy()
    {
        if (!HasBackupFile)
        {
            throw new FileNotFoundException("没有找到系统代理备份文件。");
        }

        var json = File.ReadAllText(BackupFilePath);
        var backup = JsonSerializer.Deserialize<SystemProxyBackup>(json)
            ?? throw new InvalidDataException("代理备份文件格式无效。");

        using var key = Registry.CurrentUser.OpenSubKey(InternetSettingsKey, true)
            ?? throw new InvalidOperationException("无法打开 Windows 代理注册表项。");

        key.SetValue("ProxyEnable", backup.ProxyEnable, RegistryValueKind.DWord);
        SetOrDeleteString(key, "ProxyServer", backup.ProxyServer);
        SetOrDeleteString(key, "ProxyOverride", backup.ProxyOverride);
        SetOrDeleteString(key, "AutoConfigURL", backup.AutoConfigURL);

        if (backup.AutoDetect.HasValue)
        {
            key.SetValue("AutoDetect", backup.AutoDetect.Value, RegistryValueKind.DWord);
        }
        else if (key.GetValue("AutoDetect") != null)
        {
            key.DeleteValue("AutoDetect", false);
        }

        RefreshWinInet();
        try { File.Delete(BackupFilePath); } catch { }
    }

    private static void SetOrDeleteString(RegistryKey key, string name, string? value)
    {
        if (!string.IsNullOrWhiteSpace(value))
        {
            key.SetValue(name, value, RegistryValueKind.String);
        }
        else if (key.GetValue(name) != null)
        {
            key.DeleteValue(name, false);
        }
    }

    private static void RefreshWinInet()
    {
        InternetSetOption(IntPtr.Zero, INTERNET_OPTION_SETTINGS_CHANGED, IntPtr.Zero, 0);
        InternetSetOption(IntPtr.Zero, INTERNET_OPTION_REFRESH, IntPtr.Zero, 0);
    }

    private static string NormalizeHost(string host) => host.Trim().ToLowerInvariant() switch
    {
        "localhost" or "127.0.0.1" or "::1" or "0.0.0.0" => "127.0.0.1",
        var h => h
    };
}
