using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Threading;

namespace FigCN.Services;

internal static class UpdateInstaller
{
    // Preserve unrelated files in portable installations. Journal only files we replace.
    private const string Install = """
        $ErrorActionPreference = 'Stop'
        $parent = Get-Process -Id $env:FIGCN_PARENT -ErrorAction SilentlyContinue
        if ($parent -and !$parent.WaitForExit(60000)) { exit 1 }
        $source = $env:FIGCN_SOURCE
        $target = $env:FIGCN_TARGET
        $backup = Join-Path $env:FIGCN_TEMP 'previous'
        $changes = [System.Collections.Stack]::new()
        try {
            foreach ($file in (Get-ChildItem -LiteralPath $source -Recurse -File -Force)) {
                $rel = $file.FullName.Substring($source.Length + 1)
                $dest = Join-Path $target $rel
                $old = Join-Path $backup $rel
                [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
                if ([IO.File]::Exists($dest)) {
                    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($old)) | Out-Null
                    [IO.File]::Copy($dest, $old)
                }
                $changes.Push(@{dest=$dest; old=$old})
                [IO.File]::Copy($file.FullName, $dest, $true)
            }
            Start-Process -FilePath (Join-Path $target 'FigCN.exe') -WorkingDirectory $target
        } catch {
            $why = $_.Exception.Message
            $restored = $true
            foreach ($item in $changes) {
                try {
                    if ([IO.File]::Exists($item.old)) {
                        [IO.File]::Copy($item.old, $item.dest, $true)
                    } else { [IO.File]::Delete($item.dest) }
                } catch { $restored = $false }
            }
            Add-Type -AssemblyName PresentationFramework
            [System.Windows.MessageBox]::Show("更新失败，备份保留在 $backup。请检查安装目录或重新下载完整包。 $why", 'FigCN')
            if ($restored) { Start-Process -FilePath (Join-Path $target 'FigCN.exe') -WorkingDirectory $target }
            exit 1
        }
        Remove-Item -LiteralPath $env:FIGCN_TEMP -Recurse -Force
        """;

    internal static async Task DownloadAsync(HttpClient client, string url, string zipPath)
    {
        // ResponseHeadersRead ends the HttpClient timeout as soon as the headers arrive.
        using var deadline = new CancellationTokenSource(client.Timeout);
        using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
        response.EnsureSuccessStatusCode();
        await using var stream = await response.Content.ReadAsStreamAsync(deadline.Token);
        await using var file = File.Create(zipPath);
        await stream.CopyToAsync(file, deadline.Token);
    }

    internal static void ValidatePackage(string source)
    {
        foreach (var file in new[] { "FigCN.exe", "figcn-core.exe", "plugin-bridge/code.js", "plugin-bridge/ui.html", "plugin-bridge/manifest.json" })
        {
            var info = new FileInfo(Path.Combine(source, file));
            if (!info.Exists || info.Length == 0) throw new InvalidDataException($"更新包缺少有效的 {file}");
        }
    }

    internal static void Launch(string source, string temp)
    {
        ValidatePackage(source);
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"))
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = AppContext.BaseDirectory
        };
        start.ArgumentList.Add("-NoProfile");
        start.ArgumentList.Add("-NonInteractive");
        start.ArgumentList.Add("-Command");
        start.ArgumentList.Add(Install);
        start.Environment["FIGCN_PARENT"] = Environment.ProcessId.ToString();
        start.Environment["FIGCN_SOURCE"] = source;
        start.Environment["FIGCN_TARGET"] = AppContext.BaseDirectory;
        start.Environment["FIGCN_TEMP"] = temp;
        using var child = Process.Start(start) ?? throw new InvalidOperationException("无法启动更新程序");
    }
}
