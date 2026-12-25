using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace FigCN.Services;

internal static class BridgeFiles
{
    private static readonly string[] Required = { "code.js", "ui.html", "manifest.json" };
    private static readonly UTF8Encoding Utf8 = new(false, true);

    private static byte[][] Read(string dir) =>
        Required.Select(name => File.ReadAllBytes(Path.Combine(dir, name))).ToArray();

    private static bool Valid(byte[][] files) =>
        Required.Select((name, i) => ValidFile(name, files[i])).All(ok => ok);

    private static bool ValidFile(string name, byte[] data)
    {
        if (name == "icon.png") return data.AsSpan().StartsWith(new byte[] {137,80,78,71,13,10,26,10});
        var text = Utf8.GetString(data);
        if (name == "icon.svg") return text.Contains("<svg");
        if (name == "code.js") return text.Contains("figma.showUI") && text.Contains("figma.ui.onmessage");
        if (name == "ui.html") return text.Contains("<script") && text.Contains("</html>");
        using var json = JsonDocument.Parse(data);
        var root = json.RootElement;
        bool Matches(string key, string value) => root.ValueKind == JsonValueKind.Object
            && root.TryGetProperty(key, out var field) && field.ValueKind == JsonValueKind.String
            && field.GetString() == value;
        return Matches("main", "code.js") && Matches("ui", "ui.html") && Matches("name", "FigCN Bridge");
    }

    internal static async Task SyncAsync(HttpClient client, string dest, Action<string> log)
    {
        var stage = Directory.CreateTempSubdirectory("figcn-bridge-");
        try
        {
            foreach (var name in Required.Concat(new[] { "icon.png", "icon.svg" }))
            {
                foreach (var api in new[] { false, true })
                {
                    var url = api ? $"https://api.github.com/repos/kailous/FigCN/contents/plugin-bridge/{name}?ref=main"
                                  : $"https://raw.githubusercontent.com/kailous/FigCN/main/plugin-bridge/{name}";
                    using var request = new HttpRequestMessage(HttpMethod.Get, url);
                    request.Headers.UserAgent.ParseAdd("FigCN-Updater");
                    if (api) request.Headers.Accept.ParseAdd("application/vnd.github.raw+json");
                    try
                    {
                        using var response = await client.SendAsync(request);
                        if ((int)response.StatusCode != 200) throw new HttpRequestException($"HTTP {(int)response.StatusCode}");
                        var bytes = await response.Content.ReadAsByteArrayAsync();
                        if (!ValidFile(name, bytes)) throw new InvalidDataException("内容校验失败");
                        await File.WriteAllBytesAsync(Path.Combine(stage.FullName, name), bytes);
                        if (api) log($"{name} 已通过 GitHub API 下载并校验");
                        break;
                    }
                    catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or IOException
                                               or InvalidDataException or JsonException or DecoderFallbackException)
                    {
                        var detail = $"{name} · {(api ? "GitHub API" : "GitHub Raw")} · {ex.Message}";
                        if (!api) log(detail + "，正在重试");
                        else if (Required.Contains(name)) throw new InvalidDataException(detail, ex);
                        else log("跳过可选图标 " + detail);
                    }
                }
            }
            Install(stage.FullName, dest);
        }
        finally
        {
            try { stage.Delete(true); }
            catch (Exception ex) { log("清理临时目录失败：" + ex.Message); }
        }
    }

    internal static bool IsReady(string dir)
    {
        try { return Valid(Read(dir)); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or DecoderFallbackException)
        { return false; }
    }

    private static void Write(string path, byte[] bytes)
    {
        var temp = path + "." + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllBytes(temp, bytes);
            File.Move(temp, path, true);
        }
        finally { File.Delete(temp); }
    }

    internal static void Install(string source, string dest)
    {
        var files = Read(source);
        if (!Valid(files)) throw new InvalidDataException("Bridge 插件文件不完整");
        Directory.CreateDirectory(dest);
        var changed = new Stack<(string path, byte[]? data)>();
        try
        {
            for (var i = 0; i < Required.Length; i++)
            {
                var path = Path.Combine(dest, Required[i]);
                var old = File.Exists(path) ? File.ReadAllBytes(path) : null;
                if (old != null && old.SequenceEqual(files[i])) continue;
                Write(path, files[i]);
                changed.Push((path, old));
            }
            if (!Read(dest).Zip(files).All(pair => pair.First.SequenceEqual(pair.Second)))
                throw new InvalidDataException("Bridge 插件写入校验失败");
        }
        catch
        {
            foreach (var (path, old) in changed)
            {
                if (old == null) File.Delete(path);
                else Write(path, old);
            }
            throw;
        }
        foreach (var name in new[] { "icon.png", "icon.svg" })
        {
            try { Write(Path.Combine(dest, name), File.ReadAllBytes(Path.Combine(source, name))); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        }
    }
}
