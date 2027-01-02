using System.Net;
using System.Net.Sockets;
using System.Text;
using FigCN.Services;

static void Check(bool ok) { if (!ok) throw new Exception("Proxy recovery assertion failed"); }
static Uri Endpoint(TcpListener l) => new($"http://127.0.0.1:{((IPEndPoint)l.LocalEndpoint).Port}");
static async Task Exchange(TcpListener listener)
{
    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
    using var client = ProxyRecovery.UpdateClient(Endpoint(listener),TimeSpan.FromSeconds(4));
    var request = client.GetStringAsync("http://updates.invalid/version.json");
    using var incoming = await listener.AcceptTcpClientAsync(timeout.Token);
    var stream = incoming.GetStream();
    using var reader = new StreamReader(stream);
    Check((await reader.ReadLineAsync(timeout.Token))!.StartsWith("GET http://updates.invalid/version.json "));
    while (await reader.ReadLineAsync(timeout.Token) is {Length: > 0}) {}
    await stream.WriteAsync(Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK"));
    Check(await request == "OK");
}
Check(ProxyRecovery.OwnsEndpoint("127.0.0.1:2333", "localhost", 2333));
Check(!ProxyRecovery.OwnsEndpoint("127.0.0.1:7890", "127.0.0.1", 2333));
Check(!ProxyRecovery.OwnsEndpoint("http=127.0.0.1:2333;https=127.0.0.1:7890", "127.0.0.1", 2333));
Check(!ProxyRecovery.OwnsEndpoint("", "localhost", 2333));
Check(!ProxyRecovery.NeedsBackup(true, true, ProxyRecovery.OwnsEndpoint("127.0.0.1:8080", "localhost", 8080)));
Check(ProxyRecovery.NeedsBackup(true, true, ProxyRecovery.OwnsEndpoint("127.0.0.1:9001", "localhost", 8080)));
Check(ProxyRecovery.NeedsBackup(false, false, false));
using var first = new TcpListener(IPAddress.Loopback,0);
using var second = new TcpListener(IPAddress.Loopback,0);
first.Start();
second.Start();
var old = Endpoint(first);
HttpClient.DefaultProxy = new WebProxy(old);
await Exchange(first);
first.Stop();
using (var dead = ProxyRecovery.UpdateClient(old,TimeSpan.FromSeconds(2)))
{
    try { await dead.GetStringAsync("http://updates.invalid/version.json"); Check(false); }
    catch (HttpRequestException) {}
    // Windows may reach HttpClient.Timeout before reporting connection refused.
    catch (TaskCanceledException ex) when (ex.InnerException is TimeoutException) {}
}
await Exchange(second);
var guard = new ProxyRecovery();
var errors = Enumerable.Range(0,54).Select(i => guard.Observe(i*10)).ToList();
Check(errors.Count(e=>e.log)==1 && errors.Count(e=>e.check)==1);
Check(guard.Observe(11000).suppressed==53);
Check(!guard.Observe(11001).check && !guard.Observe(11002).check);
Check(ProxyRecovery.IsConnectFailure("连接 HTTP 上游 127.0.0.1:12345 失败"));
Check(!ProxyRecovery.IsConnectFailure("隧道透传失败 (os error 10054)"));
Check(ProxyRecovery.Sanitize("https://www.figma.com/file/id?fuid=secret -> https://cdn.figma.com/a") ==
    "https://www.figma.com/… -> https://cdn.figma.com/…");
Console.WriteLine("Stale default proxy, port switch, failure limiting and URL redaction passed");

var working = Directory.CreateTempSubdirectory("figcn-update-test");
try
{
    var file = Path.Combine(working.FullName, "download.zip");
    using var stalled = new TcpListener(IPAddress.Loopback, 0);
    stalled.Start();
    using var client = new HttpClient(new HttpClientHandler { UseProxy = false })
        { Timeout = TimeSpan.FromSeconds(1) };
    var download = UpdateInstaller.DownloadAsync(client, Endpoint(stalled).ToString(), file);
    using var connection = await stalled.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(3));
    await connection.GetStream().WriteAsync("HTTP/1.1 200 OK\r\nContent-Length: 200\r\n\r\nX"u8.ToArray());
    try { await download.WaitAsync(TimeSpan.FromSeconds(4)); Check(false); }
    catch (OperationCanceledException) { Check(File.Exists(file)); }
    File.WriteAllText(Path.Combine(working.FullName, "FigCN.exe"), "fixture");
    try { UpdateInstaller.ValidatePackage(working.FullName); Check(false); }
    catch (InvalidDataException) { }
    Directory.CreateDirectory(Path.Combine(working.FullName, "plugin-bridge"));
    foreach (var name in new[]{"figcn-core.exe","plugin-bridge/code.js","plugin-bridge/ui.html","plugin-bridge/manifest.json"})
        File.WriteAllText(Path.Combine(working.FullName, name), "fixture");
    UpdateInstaller.ValidatePackage(working.FullName);
    Console.WriteLine("Stalled response body and missing update components passed");
}
finally { working.Delete(recursive: true); }

