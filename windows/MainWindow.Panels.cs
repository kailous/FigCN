using System.IO;
using FigCN.Services;
using System.Net.Http;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using Button = System.Windows.Controls.Button;
using Brushes = System.Windows.Media.Brushes;

namespace FigCN;

public partial class MainWindow
{
    private static readonly string PromptTemplate = LoadPromptTemplate();

    private static string LoadPromptTemplate()
    {
        using var stream = typeof(MainWindow).Assembly.GetManifestResourceStream("FigCN.AISetup.md");
        if (stream is null)
            return "请帮我接入本地 FigCN MCP 服务 figcn（Streamable HTTP http://127.0.0.1:{{port}}/mcp），并调用 figma_get_status 验证连接。";
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    private readonly string[] _subtitles =
    {
        "管理开机自启动、智能加速、上游代理与本地根证书",
        "按需开启画布增强功能，规则支持云端热更新",
        "连接 Figma 与本地 AI 客户端，支持 Streamable HTTP 和 SSE",
        "查看内核与代理记录，复制日志以便排查问题",
        "版本信息、自动更新与社区支持"
    };
    private static readonly HttpClient HealthHttp = new(new HttpClientHandler { UseProxy = false })
        { Timeout = TimeSpan.FromSeconds(2) };
    private bool _trusted, _online, _connected, _polling;
    private readonly Queue<long> _failures = new();
    private long? _warningAt;
    private int _suppressed;
    private const int McpPort = 18456;

    private void OnSettingsClick(object sender, RoutedEventArgs e) => SelectPage(0);
    private void OnMcpClick(object sender, RoutedEventArgs e) => SelectPage(2);
    private void OnAboutClick(object sender, RoutedEventArgs e) => SelectPage(4);
    private void OnNavClick(object sender, RoutedEventArgs e) => SelectPage(Nav.Children.IndexOf((Button)sender));
    private void OnBackClick(object sender, RoutedEventArgs e) => ShowCompact();
    private void OnManualDownloadClick(object sender, RoutedEventArgs e) => OpenUpdatePage();
    private void OnWebClick(object sender, RoutedEventArgs e)
    {
        try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo((string)((Button)sender).Tag) { UseShellExecute = true }); }
        catch (Exception ex) { ShowFeedback(FeedbackTone.Error, ex.Message); }
    }

    private void ResizePanel(double width, double? height)
    {
        var area = SystemParameters.WorkArea;
        var center = Left + ActualWidth / 2;
        var top = Top;
        MaxHeight = area.Height;
        Width = Math.Min(width, area.Width);
        SizeToContent = height.HasValue ? SizeToContent.Manual : SizeToContent.Height;
        Height = height.HasValue ? Math.Min(area.Height, height.Value) : double.NaN;
        UpdateLayout();
        if (!IsVisible) return;
        Left = Math.Clamp(center - Width / 2, area.Left, area.Right - Width);
        Top = Math.Clamp(top, area.Top, Math.Max(area.Top, area.Bottom - ActualHeight));
    }

    private void ShowCompact()
    {
        SettingsPane.Visibility = Visibility.Collapsed;
        Compact.Visibility = Visibility.Visible;
        Title = "FigCN";
        ResizePanel(354, null);
    }

    internal void SelectPage(int index)
    {
        var opening = SettingsPane.Visibility != Visibility.Visible;
        Compact.Visibility = Visibility.Collapsed;
        SettingsPane.Visibility = Visibility.Visible;
        Title = "FigCN 设置";
        for (int i = 0; i < Pages.Children.Count; i++)
        {
            Pages.Children[i].Visibility = i == index ? Visibility.Visible : Visibility.Collapsed;
            ((Button)Nav.Children[i]).Background = i == index ? Brushes.RoyalBlue : Brushes.Transparent;
        }
        PageTitle.Text = (string)((Button)Nav.Children[index]).Content;
        PageSubtitle.Text = _subtitles[index];
        PageScroll.ScrollToTop();
        if (opening) ResizePanel(776, 630);
        if (index == 2) _ = RefreshPromptAsync();
        if (index == 3) LogBox.ScrollToEnd();
    }

    private void RefreshStatus()
    {
        if (!_isRunning || !_config.McpEnabled) _online = _connected = false;
        var proxy = _isRunning && !_proxyHijacked && !_recovering;
        var green = Brushes.LightGreen;
        CertStep.Fill = _warningAt.HasValue ? Brushes.Orange : _trusted ? green : Brushes.Gray;
        ProxyStep.Fill = proxy ? green : Brushes.Gray;
        RefreshTranslation(proxy && _trusted && !_warningAt.HasValue);
        if (!_isRunning || _proxyHijacked) KeepProxyBanner.Visibility = Visibility.Collapsed;
        QuickHint.Text = RouteHint();
        NetworkDetails.Text = QuickHint.Text;
        if (Mode == ProxyMode.Automatic && _detectedUpstream.Length > 0 && _networkRoute != null &&
            !_proxyHijacked && _upstreamHint == null && !_checkingNetwork && !_recovering)
            NetworkDetails.Text += " · " + UpstreamLabel("上游");
        SmartToggle.Visibility = _isRunning ? Visibility.Collapsed : Visibility.Visible;
        NetworkTitle.Visibility = _isRunning ? Visibility.Visible : Visibility.Collapsed;
        CertState.Text = !_trusted ? "尚未信任本地根证书" : "本地根证书已信任";
        CertMessage.Text = _warningAt.HasValue ? "证书被拒绝，请重新安装并重启 Figma" : "根证书尚未受信任";
        CertBanner.Visibility = !_trusted || _warningAt.HasValue ? Visibility.Visible : Visibility.Collapsed;
        QuickCert.Content = _trusted ? "重新安装" : "安装证书";
        if (!_online) PackVersions.Text = "服务启动后核对运行版本";
        McpState.Text = !_config.McpEnabled ? "MCP 服务未开启" : !_isRunning ? "等待启动 FigCN 主服务" :
            !_online ? "等待本地服务响应" : _connected ? "已连接 Figma" : "服务已就绪，请在 Figma 运行 FigCN Bridge";
        McpAddress.Text = $"http://127.0.0.1:{McpPort}/mcp   ·   /sse";
        QuickMcp.Content = _connected ? "AI MCP · 已连接 Figma" : "AI MCP 配置与桥接";
        PrimaryButton.Tag = _isRunning ? "\uE71A" : "\uE768";
    }

    private async Task PollHealthAsync()
    {
        if (_polling || !_isRunning || !_config.McpEnabled) return;
        _polling = true;
        var generation = _generation;
        try
        {
            using var doc = JsonDocument.Parse(await HealthHttp.GetStringAsync($"http://127.0.0.1:{McpPort}/health"));
            if (generation != _generation || !_isRunning || _isShuttingDown) return;
            _online = doc.RootElement.GetProperty("server").GetString() == "figcn-mcp"
                && doc.RootElement.GetProperty("ok").GetBoolean();
            PackVersions.Text = doc.RootElement.TryGetProperty("versionStatus", out var status) ? status.GetString() : "请升级 FigCN 内核";
            _connected = _online && doc.RootElement.GetProperty("bridgeConnected").GetBoolean();
        }
        catch { if (generation == _generation) _online = _connected = false; }
        finally { _polling = false; RefreshStatus(); }
    }

    private void OnCopyDoubaoClick(object sender, RoutedEventArgs e)
    {
        try
        {
            using var stream = typeof(MainWindow).Assembly.GetManifestResourceStream("FigCN.Doubao.md");
            if (stream == null) throw new InvalidDataException();
            using var reader = new StreamReader(stream);
            var raw = reader.ReadToEnd();
            if (string.IsNullOrWhiteSpace(raw)) throw new InvalidDataException();
            System.Windows.Clipboard.SetText(raw.Replace("{{port}}", McpPort.ToString()));
            ShowFeedback(FeedbackTone.Success, "已复制，请粘贴到豆包的本地工作模式。");
        }
        catch (InvalidDataException) { ShowFeedback(FeedbackTone.Error, "找不到豆包提示词，请重新安装完整的 FigCN。"); }
        catch (Exception) { ShowFeedback(FeedbackTone.Error, "复制失败，请重试。"); }
    }

    private void OnPresetChanged(object sender, SelectionChangedEventArgs e) => RenderSnippet();

    private void RenderSnippet()
    {
        PromptBar.Visibility = Preset.SelectedIndex == 0 ? Visibility.Visible : Visibility.Collapsed;
        var url = $"http://127.0.0.1:{McpPort}";
        var index = Preset.SelectedIndex;
        var entry = new Dictionary<string, string>();
        if (index != 3) entry["type"] = index == 1 ? "streamable-http" : "sse";
        entry["url"] = url + (index == 1 ? "/mcp" : "/sse");
        Snippet.Text = index == 0
            ? (_prompt?.template ?? PromptTemplate).Replace("{{port}}", McpPort.ToString())
                .Replace("{{svg}}", Path.Combine(BridgeDirectory, "icon.svg"))
                .Replace("{{png}}", Path.Combine(BridgeDirectory, "icon.png"))
            : JsonSerializer.Serialize(new { mcpServers = new { figcn = entry } }, new JsonSerializerOptions { WriteIndented = true });
        CopyMcpConfigButton.Content = index == 0 ? "复制提示词" : "复制配置";
    }

    private void ResetFailures()
    {
        _failures.Clear();
        _warningAt = null;
        _suppressed = 0;
    }

    private void HandleCoreLog(string line)
    {
        if (line.StartsWith("[FigCN] CHECK ", StringComparison.Ordinal))
        {
            _translation.Record(line);
            if (line == "[FigCN] CHECK offline") ScheduleNetworkCheck();
            RefreshStatus();
        }
        if (ProxyRecovery.IsConnectFailure(line))
        {
            var result = _recovery.Observe(Environment.TickCount64);
            if (result.suppressed > 0) AppendLog($"[上游] 已合并 {result.suppressed} 条重复连接错误");
            if (result.log) AppendLog(line);
            if (result.check && _isRunning && EffectiveUpstream.Length > 0)
            {
                AppendLog("[上游] 连接连续失败，正在复检代理");
                if (Mode == ProxyMode.Automatic) ScheduleNetworkCheck(0);
                else _ = RecoverAsync(false, true);
            }
            return;
        }
        if (line.StartsWith("[FigCN] UPDATED ", StringComparison.Ordinal))
            Dispatcher.InvokeAsync(() => RecordUpdates(line));
        if (!line.StartsWith("[FigCN] MITM 处理失败 (www.figma.com):", StringComparison.Ordinal) ||
            !(line.Contains("CertificateUnknown") || line.Contains("UnknownCA")))
        {
            AppendLog(line);
            return;
        }
        Dispatcher.Invoke(() =>
        {
            var now = Environment.TickCount64;
            if (_warningAt is long since)
            {
                _suppressed++;
                if (now - since < 60000) return;
                AppendLog($"[证书] 已合并 {_suppressed} 条重复的证书拒绝错误。");
                _warningAt = now;
                _suppressed = 0;
                return;
            }
            while (_failures.Count > 0 && now - _failures.Peek() > 10000) _failures.Dequeue();
            _failures.Enqueue(now);
            if (_failures.Count < 3) { AppendLog(line); return; }
            _warningAt = now;
            RefreshBanners();
            AppendLog("[证书] 客户端反复拒绝证书，请检查本地根证书并重启 Figma。");
        });
    }
}
