using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace FigCN.Services;

public sealed class CoreProcessManager
{
    private Process? _process;
    private readonly object _lock = new();

    public static string? ResolveCoreBinary()
    {
        var procDir = Path.GetDirectoryName(Environment.ProcessPath);
        if (!string.IsNullOrEmpty(procDir))
        {
            var besideExe = Path.Combine(procDir, "figcn-core.exe");
            if (File.Exists(besideExe)) return besideExe;
        }

        var bundled = Path.Combine(AppContext.BaseDirectory, "figcn-core.exe");
        if (File.Exists(bundled)) return bundled;

        var cwd = Path.Combine(Environment.CurrentDirectory, "figcn-core.exe");
        if (File.Exists(cwd)) return cwd;

        var dev = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "core", "target", "release", "figcn-core.exe"));
        if (File.Exists(dev)) return dev;

        return null;
    }

    private const string MissingCoreMessage =
        "未找到 figcn-core.exe 内核文件。请先将压缩包完整解压后再运行 FigCN.exe，并确认 figcn-core.exe 未被杀毒软件隔离。";

    public void Start(
        string host,
        int port,
        string? upstream,
        bool fastDirect,
        bool enhancePluginSearch,
        bool enhanceFontPicker,
        bool enhanceUi3Toolbar,
        bool enhancePluginSidebar,
        bool mcpEnabled,
        int mcpPort,
        Action<string> onLog,
        Action<int> onReady,
        Action<int> onExit)
    {
        var bin = ResolveCoreBinary() ?? throw new FileNotFoundException(MissingCoreMessage);
        Stop();

        var psi = new ProcessStartInfo
        {
            FileName = bin,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
            WorkingDirectory = Path.GetDirectoryName(bin) ?? AppContext.BaseDirectory
        };
        psi.ArgumentList.Add("serve");
        psi.ArgumentList.Add("--auto-port");
        psi.ArgumentList.Add("--host");
        psi.ArgumentList.Add(host);
        psi.ArgumentList.Add("--port");
        psi.ArgumentList.Add(port.ToString());
        if (!string.IsNullOrWhiteSpace(upstream))
        {
            psi.ArgumentList.Add("--upstream");
            psi.ArgumentList.Add(upstream.Trim());
        }
        if (fastDirect)
        {
            psi.ArgumentList.Add("--fast-direct");
        }
        if (enhancePluginSearch)
        {
            psi.ArgumentList.Add("--enhance-plugin-search");
        }
        if (enhanceFontPicker)
        {
            psi.ArgumentList.Add("--enhance-font-picker");
        }
        if (enhanceUi3Toolbar)
        {
            psi.ArgumentList.Add("--enhance-ui3-toolbar");
        }
        if (enhancePluginSidebar)
        {
            psi.ArgumentList.Add("--enhance-plugin-sidebar");
        }
        if (mcpEnabled)
        {
            psi.ArgumentList.Add("--mcp");
            psi.ArgumentList.Add("--mcp-port");
            psi.ArgumentList.Add(mcpPort.ToString());
        }

        var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
        var readyFired = 0;

        void HandleLine(string? line, bool stdout)
        {
            if (string.IsNullOrEmpty(line)) return;
            onLog(line);
            if (stdout && line.StartsWith("[FigCN] READY ", StringComparison.Ordinal) &&
                int.TryParse(line[(line.LastIndexOf(':') + 1)..], out var actualPort) &&
                actualPort is >= 1 and <= 65535 &&
                Interlocked.Exchange(ref readyFired, 1) == 0)
            {
                onReady(actualPort);
            }
        }

        proc.OutputDataReceived += (_, e) => HandleLine(e.Data, true);
        proc.ErrorDataReceived += (_, e) => HandleLine(e.Data, false);
        proc.Exited += (_, _) =>
        {
            int code = 0;
            try { code = proc.ExitCode; } catch { }
            lock (_lock)
            {
                if (_process == proc) _process = null;
            }
            onExit(code);
        };

        proc.Start();
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();

        lock (_lock)
        {
            _process = proc;
        }
    }

    public void Stop()
    {
        Process? target;
        lock (_lock)
        {
            target = _process;
            _process = null;
        }
        if (target == null) return;
        try
        {
            if (!target.HasExited)
            {
                target.Kill(entireProcessTree: true);
                target.WaitForExit(1500);
            }
        }
        catch { }
    }

    public static async Task<string> RunOneShotAsync(params string[] args)
    {
        var bin = ResolveCoreBinary() ?? throw new FileNotFoundException(MissingCoreMessage);
        var psi = new ProcessStartInfo
        {
            FileName = bin,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        foreach (var a in args) psi.ArgumentList.Add(a);

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("无法启动 figcn-core.exe");
        var stdoutTask = proc.StandardOutput.ReadToEndAsync();
        var stderrTask = proc.StandardError.ReadToEndAsync();
        await proc.WaitForExitAsync();

        var stdout = (await stdoutTask).Trim();
        var stderr = (await stderrTask).Trim();
        if (proc.ExitCode != 0)
        {
            throw new InvalidOperationException(args.Length > 0 && args[0] == "update-cache"
                ? stdout + "\n" + stderr : (string.IsNullOrEmpty(stderr) ? stdout : stderr));
        }
        return stdout;
    }
}
