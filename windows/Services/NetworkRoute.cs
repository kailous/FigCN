using System.Net;
using System.Net.NetworkInformation;
using System.Text.Json;

namespace FigCN.Services;

internal sealed record NetworkRoute(bool Tunnel, string? Client)
{
    private sealed record Report(string[] sources, string? client);

    internal static NetworkRoute Decode(string raw)
    {
        var report = JsonSerializer.Deserialize<Report>(raw) ?? throw new JsonException();
        var owners = new List<(IPAddress Address, bool Tunnel)>();
        try
        {
            foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (adapter.OperationalStatus != OperationalStatus.Up) continue;
                var tunnel = IsTunnel(adapter.NetworkInterfaceType, adapter.Description);
                foreach (var ip in adapter.GetIPProperties().UnicastAddresses)
                    owners.Add((ip.Address, tunnel));
            }
        }
        catch (NetworkInformationException) { owners.Clear(); } // Optional evidence only.
        return new NetworkRoute(UsesTunnel(report.sources, owners), report.client);
    }

    internal static bool IsTunnel(NetworkInterfaceType kind, string description) =>
        kind is NetworkInterfaceType.Tunnel or NetworkInterfaceType.Ppp ||
        new[] { "Wintun", "WireGuard", "TAP-Windows", "OpenVPN", "TUN Adapter", "VPN Adapter", "TUN Interface" }
            .Any(part => description.Contains(part, StringComparison.OrdinalIgnoreCase));

    internal static bool UsesTunnel(IEnumerable<string> sources, List<(IPAddress Address, bool Tunnel)> owners) =>
        sources.Any(source => IPAddress.TryParse(source, out var ip) &&
            owners.Any(row => row.Address.Equals(ip) && row.Tunnel) &&
            !owners.Any(row => row.Address.Equals(ip) && !row.Tunnel));

    internal string Label(bool proxy)
    {
        if (!proxy) return Tunnel ? "网络正常 · 已沿用 TUN / VPN" : "网络正常 · 使用系统网络";
        var name = Client == null ? "本机代理" : " " + Client;
        return Tunnel ? $"已连接{name} · 系统隧道已启用" : $"网络正常 · 已连接{name}";
    }
}
