using System.IO;
using System.Text;
using System.Text.Json;

namespace FigCN.Services;

internal static class BridgeFiles
{
    private static readonly string[] Required = { "code.js", "ui.html", "manifest.json" };
    private static readonly UTF8Encoding Utf8 = new(false, true);

    private static byte[][] Read(string dir) =>
        Required.Select(name => File.ReadAllBytes(Path.Combine(dir, name))).ToArray();

    private static bool Valid(byte[][] files)
    {
        using var json = JsonDocument.Parse(files[2]);
        var root = json.RootElement;
        bool Matches(string key, string value) => root.ValueKind == JsonValueKind.Object
            && root.TryGetProperty(key, out var field) && field.ValueKind == JsonValueKind.String
            && field.GetString() == value;
        var js = Utf8.GetString(files[0]);
        var html = Utf8.GetString(files[1]);
        return Matches("main", "code.js") && Matches("ui", "ui.html") && Matches("name", "FigCN Bridge")
            && js.Contains("figma.showUI") && js.Contains("figma.ui.onmessage")
            && html.Contains("<script") && html.Contains("</html>");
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
