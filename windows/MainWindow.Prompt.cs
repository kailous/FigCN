using FigCN.Services;
using System.IO;
using System.Net.Http;
using System.Text.Json;
using System.Windows;

namespace FigCN;

public partial class MainWindow
{
    private sealed record PromptState(string version, string? template, bool fetch, bool pinned, bool canRollback);
    private PromptState? _prompt;
    private string _promptNote = "";

    private async void OnPromptCheck(object sender, RoutedEventArgs e) => await RefreshPromptAsync("manual");
    private async void OnPromptRollback(object sender, RoutedEventArgs e) => await RefreshPromptAsync("rollback");

    private static async Task<PromptState> ReadPromptAsync(params string[] args) =>
        JsonSerializer.Deserialize<PromptState>(await CoreProcessManager.RunOneShotAsync(args))
        ?? throw new InvalidDataException();

    private void DisplayPrompt(string note)
    {
        _promptNote = note;
        PromptStatus.Text = $"提示词 v{_prompt?.version ?? "1.0.0"} · {note}";
        PromptRollback.Visibility = _prompt?.canRollback == true ? Visibility.Visible : Visibility.Collapsed;
        PromptCheck.Content = _prompt?.pinned == true ? "恢复更新" : "检查更新";
        if (Preset.SelectedIndex == 0) RenderSnippet();
    }

    private async Task RefreshPromptAsync(string action = "auto")
    {
        if (!PromptBar.IsEnabled) return;
        PromptBar.IsEnabled = false;
        string? file = null;
        try
        {
            var local = await ReadPromptAsync("prompt", action);
            _prompt = local;
            if (!local.fetch)
            {
                DisplayPrompt(local.pinned ? "已回退，自动更新暂停" :
                    _promptNote.Length > 0 ? _promptNote : local.template == null ? "内置版本" : "本地缓存");
                return;
            }
            DisplayPrompt("检查中…");
            var uri = new Uri("https://figcn.rainforest.org.cn/prompts/manifest.json");
            using var client = UpdateClient(15);
            client.MaxResponseContentBufferSize = 131072;
            client.DefaultRequestHeaders.CacheControl = new() { NoCache = true };
            using var response = await client.GetAsync(uri);
            if (response.RequestMessage?.RequestUri != uri || response.StatusCode != System.Net.HttpStatusCode.OK)
                throw new InvalidDataException();
            file = Path.GetTempFileName();
            await File.WriteAllBytesAsync(file, await response.Content.ReadAsByteArrayAsync());
            _prompt = await ReadPromptAsync("prompt", "install", file);
            DisplayPrompt(local.version == _prompt.version ? "已是最新版本" : "已更新");
        }
        catch (Exception)
        {
            DisplayPrompt(action == "rollback" ? "回退失败，保留当前版本" :
                action == "auto" ? (_prompt?.template == null ? "内置版本" : "本地缓存") : "检查失败，保留当前版本");
        }
        finally
        {
            PromptBar.IsEnabled = true;
            if (file != null) try { File.Delete(file); } catch (IOException) { }
        }
    }
}
