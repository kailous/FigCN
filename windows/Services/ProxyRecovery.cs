using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;

namespace FigCN.Services;

internal sealed class ProxyRecovery
{
    private long? _first;
    private int _count;
    private long _nextCheck;

    internal static HttpClient UpdateClient(Uri? listener, TimeSpan timeout)
    {
        // A running core already knows the verified upstream, including SOCKS/auth.
        // Do not reuse the process-wide default proxy after a system proxy change.
        IWebProxy route = listener == null ? WebRequest.GetSystemWebProxy() : new WebProxy(listener);
        return new HttpClient(new HttpClientHandler { Proxy = route, UseProxy = true }) { Timeout = timeout };
    }

    internal static bool NeedsBackup(bool existing, bool reclaim, bool ownsPrevious) =>
        !existing || (reclaim && !ownsPrevious);

    internal static bool OwnsEndpoint(string server, string host, int port)
    {
        var target = host.Trim().ToLowerInvariant() switch
        {
            "localhost" or "127.0.0.1" or "::1" or "0.0.0.0" => "127.0.0.1",
            var h => h
        };
        var entries = server.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        return entries.Length > 0 && entries.All(entry =>
        {
            var address = entry[(entry.IndexOf('=') + 1)..].Trim();
            return address.Equals($"{target}:{port}", StringComparison.OrdinalIgnoreCase)
                || address.Equals($"{host}:{port}", StringComparison.OrdinalIgnoreCase);
        });
    }

    internal static string Sanitize(string line) =>
        Regex.Replace(line, @"(?i)\b(https?://(?:[a-z0-9-]+\.)*figma\.com)(?:[/?#][^\s]*)?", "$1/…");

    internal static bool IsConnectFailure(string line) =>
        line.Contains("上游 ") && line.Contains("失败") &&
        (line.Contains("连接 HTTP 上游 ") || line.Contains("连接 SOCKS5 上游 ") ||
         line.Contains("连接 SOCKS4 上游 "));

    internal (bool log, bool check, int suppressed) Observe(long now)
    {
        int suppressed = 0;
        if (!_first.HasValue || now - _first >= 10000)
        {
            suppressed = Math.Max(0, _count - 1);
            _count = 0;
            _first = now;
        }
        _count++;
        var check = _count >= 3 && now >= _nextCheck;
        if (check) _nextCheck = now + 30000;
        return (_count == 1, check, suppressed);
    }
}
