using System.Text.Json.Serialization;

namespace FigCN.Services;

[JsonConverter(typeof(JsonStringEnumConverter<ProxyMode>))]
public enum ProxyMode { Automatic, Direct, Manual }

internal sealed class ProxyConflictWindow
{
    private readonly Queue<long> _events = new();
    private bool _pending;
    private long? _lastSuccess;

    internal bool ConfirmedRecovery(long now)
    {
        if (!_pending) return false;
        _pending = false;
        var repeated = _lastSuccess.HasValue && now - _lastSuccess.Value < 60000;
        _lastSuccess = now;
        return repeated;
    }

    internal bool AllowRecovery(long now)
    {
        while (_events.TryPeek(out var first) && now - first >= 60000) _events.Dequeue();
        _events.Enqueue(now);
        _pending = _events.Count < 3;
        return _pending;
    }
}

public record SystemProxyBackup(int ProxyEnable, string? ProxyServer, string? ProxyOverride,
    string? AutoConfigURL, int? AutoDetect)
{
    internal static ProxyMode Migrate(bool enabled, bool discovered, string address) =>
        enabled && !discovered && !string.IsNullOrWhiteSpace(address) ? ProxyMode.Manual :
        !enabled && !string.IsNullOrEmpty(address) ? ProxyMode.Direct : ProxyMode.Automatic;

    internal bool Owned(string host, int port) => ProxyEnable == 1 && string.IsNullOrWhiteSpace(AutoConfigURL)
        && AutoDetect != 1 && ProxyRecovery.OwnsEndpoint(ProxyServer ?? "", host, port);

    // Only revert fields FigCN took over. Keep changes to PAC, discovery
    // and exclusions that another tool made during this session.
    internal SystemProxyBackup? RestoreOwned(string host, int port, SystemProxyBackup original)
    {
        if (ProxyEnable != 1 || !ProxyRecovery.OwnsEndpoint(ProxyServer ?? "", host, port)) return null;
        return original with {
            ProxyOverride = ProxyOverride,
            AutoConfigURL = string.IsNullOrWhiteSpace(AutoConfigURL) ? original.AutoConfigURL : AutoConfigURL,
            AutoDetect = AutoDetect == 0 ? original.AutoDetect : AutoDetect
        };
    }

    internal string Route(int selfPort)
    {
        if (AutoDetect == 1 || !string.IsNullOrWhiteSpace(AutoConfigURL))
            throw new InvalidOperationException("系统正在使用自动配置，请在设置中手动指定上游");
        if (ProxyEnable == 0) return "";
        const string invalid = "仅自动串联本机代理，请在设置中手动指定上游";
        string? http = null, socks = null;
        foreach (var entry in (ProxyServer ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var split = entry.IndexOf('=');
            var kind = split < 0 ? "" : entry[..split].Trim().ToLowerInvariant();
            if (kind is not ("" or "http" or "https" or "socks" or "socks5")) continue;
            var value = entry[(split + 1)..].Trim();
            if (!value.Contains("://")) value = (kind.StartsWith("socks") ? "socks5://" : "http://") + value;
            if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
                uri.Scheme is not ("http" or "socks5") || uri.Host is not ("127.0.0.1" or "localhost" or "[::1]") ||
                uri.UserInfo != "" || uri.AbsolutePath is not ("" or "/") || uri.Query != "" || uri.Fragment != "" || uri.Port <= 0)
                throw new InvalidOperationException(invalid);
            if (uri.Port == selfPort)
                throw new InvalidOperationException("系统代理指向 FigCN 端口，请先恢复系统代理或更换端口");
            var route = $"{uri.Scheme}://{uri.Host}:{uri.Port}";
            if (kind.StartsWith("socks")) { socks = route; continue; }
            if (http != null && route != http)
                throw new InvalidOperationException("HTTP 和 HTTPS 代理不同，请手动指定上游");
            http = route;
        }
        return http ?? socks ?? throw new InvalidOperationException(invalid);
    }
}
