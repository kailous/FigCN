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
