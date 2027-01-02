using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Win32;

namespace FigCN.Services;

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

    private static SystemProxyBackup Read(RegistryKey key) => new(
        Convert.ToInt32(key.GetValue("ProxyEnable", 0)),
        key.GetValue("ProxyServer")?.ToString(),
        key.GetValue("ProxyOverride")?.ToString(),
        key.GetValue("AutoConfigURL")?.ToString(),
        key.GetValue("AutoDetect") is object ad ? Convert.ToInt32(ad) : null);

    internal static SystemProxyBackup? Snapshot()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(InternetSettingsKey, false);
            return key == null ? null : Read(key);
        }
        catch { return null; }
    }

    public static bool IsSystemProxyPointingTo(string host, int port) => Snapshot()?.Owned(host, port) == true;

    public static void SetSystemProxy(string host, int port, SystemProxyBackup expected, bool reclaim = false, int? previousPort = null)
    {
        using var key = Registry.CurrentUser.OpenSubKey(InternetSettingsKey, true)
            ?? throw new InvalidOperationException("无法打开 Windows 代理注册表项。");

        var backup = Read(key);
        if (expected != backup) throw new InvalidOperationException("网络设置已变化，已保留当前代理，请重试");
        // Reclaim snapshots the new tool, never FigCN's own endpoint.
        if (ProxyRecovery.NeedsBackup(HasBackupFile, reclaim, backup.Owned(host, previousPort ?? port)))
        {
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
        return Restore(host, port);
    }

    public static void RestoreSystemProxy() => Restore(null, 0);

    private static bool Restore(string? host, int port)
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

        if (host != null)
        {
            var restored = Read(key).RestoreOwned(host, port, backup);
            if (restored == null)
            {
                File.Move(BackupFilePath, BackupFilePath + ".previous", overwrite: true);
                return false;
            }
            backup = restored;
        }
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
        return true;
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
}