var translation = new TranslationCheck();
foreach (var (signal, stage) in new[] {
    ("unavailable", TranslationStage.Unavailable), ("ready", TranslationStage.Waiting),
    ("online", TranslationStage.Waiting), ("zh extra", TranslationStage.Waiting),
    ("served", TranslationStage.Served), ("unknown", TranslationStage.Unknown), ("en", TranslationStage.English),
    ("zh", TranslationStage.Chinese), ("offline", TranslationStage.Chinese),
    ("editor", TranslationStage.Waiting), ("offline", TranslationStage.Offline),
    ("unmatched", TranslationStage.Unmatched), ("en", TranslationStage.Unmatched),
    ("served", TranslationStage.Served)
}) {
    translation.Record("[FigCN] CHECK " + signal);
    Check(translation.Stage == stage);
}
var profile = Directory.CreateTempSubdirectory();
try
{
    var cache = Directory.CreateDirectory(Path.Combine(profile.FullName, "DesktopProfile", "one", "Cache"));
    var document = Path.Combine(profile.FullName, "saved.fig");
    File.WriteAllText(document, "fixture");
    Check(!CertAndCacheManager.HasFigmaCache(profile.FullName));
    File.WriteAllText(Path.Combine(cache.FullName, "old"), "fixture");
    Check(CertAndCacheManager.HasFigmaCache(profile.FullName));
    Check(CertAndCacheManager.ClearFigmaCache(profile.FullName).clearedCount == 1);
    Check(!CertAndCacheManager.HasFigmaCache(profile.FullName) && File.Exists(document));
}
finally { profile.Delete(true); }
Console.WriteLine("Translation states and isolated profile cleanup passed");

var proxy = new SystemProxyBackup(1, "127.0.0.1:7890", null, null, 0);
Check(proxy.Route(8080) == "http://127.0.0.1:7890");
Check((proxy with {ProxyEnable=0}).Route(8080) == "");
Check((proxy with {ProxyServer="socks=[::1]:1080"}).Route(8080) == "socks5://[::1]:1080");
Check((proxy with {ProxyServer="http=127.0.0.1:7890;https=127.0.0.1:7890"}).Route(8080) == proxy.Route(8080));
var ours = proxy with {ProxyServer="127.0.0.1:8080"};
var latest = proxy with {ProxyServer="127.0.0.1:9001"};
Check(ours.RestoreOwned("127.0.0.1", 8080, latest) == latest);
Check(latest.RestoreOwned("127.0.0.1", 8080, proxy) == null);
Check((ours with {ProxyEnable=0}).RestoreOwned("127.0.0.1", 8080, proxy) == null);
var pac = ours with {AutoConfigURL="https://example.invalid/pac",ProxyOverride="localhost"};
Check(!pac.Owned("127.0.0.1",8080));
Check(pac.RestoreOwned("127.0.0.1",8080,proxy) == pac with { ProxyServer=proxy.ProxyServer });
foreach (var bad in new[] { proxy with {AutoDetect=1}, proxy with {ProxyServer=null}, proxy with {AutoConfigURL="http://example.invalid/proxy.pac"},
    proxy with {ProxyServer="127.0.0.1:8080"}, proxy with {ProxyServer="http=localhost:7890;https=localhost:7891"},
    proxy with {ProxyServer="proxy.example:7890"} })
{
    try { bad.Route(8080); Check(false); } catch (InvalidOperationException) {}
}
Check(SystemProxyBackup.Migrate(false,false,"") == ProxyMode.Automatic);
Check(SystemProxyBackup.Migrate(true,false,"localhost:8888") == ProxyMode.Manual);
Check(SystemProxyBackup.Migrate(false,true,"saved") == ProxyMode.Direct);
var limit = new ProxyConflictWindow();
Check(limit.AllowRecovery(0) && limit.AllowRecovery(11000) && !limit.AllowRecovery(55000) && limit.AllowRecovery(72000));
Console.WriteLine("Active proxy selection, old settings and conflict limit passed");

var interfaces = new List<(IPAddress, bool)> { (IPAddress.Parse("10.1.0.8"), true), (IPAddress.Parse("192.168.0.1"), false) };
Check(NetworkRoute.UsesTunnel(["10.1.0.8"], interfaces));
Check(!NetworkRoute.UsesTunnel(["192.168.0.1"], interfaces));
Check(!NetworkRoute.UsesTunnel(["10.1.0.2"], interfaces));
interfaces.Add((IPAddress.Parse("10.1.0.8"), false));
Check(!NetworkRoute.UsesTunnel(["10.1.0.8"], interfaces));
Check(NetworkRoute.IsTunnel(System.Net.NetworkInformation.NetworkInterfaceType.Tunnel, "unbranded"));
Check(NetworkRoute.IsTunnel(System.Net.NetworkInformation.NetworkInterfaceType.Ethernet, "Wintun Userspace Tunnel"));
Check(!NetworkRoute.IsTunnel(System.Net.NetworkInformation.NetworkInterfaceType.Ethernet, "Virtual Ethernet"));
Check(NetworkRoute.Decode("""{"sources":[],"client":"Surge"}""").Label(true).Contains("Surge"));
Check(new NetworkRoute(true, null).Label(false).Contains("TUN"));
Check(new NetworkRoute(true, "Surge").Label(true).Contains("系统隧道"));
Console.WriteLine("Route interface matching, mixed mode and dormant adapter checks passed");

var reminders = new ProxyConflictWindow();
Check(!reminders.ConfirmedRecovery(0));
Check(reminders.AllowRecovery(1000) && !reminders.ConfirmedRecovery(2000));
Check(!reminders.ConfirmedRecovery(3000));
Check(reminders.AllowRecovery(4000) && reminders.ConfirmedRecovery(5000));
Check(!reminders.ConfirmedRecovery(6000));
Check(!reminders.AllowRecovery(10000) && !reminders.ConfirmedRecovery(11000));
Check(reminders.AllowRecovery(70000) && !reminders.ConfirmedRecovery(71000));
reminders = new ProxyConflictWindow();
Check(reminders.AllowRecovery(80000) && reminders.AllowRecovery(85000) && !reminders.ConfirmedRecovery(86000));
Console.WriteLine("Only two confirmed automatic recoveries trigger the reminder");
