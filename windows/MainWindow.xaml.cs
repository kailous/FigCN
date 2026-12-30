using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media;
using System.Windows.Threading;
using FigCN.Services;

namespace FigCN;

public record AppConfig(
    string ListenHost = "127.0.0.1",
    int Port = 8080,
    bool UpstreamEnabled = false,
    string Upstream = "",
    bool FastDirectEnabled = true,
    bool EnhancePluginSearch = true,
    bool EnhanceFontPicker = false,
    bool EnhanceUi3Toolbar = false,
    bool EnhancePluginSidebar = true,
    string? IgnoredUpdateVersion = null,
    bool McpEnabled = false,
    int McpPort = 18456,
    bool ProxyGuardEnabled = false,
    bool UpstreamAutomatic = false
);

public record VersionManifest(
    string version,
    string? download_url,
    string? release_url,
    string? win_x64_url,
    string? notes
);

public record GitHubAssetInfo(
    string name,
    string browser_download_url
);

public record GitHubReleaseInfo(
    string tag_name,
    string? html_url,
    string? body,
    List<GitHubAssetInfo>? assets
);

public record DetectResult(
    string upstream,
    string source,
    string? client_name,
    bool skipped_self,
    string? error
);

public record DomainSpeedEntry(
    string best_ip,
    long? direct_latency_ms,
    long? upstream_latency_ms,
    long latency_ms,
    string? route,
    List<string> candidates,
    int tested_count
);

public record FastIpCacheFile(
    ulong updated_at,
    string? upstream,
    Dictionary<string, DomainSpeedEntry> domains
);

public record SpeedtestSummary(
    bool ok,
    string cache_path,
    ulong updated_at,
    string? upstream,
    Dictionary<string, DomainSpeedEntry> domains,
    int optimized_count,
    int direct_count,
    int upstream_count,
    int total_domains,
    long elapsed_ms
);

public partial class MainWindow : Window
{
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    private static readonly TimeSpan HijackDebounceInterval = TimeSpan.FromSeconds(2.5);
    private static readonly TimeSpan HijackNotifyCooldown = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan FigmaReminderCooldown = TimeSpan.FromMinutes(15);

    private enum FeedbackTone
    {
        Success,
        Info,
        Error
    }

    private readonly CoreProcessManager _core = new();
    private readonly DispatcherTimer _proxyWatchTimer;
    private readonly DispatcherTimer _feedbackTimer;
    private readonly DispatcherTimer _updateCheckTimer;
    private Uri? _activeListener;
    private int _generation;
    private bool _recovering;
    private int _restoreEpoch;
    private ProxyRecovery _recovery = new();
    private HttpClient UpdateClient(int seconds = 8) =>
        ProxyRecovery.UpdateClient(_activeListener, TimeSpan.FromSeconds(seconds));
    private AppConfig _config = new();
    private bool _isLoadingConfig = true;
    private bool _isRunning;
    private bool _isBusy;
    private bool _detectingUpstream;
    private bool _upstreamAutomatic;
    private bool _fillingUpstream;
    private string? _upstreamHint;
    private bool _isTestingSpeed;
    private bool _isCheckingUpdate;
    private bool _isInstallingUpdate;
    private bool _isShuttingDown;
    private string? _lastSpeedtestLabel;
    private string? _availableUpdateVersion;
    private string _availableUpdateUrl = "https://figcn.rainforest.org.cn/";
    private string? _availablePackageUrl;
    private string _currentVersion = "4.2.3";
    private readonly List<DateTime> _guardAttempts = new();
    private bool _guardPaused;
    private bool _proxyHijacked;
    private bool _hijackMutedForCurrentSession;
    private DateTime? _hijackPendingSince;
    private DateTime? _lastHijackNotifyAt;

    private static string ConfigPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "FigCN",
        "config.json"
    );

    public MainWindow()
    {
        InitializeComponent();
        var ver = System.Reflection.Assembly.GetExecutingAssembly().GetName().Version;
        if (ver != null)
        {
            _currentVersion = $"{ver.Major}.{ver.Minor}.{ver.Build}";
            VersionText.Text = $"v{_currentVersion}";
        }
        _proxyWatchTimer = new DispatcherTimer
        {
            Interval = TimeSpan.FromSeconds(3)
        };
        _proxyWatchTimer.Tick += (_, _) => { EvaluateProxyOwnership(); _ = PollHealthAsync(); };
        _feedbackTimer = new DispatcherTimer();
        _feedbackTimer.Tick += (_, _) =>
        {
            _feedbackTimer.Stop();
            FeedbackBanner.Visibility = Visibility.Collapsed;
        };
        _updateCheckTimer = new DispatcherTimer
        {
            Interval = TimeSpan.FromHours(12)
        };
        _updateCheckTimer.Tick += (_, _) => _ = CheckForUpdatesAsync(manual: false);
        _updateCheckTimer.Start();
        MaxHeight = SystemParameters.WorkArea.Height;
        LoadConfig();
        Preset.SelectedIndex = 0;
        AboutVersion.Text = $"FigCN v{_currentVersion}";
        CheckResult.Text = "Windows x64 · 测试版";
        BridgeState.Text = BridgeFiles.IsReady(BridgeDirectory) ? "本地插件已就绪" : "首次使用请打开目录";
        _ = ManagePackAsync("ensure");
        _ = RefreshPromptAsync();
        _updateCheckTimer.Tick += (_, _) => _ = RefreshPromptAsync();
        LoadCachedSpeedSummary();
        UpdateFastDirectHint();
        RefreshBanners();
        _ = Task.Run(async () =>
        {
            await Task.Delay(3000);
            await Dispatcher.InvokeAsync(() => _ = CheckForUpdatesAsync(manual: false));
        });
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        if (!_isShuttingDown)
        {
            e.Cancel = true;
            Hide();
            return;
        }
        base.OnClosing(e);
    }

    private void LoadConfig()
    {
        _isLoadingConfig = true;
        try
        {
            if (File.Exists(ConfigPath))
            {
                var json = File.ReadAllText(ConfigPath);
                _config = JsonSerializer.Deserialize<AppConfig>(json) ?? new AppConfig();
            }
        }
        catch { }

        HostInput.Text = _config.ListenHost;
        PortInput.Text = _config.Port.ToString();
        GuardCheck.IsChecked = _config.ProxyGuardEnabled;
        UpstreamCheck.IsChecked = _config.UpstreamEnabled;
        _upstreamAutomatic = _config.UpstreamAutomatic;
        UpstreamInput.Text = _config.Upstream;
        FastDirectCheck.IsChecked = _config.FastDirectEnabled;
        EnhancePluginSearchCheck.IsChecked = _config.EnhancePluginSearch;
        EnhanceFontPickerCheck.IsChecked = _config.EnhanceFontPicker;
        EnhanceUi3ToolbarCheck.IsChecked = _config.EnhanceUi3Toolbar;
        EnhancePluginSidebarCheck.IsChecked = _config.EnhancePluginSidebar;
        McpEnabledCheck.IsChecked = _config.McpEnabled;
        var autoStartOn = AutoStartManager.IsEnabled();
        AutoStartCheck.IsChecked = autoStartOn;
        AutoStartHint.Visibility = autoStartOn ? Visibility.Visible : Visibility.Collapsed;
        UpdateInputEnabledState();
        _isLoadingConfig = false;
    }

    private void LoadCachedSpeedSummary()
    {
        try
        {
            var path = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                ".figcn",
                "cache",
                "fast-ips.json"
            );
            if (!File.Exists(path)) return;
            var cache = JsonSerializer.Deserialize<FastIpCacheFile>(File.ReadAllText(path));
            if (cache?.domains is { Count: > 0 })
            {
                _lastSpeedtestLabel = FormatSpeedSummary(cache.domains, !string.IsNullOrWhiteSpace(cache.upstream));
            }
        }
        catch { }
    }

    private static string? FormatSpeedSummary(Dictionary<string, DomainSpeedEntry> domains, bool hasUpstream)
    {
        if (domains.Count == 0) return null;
        if (hasUpstream)
        {
            var directCnt = domains.Values.Count(v => (v.route ?? "direct") == "direct");
            var upCnt = domains.Values.Count(v => v.route == "upstream");
            if (domains.TryGetValue("www.figma.com", out var m))
            {
                var tag = m.route == "upstream" ? "代理" : "直连";
                return $"直连 {directCnt} · 代理 {upCnt}（主站{tag} {m.latency_ms}ms）";
            }
            return $"直连 {directCnt} · 代理 {upCnt}（共 {domains.Count} 域名）";
        }
        if (domains.TryGetValue("www.figma.com", out var main))
        {
            return $"www.figma.com {main.latency_ms}ms · 共 {domains.Count} 域名";
        }
        var fastest = domains.OrderBy(kv => kv.Value.latency_ms).First();
        return $"{fastest.Key} {fastest.Value.latency_ms}ms · 共 {domains.Count} 域名";
    }

    private void UpdateFastDirectHint()
    {
        if (!string.IsNullOrEmpty(_lastSpeedtestLabel))
        {
            FastDirectHint.Text = $"当前择优：{_lastSpeedtestLabel}";
            FastDirectHint.Visibility = Visibility.Visible;
        }
        else if (UpstreamCheck.IsChecked == true && FastDirectCheck.IsChecked == true)
        {
            FastDirectHint.Text = "对比直连与上游代理速度，按域名自动选更快路径";
            FastDirectHint.Visibility = Visibility.Visible;
        }
        else
        {
            FastDirectHint.Visibility = Visibility.Collapsed;
        }
    }

    private void SaveConfig()
    {
        if (_isLoadingConfig) return;
        var port = int.TryParse(PortInput.Text.Trim(), out var p) && p is >= 1 and <= 65535 ? p : 8080;
        var host = string.IsNullOrWhiteSpace(HostInput.Text) ? "127.0.0.1" : HostInput.Text.Trim();
        _config = new AppConfig(
            ListenHost: host,
            Port: port,
            ProxyGuardEnabled: GuardCheck.IsChecked == true,
            UpstreamAutomatic: _upstreamAutomatic,
            UpstreamEnabled: UpstreamCheck.IsChecked == true,
            Upstream: UpstreamInput.Text.Trim(),
            FastDirectEnabled: FastDirectCheck.IsChecked == true,
            EnhancePluginSearch: EnhancePluginSearchCheck.IsChecked == true,
            EnhanceFontPicker: EnhanceFontPickerCheck.IsChecked == true,
            EnhanceUi3Toolbar: EnhanceUi3ToolbarCheck.IsChecked == true,
            EnhancePluginSidebar: EnhancePluginSidebarCheck.IsChecked == true,
            IgnoredUpdateVersion: _config.IgnoredUpdateVersion,
            McpEnabled: McpEnabledCheck.IsChecked == true,
            McpPort: _config.McpPort is >= 1024 and <= 65535 ? _config.McpPort : 18456
        );
        try
        {
            RefreshStatus();
            Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
            File.WriteAllText(ConfigPath, JsonSerializer.Serialize(_config));
        }
        catch { }
    }

    private void RefreshBanners()
    {
        var trusted = _trusted = CertAndCacheManager.IsCATrusted();
        RefreshStatus();
        InstallCAButton.Content = trusted ? "重装证书" : "安装证书";
        BackupBanner.Visibility = SystemProxyManager.HasBackupFile && !_isRunning ? Visibility.Visible : Visibility.Collapsed;
        HijackBanner.Visibility = _isRunning && _proxyHijacked ? Visibility.Visible : Visibility.Collapsed;
    }

    private async void EvaluateProxyOwnership()
    {
        if (_recovering) return;
        if (!_isRunning)
        {
            ClearHijackState(logRecovery: false);
            return;
        }

        var stillOurs = SystemProxyManager.IsSystemProxyPointingTo(_config.ListenHost, _config.Port);
        var now = DateTime.UtcNow;

        if (stillOurs)
        {
            _hijackPendingSince = null;
            if (_proxyHijacked)
            {
                ClearHijackState(logRecovery: true);
            }
            return;
        }

        if (!_proxyHijacked)
        {
            if (!_hijackPendingSince.HasValue)
            {
                _hijackPendingSince = now;
                return;
            }
            if (now - _hijackPendingSince.Value < HijackDebounceInterval)
            {
                return;
            }

            _hijackPendingSince = null;
            if (_config.ProxyGuardEnabled && !_guardPaused && !_isBusy)
            {
                _guardAttempts.RemoveAll(t => (now - t).TotalSeconds >= 60);
                if (_guardAttempts.Count < 3)
                {
                    _guardAttempts.Add(now);
                    var generation = _generation;
                    var epoch = _restoreEpoch;
                    if (await RecoverAsync(reclaim: true, automatic: true) || generation != _generation ||
                        epoch != _restoreEpoch || !_isRunning || _isShuttingDown) return;
                }
                else
                {
                    AppendLog("[代理守护] 系统代理被频繁改写，本次运行已暂停守护。");
                    ShowFeedback(FeedbackTone.Error, "系统代理被频繁改写，代理守护已暂停");
                }
                _guardPaused = true;
                GuardHint.Text = "已暂停，重启汉化服务后恢复";
            }
            _proxyHijacked = true;
            SetStatus("运行中（代理被接管）", "#F1C40F");
            RefreshBanners();
            ((App)System.Windows.Application.Current).UpdateTrayHijackedState(true);
            AppendLog("[警告] 系统代理已被其他工具改写，FigCN 汉化可能暂时失效。");

            if (!_hijackMutedForCurrentSession &&
                (!_lastHijackNotifyAt.HasValue || now - _lastHijackNotifyAt.Value >= HijackNotifyCooldown))
            {
                _lastHijackNotifyAt = now;
                ((App)System.Windows.Application.Current).ShowProxyHijackedNotification(isReminder: false);
            }
            return;
        }

        // 已处于被接管状态：仅当 Figma 在前台且距上次提醒超过 15 分钟时再次提醒
        if (!_hijackMutedForCurrentSession &&
            (!_lastHijackNotifyAt.HasValue || now - _lastHijackNotifyAt.Value >= FigmaReminderCooldown) &&
            IsFigmaForeground())
        {
            _lastHijackNotifyAt = now;
            ((App)System.Windows.Application.Current).ShowProxyHijackedNotification(isReminder: true);
        }
    }

    private static bool IsFigmaForeground()
    {
        try
        {
            var hwnd = GetForegroundWindow();
            if (hwnd == IntPtr.Zero) return false;
            _ = GetWindowThreadProcessId(hwnd, out var pid);
            if (pid == 0) return false;
            using var proc = Process.GetProcessById((int)pid);
            return proc.ProcessName.Contains("figma", StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    private void ClearHijackState(bool logRecovery)
    {
        _hijackPendingSince = null;
        var wasHijacked = _proxyHijacked;
        _proxyHijacked = false;
        _hijackMutedForCurrentSession = false;
        ((App)System.Windows.Application.Current).UpdateTrayHijackedState(false);
        if (_isRunning && wasHijacked)
        {
            SetStatus("运行中", "#2ECC71");
        }
        RefreshBanners();
        if (logRecovery && wasHijacked)
        {
            AppendLog($"[系统代理] 已重新指向 FigCN ({_config.ListenHost}:{_config.Port})。");
        }
    }

    // Serialize watch timer, tray and repeated tunnel failures. Ignore late
    // detector results after a stop, restart, manual restore or shutdown.
    private async Task<bool> RecoverAsync(bool reclaim, bool automatic)
    {
        if (!_isRunning || _isBusy || _recovering || _isShuttingDown) return false;
        var generation = _generation;
        var epoch = _restoreEpoch;
        _recovering = true;
        try
        {
            if (_config.UpstreamEnabled)
            {
                var saved = _config.Upstream;
                var args = new[] { "detect-upstream", "--self-host", _config.ListenHost,
                    "--self-port", _config.Port.ToString(), _upstreamAutomatic ? "--previous" : "--verify", saved };
                var result = JsonSerializer.Deserialize<DetectResult>(await CoreProcessManager.RunOneShotAsync(args));
                if (!_isRunning || _isShuttingDown || generation != _generation || epoch != _restoreEpoch) return false;
                if (string.IsNullOrWhiteSpace(result?.upstream))
                    throw new InvalidOperationException("上游不可用，请停止汉化后检查代理工具和端口，再重新启动");
                _upstreamHint = UpstreamLabel(result.client_name);
                RefreshStatus();
                if (_upstreamAutomatic && saved != result.upstream)
                {
                    if (!reclaim && !SystemProxyManager.IsSystemProxyPointingTo(_config.ListenHost, _config.Port))
                        return false;
                    FillUpstream(result.upstream);
                    _upstreamHint = UpstreamLabel(result.client_name);
                    AppendLog("[上游] 已验证新地址 " + _upstreamHint + "，正在切换内核");
                    _generation++;
                    _proxyWatchTimer.Stop();
                    _isRunning = false;
                    _activeListener = null;
                    _core.Stop();
                    StartProxy(switching: true, reclaim: reclaim);
                    return true;
                }
            }
            return !reclaim || ReclaimSystemProxy(automatic);
        }
        catch (Exception ex)
        {
            if (generation != _generation || _isShuttingDown) return false;
            var reason = ex is InvalidOperationException && ex.Message.StartsWith("上游不可用")
                ? ex.Message : "上游复检失败，请停止汉化后检查代理设置并重试";
            _upstreamHint = reason;
            RefreshStatus();
            AppendLog("[上游] " + reason);
            ShowFeedback(FeedbackTone.Error, reason);
            return false;
        }
        finally { _recovering = false; }
    }

    private bool ReclaimSystemProxy(bool automatic = false)
    {
        if (!_isRunning || _isBusy) return false;
        try
        {
            SystemProxyManager.SetSystemProxy(_config.ListenHost, _config.Port, reclaim: true);
            if (!SystemProxyManager.IsSystemProxyPointingTo(_config.ListenHost, _config.Port))
                throw new InvalidOperationException("系统代理仍未指向 FigCN");
            ClearHijackState(logRecovery: false);
            var message = automatic ? "代理守护已自动重新接管" : "已重新接管系统代理";
            AppendLog("[系统代理] " + message);
            ShowFeedback(FeedbackTone.Success, message);
            return true;
        }
        catch (Exception ex)
        {
            AppendLog($"[系统代理] 重新接管失败: {ex.Message}");
            ShowFeedback(FeedbackTone.Error, automatic ? $"代理守护已暂停：{ex.Message}" : $"重新接管失败：{ex.Message}");
            return false;
        }
    }

    private async void OnReclaimProxyClick(object sender, RoutedEventArgs e) => await RecoverAsync(true, false);

    private void OnIgnoreHijackClick(object sender, RoutedEventArgs e)
    {
        if (!_proxyHijacked) return;
        _hijackMutedForCurrentSession = true;
        AppendLog("[系统代理] 已忽略本次被接管提醒。");
    }

    private void UpdateInputEnabledState()
    {
        var locked = _isRunning || _isBusy || _detectingUpstream;
        var upOn = UpstreamCheck.IsChecked == true;
        GuardCheck.IsEnabled = !locked;
        if (!_isRunning) GuardHint.Text = "系统代理被改写时自动重新接管";
        UpstreamCheck.IsEnabled = !locked;
        UpstreamInput.IsEnabled = upOn && !locked;
        DetectButton.IsEnabled = upOn && !locked;
        DetectButton.Content = _detectingUpstream ? "侦测中…" : "重新侦测";
        FastDirectCheck.IsEnabled = !locked;
        SpeedtestButton.IsEnabled = !_isTestingSpeed;
        EnhancePluginSearchCheck.IsEnabled = !locked;
        EnhanceFontPickerCheck.IsEnabled = !locked;
        EnhanceUi3ToolbarCheck.IsEnabled = !locked;
        EnhancePluginSidebarCheck.IsEnabled = !locked;
        McpEnabledCheck.IsEnabled = !locked;
        HostInput.IsEnabled = !locked;
        PortInput.IsEnabled = !locked;
        PrimaryButton.IsEnabled = !_isBusy && !_detectingUpstream;
        RefreshStatus();
        UpdateFastDirectHint();
    }

    private void SetStatus(string text, string hexColor)
    {
        StatusText.Text = text;
        StatusDot.Fill = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(hexColor));
    }

    private void ShowFeedback(FeedbackTone tone, string message)
    {
        Dispatcher.Invoke(() =>
        {
            _feedbackTimer.Stop();
            var (icon, iconColor, bgColor, borderColor, seconds) = tone switch
            {
                FeedbackTone.Success => ("✓", "#2ECC71", "#1D3A29", "#2E6B47", 4.0),
                FeedbackTone.Info => ("ℹ", "#5DADE2", "#1B2E3E", "#2C5675", 4.0),
                _ => ("✕", "#E74C3C", "#3F1E1E", "#7A3030", 6.0)
            };

            FeedbackIcon.Text = icon;
            FeedbackIcon.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(iconColor));
            FeedbackBanner.Background = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(bgColor));
            FeedbackBanner.BorderBrush = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(borderColor));
            FeedbackText.Text = message;
            FeedbackBanner.Visibility = Visibility.Visible;

            _feedbackTimer.Interval = TimeSpan.FromSeconds(seconds);
            _feedbackTimer.Start();
        });
    }

    private void OnDismissFeedbackClick(object sender, RoutedEventArgs e)
    {
        _feedbackTimer.Stop();
        FeedbackBanner.Visibility = Visibility.Collapsed;
    }

    private void AppendLog(string line)
    {
        Dispatcher.Invoke(() =>
        {
            LogBox.AppendText(ProxyRecovery.Sanitize(line) + Environment.NewLine);
            LogBox.ScrollToEnd();
        });
    }

    private void OnConfigInputChanged(object sender, RoutedEventArgs e) => SaveConfig();

    private void OnAutoStartToggleChanged(object sender, RoutedEventArgs e)
    {
        if (_isLoadingConfig) return;
        var enabled = AutoStartCheck.IsChecked == true;
        try
        {
            AutoStartManager.SetEnabled(enabled);
            AutoStartHint.Visibility = enabled ? Visibility.Visible : Visibility.Collapsed;
            AppendLog(enabled ? "[自启动] 已开启开机自启动（Windows 当前用户启动项）。" : "[自启动] 已关闭开机自启动。");
            ShowFeedback(enabled ? FeedbackTone.Success : FeedbackTone.Info, enabled ? "已开启开机自启动" : "已关闭开机自启动");
        }
        catch (Exception ex)
        {
            _isLoadingConfig = true;
            AutoStartCheck.IsChecked = AutoStartManager.IsEnabled();
            _isLoadingConfig = false;
            AppendLog($"[自启动] 设置失败: {ex.Message}");
            ShowFeedback(FeedbackTone.Error, $"开机自启动设置失败：{ex.Message}");
        }
    }

    public void TriggerAutoStartIfReady()
    {
        Dispatcher.InvokeAsync(async () =>
        {
            await Task.Delay(1000);
            if (_isRunning || _isBusy) return;
            if (!CertAndCacheManager.IsCATrusted() || SystemProxyManager.HasBackupFile) return;
            AppendLog("[自启动] 已随 Windows 开机启动，正在自动开启汉化代理...");
            StartProxy();
        });
    }

    private void OnFastDirectToggleChanged(object sender, RoutedEventArgs e)
    {
        if (_isLoadingConfig) return;
        SaveConfig();
        UpdateFastDirectHint();
    }

    private async void OnSpeedtestClick(object sender, RoutedEventArgs e) => await RunSpeedtestAsync();

    private async Task RunSpeedtestAsync()
    {
        if (_isTestingSpeed) return;
        _isTestingSpeed = true;
        SpeedtestButton.Content = "测速中…";
        UpdateInputEnabledState();
        var upstream = UpstreamCheck.IsChecked == true ? UpstreamInput.Text.Trim() : "";
        AppendLog(string.IsNullOrEmpty(upstream)
            ? "[智能加速] 正在测速优选 Figma 直连节点 IP..."
            : $"[智能加速] 正在对比直连与上游代理（{upstream}）速度...");

        try
        {
            var args = string.IsNullOrEmpty(upstream)
                ? new[] { "speedtest", "--json" }
                : new[] { "speedtest", "--upstream", upstream, "--json" };
            var json = await CoreProcessManager.RunOneShotAsync(args);
            var summary = JsonSerializer.Deserialize<SpeedtestSummary>(json);
            if (summary != null)
            {
                foreach (var kv in summary.domains.OrderBy(k => k.Key))
                {
                    if (kv.Value.upstream_latency_ms.HasValue)
                    {
                        var tag = kv.Value.route == "upstream" ? "选代理" : "选直连";
                        var dStr = kv.Value.direct_latency_ms.HasValue ? $"{kv.Value.direct_latency_ms}ms" : "不可达";
                        var ipPart = string.IsNullOrEmpty(kv.Value.best_ip) ? "" : $" · {kv.Value.best_ip}";
                        AppendLog($"[智能加速] {kv.Key} -> {tag}（直连 {dStr} vs 代理 {kv.Value.upstream_latency_ms}ms{ipPart}）");
                    }
                    else
                    {
                        AppendLog($"[智能加速] {kv.Key} -> {kv.Value.best_ip} ({kv.Value.latency_ms}ms)");
                    }
                }
                if (summary.optimized_count > 0)
                {
                    var hasUp = !string.IsNullOrWhiteSpace(summary.upstream);
                    _lastSpeedtestLabel = FormatSpeedSummary(summary.domains, hasUp);
                    var tip = _isRunning ? "（已热生效）" : "";
                    if (hasUp)
                    {
                        ShowFeedback(
                            FeedbackTone.Success,
                            $"双路择优完成：{summary.direct_count} 域名直连 · {summary.upstream_count} 域名走代理{tip}"
                        );
                    }
                    else
                    {
                        var mainMs = summary.domains.TryGetValue("www.figma.com", out var m)
                            ? $"www.figma.com {m.latency_ms}ms，"
                            : "";
                        ShowFeedback(
                            FeedbackTone.Success,
                            $"测速完成：{mainMs}已优选 {summary.optimized_count}/{summary.total_domains} 个域名{tip}"
                        );
                    }
                }
                else
                {
                    ShowFeedback(FeedbackTone.Error, "未测出可用节点，请检查网络或上游代理配置");
                }
            }
        }
        catch (Exception ex)
        {
            AppendLog($"[智能加速] 测速失败: {ex.Message}");
            ShowFeedback(FeedbackTone.Error, $"测速失败：{ex.Message}");
        }
        finally
        {
            _isTestingSpeed = false;
            SpeedtestButton.Content = "测速并优选节点";
            UpdateInputEnabledState();
        }
    }

    private void OnUpstreamToggleChanged(object sender, RoutedEventArgs e)
    {
        if (_isLoadingConfig) return;
        var on = UpstreamCheck.IsChecked == true;
        _upstreamHint = null;
        UpdateInputEnabledState();
        SaveConfig();
        if (on) _ = DetectUpstreamAsync();
    }

    private void OnUpstreamEdited(object sender, RoutedEventArgs e)
    {
        if (_isLoadingConfig || _fillingUpstream) return;
        _upstreamAutomatic = false;
        _upstreamHint = null;
        SaveConfig();
    }

    private string UpstreamLabel(string? client)
    {
        if (!Uri.TryCreate(_config.Upstream, UriKind.Absolute, out var url) || string.IsNullOrEmpty(url.Host))
            return "请在设置中填写代理地址";
        var name = client ?? (_upstreamAutomatic ? "自动" : "手动");
        var prefix = url.Scheme == "http" ? "" : url.Scheme.ToUpperInvariant() + " · ";
        return $"{name} · {prefix}{url.Host}:{(url.Port < 0 ? 1080 : url.Port)}";
    }

    private void FillUpstream(string value)
    {
        _fillingUpstream = true;
        try { UpstreamInput.Text = value; }
        finally { _fillingUpstream = false; }
        _upstreamAutomatic = true;
        SaveConfig();
    }

    private async void OnDetectClick(object sender, RoutedEventArgs e) => await DetectUpstreamAsync(replace: true);

    private async Task<bool> DetectUpstreamAsync(bool replace = false, bool startAfter = false)
    {
        if (_detectingUpstream || _isRunning || _isBusy || !_config.UpstreamEnabled) return false;
        var saved = _config.Upstream;
        var manual = !replace && !_upstreamAutomatic && !string.IsNullOrWhiteSpace(saved);
        var args = new List<string> { "detect-upstream", "--self-host", _config.ListenHost, "--self-port", _config.Port.ToString() };
        if (manual || (!replace && _upstreamAutomatic && !string.IsNullOrWhiteSpace(saved)))
            args.AddRange(new[] { manual ? "--verify" : "--previous", saved });
        _detectingUpstream = true;
        _upstreamHint = manual ? "正在验证手填代理…" : "正在侦测本地代理…";
        UpdateInputEnabledState();
        try
        {
            var json = await CoreProcessManager.RunOneShotAsync(args.ToArray());
            var res = JsonSerializer.Deserialize<DetectResult>(json);
            if (res == null || string.IsNullOrEmpty(res.upstream))
                return UpstreamFailed(res?.error ?? "未发现可用代理，请检查代理工具或手动填写");
            if (!manual) FillUpstream(res.upstream);
            _upstreamHint = UpstreamLabel(res.client_name);
            AppendLog("[上游] 已验证 " + _upstreamHint);
            if (!startAfter) ShowFeedback(FeedbackTone.Success, "已验证 " + _upstreamHint);
            return true;
        }
        catch (Exception)
        {
            return UpstreamFailed("侦测失败，请检查内核后重试");
        }
        finally
        {
            _detectingUpstream = false;
            UpdateInputEnabledState();
        }
    }

    private bool UpstreamFailed(string message)
    {
        if (_upstreamAutomatic) FillUpstream("");
        _upstreamHint = message;
        AppendLog("[上游] " + message);
        ShowFeedback(FeedbackTone.Error, message);
        return false;
    }

    private void OnPrimaryClick(object sender, RoutedEventArgs e)
    {
        if (_isRunning) StopProxy();
        else StartProxy();
    }

    public void TriggerStartFromTray() => Dispatcher.Invoke(() => { if (!_isRunning && !_isBusy) StartProxy(); });
    public void TriggerStopFromTray() => Dispatcher.Invoke(() => { if (_isRunning && !_isBusy) StopProxy(); });
    public void TriggerReclaimFromTray() => Dispatcher.Invoke(() => { if (_isRunning && !_isBusy) _ = RecoverAsync(true, false); });
    public void TriggerRestoreFromTray() => Dispatcher.Invoke(RestoreSystemProxy);

    private async void StartProxy(bool switching = false, bool reclaim = false)
    {
        if (_isRunning || _isBusy || _detectingUpstream) return;
        SaveConfig();
        if (!switching && _config.UpstreamEnabled && !await DetectUpstreamAsync(startAfter: true)) return;
        if (_isShuttingDown) return;
        var generation = ++_generation;
        if (!switching) _recovery = new ProxyRecovery();
        _isBusy = true;
        UpdateInputEnabledState();
        ResetFailures();
        SetStatus("启动中…", "#E59400");

        var host = _config.ListenHost;
        var port = _config.Port;
        var upstream = _config.UpstreamEnabled ? _config.Upstream : null;
        var fastDirect = _config.FastDirectEnabled;
        AppendLog($"[启动] 正在启动 figcn-core ({host}:{port})...");

        try
        {
            _core.Start(
                host,
                port,
                upstream,
                fastDirect,
                _config.EnhancePluginSearch,
                _config.EnhanceFontPicker,
                _config.EnhanceUi3Toolbar,
                _config.EnhancePluginSidebar,
                _config.McpEnabled,
                _config.McpPort is >= 1024 and <= 65535 ? _config.McpPort : 18456,
                onLog: line => Dispatcher.InvokeAsync(() =>
                {
                    if (generation == _generation && !_isShuttingDown) HandleCoreLog(line);
                }),
                onReady: actualPort => Dispatcher.Invoke(() =>
                {
                    if (!_isBusy || generation != _generation || _isShuttingDown) return;
                    try
                    {
                        if (actualPort != port)
                        {
                            PortInput.Text = actualPort.ToString();
                            SaveConfig();
                            ShowFeedback(FeedbackTone.Success, $"端口 {port} 不可用，已切换到 {actualPort}");
                        }
                        if (switching && !reclaim && !SystemProxyManager.IsSystemProxyPointingTo(host, port))
                            throw new InvalidOperationException("切换期间其他工具已接管，已保留其代理设置");
                        SystemProxyManager.SetSystemProxy(host, actualPort, reclaim);
                        _isBusy = false;
                        _activeListener = new UriBuilder("http", host is "0.0.0.0" or "localhost" ? "127.0.0.1" : host, actualPort).Uri;
                        if (!switching)
                        {
                            _guardAttempts.Clear();
                            _guardPaused = false;
                        }
                        _isRunning = true;
                        ClearHijackState(logRecovery: false);
                        _proxyWatchTimer.Start();
                        SetStatus("运行中", "#2ECC71");
                        PrimaryButton.Content = "停止汉化服务";
                        AppendLog($"[系统代理] 已设置为 {host}:{actualPort}。");
                        RefreshBanners();
                        UpdateInputEnabledState();
                    }
                    catch (Exception ex)
                    {
                        _isBusy = false;
                        _isRunning = false;
                        _activeListener = null;
                        _core.Stop();
                        RestoreAfterExit();
                        SetStatus("异常", "#E74C3C");
                        AppendLog($"[系统代理] 设置失败: {ex.Message}");
                        UpdateInputEnabledState();
                    }
                }),
                onExit: code => Dispatcher.Invoke(() =>
                {
                    if (generation != _generation || _isShuttingDown) return;
                    if (_isRunning || _isBusy)
                    {
                        _activeListener = null;
                        RestoreAfterExit();
                        _proxyWatchTimer.Stop();
                        _isRunning = false;
                        _isBusy = false;
                        ClearHijackState(logRecovery: false);
                        SetStatus(code == 0 ? "未启动" : $"异常({code})", code == 0 ? "#888888" : "#E74C3C");
                        PrimaryButton.Content = "开启汉化服务";
                        AppendLog($"[内核] 已退出，状态码: {code}");
                        UpdateInputEnabledState();
                    }
                })
            );
        }
        catch (Exception ex)
        {
            _isBusy = false;
            SetStatus("异常", "#E74C3C");
            if (switching) RestoreAfterExit();
            AppendLog($"[启动失败] {ex.Message}");
            UpdateInputEnabledState();
        }
    }

    private void RestoreAfterExit()
    {
        try
        {
            if (SystemProxyManager.HasBackupFile &&
                SystemProxyManager.IsSystemProxyPointingTo(_config.ListenHost, _config.Port))
                SystemProxyManager.RestoreSystemProxy();
        }
        catch (Exception ex) { AppendLog("[系统代理] 自动恢复失败，请点击恢复系统代理。" + ex.Message); }
        RefreshBanners();
    }

    private void StopProxy()
    {
        _generation++;
        _activeListener = null;
        _isBusy = true;
        _proxyWatchTimer.Stop();
        UpdateInputEnabledState();
        SetStatus("停止中…", "#E59400");
        _core.Stop();
        _isRunning = false;
        ResetFailures();
        ClearHijackState(logRecovery: false);

        if (SystemProxyManager.HasBackupFile)
        {
            try
            {
                var restored = SystemProxyManager.ReleaseIfOwned(_config.ListenHost, _config.Port);
                AppendLog(restored ? "[系统代理] 已恢复此前备份的系统代理。" : "[系统代理] 已保留其他工具当前设置。");
            }
            catch (Exception ex)
            {
                AppendLog($"[系统代理] 恢复失败: {ex.Message}");
            }
        }

        _isBusy = false;
        SetStatus("未启动", "#888888");
        PrimaryButton.Content = "开启汉化服务";
        RefreshBanners();
        UpdateInputEnabledState();
    }

    private async void OnInstallCAClick(object sender, RoutedEventArgs e)
    {
        if (!InstallCAButton.IsEnabled) return;
        QuickCert.IsEnabled = InstallCAButton.IsEnabled = false;
        InstallCAButton.Content = "安装中…";
        AppendLog("[证书] 正在准备并安装 FigCN 根证书...");
        try
        {
            var certPath = await CoreProcessManager.RunOneShotAsync("init-ca");
            var msg = CertAndCacheManager.InstallCA(certPath);
            if (!CertAndCacheManager.IsCATrusted()) throw new InvalidOperationException("当前根证书未通过系统验证");
            ResetFailures();
            AppendLog($"[证书] {msg}");
            RefreshBanners();
            ShowFeedback(FeedbackTone.Success, "根证书已验证，请退出并重启 Figma");
        }
        catch (Exception ex)
        {
            AppendLog($"[证书] 安装失败: {ex.Message}");
            ShowFeedback(FeedbackTone.Error, $"证书安装失败：{ex.Message}");
        }
        finally
        {
            QuickCert.IsEnabled = InstallCAButton.IsEnabled = true;
            RefreshBanners();
        }
    }

    private readonly HashSet<string> _pendingResources = new();
    private readonly DispatcherTimer _resourceTimer = new() { Interval = TimeSpan.FromSeconds(3) };
    private static readonly string[] ResourceNames = { "语言包", "字体词典", "插件词典", "注入字典", "增强规则" };

    private void RecordUpdates(string output)
    {
        const string prefix = "[FigCN] UPDATED ";
        foreach (var line in output.Split('\n', StringSplitOptions.TrimEntries))
        {
            if (!line.StartsWith(prefix, StringComparison.Ordinal)) continue;
            var name = line[prefix.Length..];
            if (!ResourceNames.Contains(name) || !_pendingResources.Add(name)) continue;
            _resourceTimer.Stop();
            _resourceTimer.Tick -= ShowResourceUpdate;
            _resourceTimer.Tick += ShowResourceUpdate;
            _resourceTimer.Start();
        }
    }

    private void ShowResourceUpdate(object? sender, EventArgs e)
    {
        _resourceTimer.Stop();
        var list = string.Join("、", ResourceNames.Where(_pendingResources.Contains));
        _pendingResources.Clear();
        ((App)System.Windows.Application.Current).ShowResourceUpdate(list);
    }

    private async void OnUpdateCacheClick(object sender, RoutedEventArgs e)
    {
        UpdateCacheButton.IsEnabled = false;
        UpdateCacheButton.Content = "更新中…";
        AppendLog("[更新] 正在检查语言包、字体词典、插件词典、注入字典和增强规则…");
        try
        {
            var args = _config.UpstreamEnabled && !string.IsNullOrWhiteSpace(_config.Upstream)
                ? new[] { "update-cache", "--upstream", _config.Upstream }
                : new[] { "update-cache" };
            var output = await CoreProcessManager.RunOneShotAsync(args);
            RecordUpdates(output);
            foreach (var line in output.Split('\n', StringSplitOptions.RemoveEmptyEntries))
            {
                AppendLog(line.Trim());
            }
            AppendLog("[更新] 更新完成。");
            ShowFeedback(FeedbackTone.Success, "语言包、字体、插件词典、注入字典和增强规则检查完成");
        }
        catch (Exception ex)
        {
            RecordUpdates(ex.Message);
            AppendLog($"[更新] 更新失败: {ex.Message}");
            ShowFeedback(FeedbackTone.Error, $"更新未全部完成，请查看日志");
        }
        finally
        {
            UpdateCacheButton.IsEnabled = true;
            UpdateCacheButton.Content = "更新语言包";
        }
    }

    private void OnClearCacheClick(object sender, RoutedEventArgs e)
    {
        var (cleared, errors) = CertAndCacheManager.ClearFigmaCache();
        if (errors.Count == 0)
        {
            AppendLog($"[缓存] 已清理 {cleared} 个 Figma 缓存目录。");
            if (cleared > 0)
            {
                ShowFeedback(FeedbackTone.Success, $"已清理 {cleared} 个 Figma 缓存目录，重启 Figma 后生效");
            }
            else
            {
                ShowFeedback(FeedbackTone.Info, "未发现需要清理的 Figma 缓存");
            }
        }
        else
        {
            AppendLog($"[缓存] 部分清理失败: {string.Join("; ", errors)}");
            ShowFeedback(FeedbackTone.Error, "部分缓存清理失败，请先完全退出 Figma 后重试");
        }
    }

    private void OnRestoreProxyClick(object sender, RoutedEventArgs e) => RestoreSystemProxy();

    private void RestoreSystemProxy()
    {
        if (_isBusy) return;
        _restoreEpoch++;
        if (!SystemProxyManager.HasBackupFile)
        {
            AppendLog("[系统代理] 当前没有可恢复的系统代理备份。");
            ShowFeedback(FeedbackTone.Info, "当前没有可恢复的系统代理备份");
            return;
        }
        try
        {
            SystemProxyManager.RestoreSystemProxy();
            ClearHijackState(logRecovery: false);
            AppendLog("[系统代理] 已手动恢复备份的系统代理。");
            RefreshBanners();
            ShowFeedback(FeedbackTone.Success, "已恢复此前备份的系统代理");
        }
        catch (Exception ex)
        {
            AppendLog($"[系统代理] 恢复失败: {ex.Message}");
            ShowFeedback(FeedbackTone.Error, $"恢复系统代理失败：{ex.Message}");
        }
    }

    private void OnCopyLogsClick(object sender, RoutedEventArgs e)
    {
        var text = LogBox.Text.Trim();
        if (string.IsNullOrEmpty(text))
        {
            ShowFeedback(FeedbackTone.Info, "暂无可复制的日志");
            return;
        }
        try
        {
            var header = $"FigCN v{_currentVersion} | Windows {Environment.OSVersion.Version}";
            System.Windows.Clipboard.SetText(header + Environment.NewLine + text);
            ShowFeedback(FeedbackTone.Success, "已复制日志到剪贴板");
        }
        catch (Exception ex)
        {
            ShowFeedback(FeedbackTone.Error, $"复制失败：{ex.Message}");
        }
    }

    private void OnClearLogsClick(object sender, RoutedEventArgs e)
    {
        LogBox.Clear();
        ShowFeedback(FeedbackTone.Info, "已清空运行日志");
    }

    private async void OnCheckUpdateClick(object sender, RoutedEventArgs e) => await CheckForUpdatesAsync(manual: true);

    private async void OnInstallUpdateClick(object sender, RoutedEventArgs e)
    {
        if (_isInstallingUpdate || _isCheckingUpdate) return;
        if (string.IsNullOrWhiteSpace(_availablePackageUrl))
        {
            OpenUpdatePage();
            return;
        }

        _isInstallingUpdate = true;
        CheckUpdateButton.IsEnabled = DismissUpdate.IsEnabled = false;
        UpdateProgress.Visibility = Visibility.Visible;
        CheckResult.Text = $"正在下载 v{_availableUpdateVersion}…";
        InstallUpdateButton.IsEnabled = false;
        InstallUpdateButton.Content = "下载中…";
        AppendLog($"[更新] 开始自动下载 v{_availableUpdateVersion}（{_availablePackageUrl}）...");

        var tempDir = Path.Combine(Path.GetTempPath(), "figcn-update-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(tempDir);
            var zipPath = Path.Combine(tempDir, "FigCN-update.zip");
            var extractDir = Path.Combine(tempDir, "extracted");

            using (var dlClient = UpdateClient(180))
            {
                dlClient.DefaultRequestHeaders.UserAgent.ParseAdd("FigCN-Windows");
                using var resp = await dlClient.GetAsync(_availablePackageUrl, HttpCompletionOption.ResponseHeadersRead);
                resp.EnsureSuccessStatusCode();
                await using var stream = await resp.Content.ReadAsStreamAsync();
                await using var file = File.Create(zipPath);
                await stream.CopyToAsync(file);
            }

            InstallUpdateButton.Content = "安装中…";
            CheckResult.Text = "正在校验并安装更新…";
            ZipFile.ExtractToDirectory(zipPath, extractDir, overwriteFiles: true);

            var exeFile = Directory.GetFiles(extractDir, "FigCN.exe", SearchOption.AllDirectories).FirstOrDefault();
            if (exeFile == null)
            {
                throw new FileNotFoundException("更新包中未找到 FigCN.exe");
            }
            var sourceDir = Path.GetDirectoryName(exeFile)!;
            var targetDir = AppContext.BaseDirectory.TrimEnd('\\');
            var pid = Environment.ProcessId;
            var scriptPath = Path.Combine(tempDir, "apply-update.cmd");
            var script = $"""
                @echo off
                chcp 65001 >nul
                :waitloop
                tasklist /FI "PID eq {pid}" 2>nul | find "{pid}" >nul
                if %ERRORLEVEL%==0 (
                    timeout /t 1 /nobreak >nul
                    goto waitloop
                )
                xcopy /E /Y /Q "{sourceDir}\*" "{targetDir}\" >nul
                start "" "{Path.Combine(targetDir, "FigCN.exe")}"
                rmdir /S /Q "{tempDir}" >nul 2>&1
                """;
            File.WriteAllText(scriptPath, script);

            AppendLog("[更新] 下载与校验完成，正在停止代理并替换重启...");
            ShutdownCleanup();

            Process.Start(new ProcessStartInfo("cmd.exe", $"/c \"{scriptPath}\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true
            });
            ((App)System.Windows.Application.Current).QuitApplication();
        }
        catch (Exception ex)
        {
            try { Directory.Delete(tempDir, recursive: true); } catch { }
            _isInstallingUpdate = false;
            CheckUpdateButton.IsEnabled = DismissUpdate.IsEnabled = true;
            UpdateProgress.Visibility = Visibility.Collapsed;
            CheckResult.Text = "自动更新失败，请手动下载";
            InstallUpdateButton.IsEnabled = true;
            InstallUpdateButton.Content = "立即更新";
            AppendLog($"[更新] 自动更新失败: {ex.Message}");
            ShowFeedback(FeedbackTone.Error, $"自动更新失败：{ex.Message}，正在打开下载页");
            OpenUpdatePage();
        }
    }

    private void OpenUpdatePage()
    {
        try
        {
            Process.Start(new ProcessStartInfo(_availableUpdateUrl) { UseShellExecute = true });
        }
        catch { }
    }

    private void OnDismissUpdateClick(object sender, RoutedEventArgs e)
    {
        if (!string.IsNullOrEmpty(_availableUpdateVersion))
        {
            _config = _config with { IgnoredUpdateVersion = _availableUpdateVersion };
            SaveConfig();
        }
        QuickUpdate.Visibility = UpdateBanner.Visibility = Visibility.Collapsed;
        CheckResult.Text = "已忽略此版本";
    }

    private async Task CheckForUpdatesAsync(bool manual)
    {
        if (_isCheckingUpdate || _isInstallingUpdate) return;
        _ = ManagePackAsync("check");
        _isCheckingUpdate = true;
        CheckUpdateButton.Content = "检查中…";
        CheckUpdateButton.IsEnabled = InstallUpdateButton.IsEnabled = false;
        UpdateProgress.Visibility = Visibility.Visible;
        if (manual)
        {
            CheckResult.Text = "正在检查新版本…";
            AppendLog($"[更新] 正在检查新版本（当前 v{_currentVersion}）...");
        }

        try
        {
            var (remoteVer, url, pkgUrl, notes) = await FetchLatestVersionAsync();
            if (string.IsNullOrWhiteSpace(remoteVer)) throw new InvalidDataException("缺少版本号");
            if (IsVersionNewer(remoteVer, _currentVersion))
            {
                _availableUpdateVersion = remoteVer;
                _availableUpdateUrl = string.IsNullOrWhiteSpace(url) ? "https://figcn.rainforest.org.cn/" : url!;
                _availablePackageUrl = pkgUrl;
                AppendLog($"[更新] 发现新版本 v{remoteVer}（当前 v{_currentVersion}）");

                if (manual || _config.IgnoredUpdateVersion != remoteVer)
                {
                    UpdateTitleText.Text = $"发现新版本 v{remoteVer}";
                    if (!string.IsNullOrWhiteSpace(notes))
                    {
                        UpdateNotesText.Text = notes;
                        UpdateNotesText.Visibility = Visibility.Visible;
                    }
                    else
                    {
                        UpdateNotesText.Visibility = Visibility.Collapsed;
                    }
                    InstallUpdateButton.Content = string.IsNullOrWhiteSpace(pkgUrl) ? "前往下载" : "立即更新";
                    ManualDownload.Visibility = string.IsNullOrWhiteSpace(pkgUrl) ? Visibility.Collapsed : Visibility.Visible;
                    CheckResult.Text = "有可用更新";
                    QuickUpdate.Content = $"发现新版 v{remoteVer} · 查看更新";
                    QuickUpdate.Visibility = UpdateBanner.Visibility = Visibility.Visible;
                }
            }
            else if (manual)
            {
                QuickUpdate.Visibility = UpdateBanner.Visibility = Visibility.Collapsed;
                CheckResult.Text = "✓  当前已是最新版本";
                AppendLog($"[更新] 当前已是最新版本（v{_currentVersion}）。");

            }
        }
        catch (Exception ex)
        {
            if (manual)
            {
                AppendLog($"[更新] 检查更新失败: {ex.Message}");
                CheckResult.Text = "检查更新失败，请稍后重试";
            }
        }
        finally
        {
            _isCheckingUpdate = false;
            CheckUpdateButton.Content = "检查更新";
            CheckUpdateButton.IsEnabled = InstallUpdateButton.IsEnabled = true;
            UpdateProgress.Visibility = Visibility.Collapsed;
        }
    }

    private async Task<(string? version, string? url, string? pkgUrl, string? notes)> FetchLatestVersionAsync()
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, "https://figcn.rainforest.org.cn/version.json");
            req.Headers.UserAgent.ParseAdd("FigCN-Windows");
            using var client = UpdateClient();
            using var resp = await client.SendAsync(req);
            if (resp.IsSuccessStatusCode)
            {
                var json = await resp.Content.ReadAsStringAsync();
                var manifest = JsonSerializer.Deserialize<VersionManifest>(json);
                if (manifest != null && !string.IsNullOrWhiteSpace(manifest.version))
                {
                    var v = manifest.version.Trim().TrimStart('v', 'V');
                    var pkg = manifest.win_x64_url
                        ?? $"https://github.com/kailous/FigCN/releases/download/v{v}/FigCN-win-x64.zip";
                    return (
                        v,
                        manifest.download_url ?? manifest.release_url,
                        pkg,
                        manifest.notes?.Trim()
                    );
                }
            }
        }
        catch { }

        using var ghReq = new HttpRequestMessage(HttpMethod.Get, "https://api.github.com/repos/kailous/FigCN/releases/latest");
        ghReq.Headers.UserAgent.ParseAdd("FigCN-Windows");
        ghReq.Headers.Accept.ParseAdd("application/vnd.github+json");
        using var fallback = UpdateClient();
        using var ghResp = await fallback.SendAsync(ghReq);
        ghResp.EnsureSuccessStatusCode();
        var ghJson = await ghResp.Content.ReadAsStringAsync();
        var release = JsonSerializer.Deserialize<GitHubReleaseInfo>(ghJson);
        var ver = release?.tag_name?.Trim().TrimStart('v', 'V');
        var pkgUrl = release?.assets?
            .FirstOrDefault(a => a.name.Contains("win", StringComparison.OrdinalIgnoreCase) && a.name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            ?.browser_download_url;
        var firstLine = release?.body?
            .Split('\n')
            .Select(s => s.Trim())
            .FirstOrDefault(s => !string.IsNullOrEmpty(s) && !s.StartsWith("#"));
        return (ver, release?.html_url, pkgUrl, firstLine);
    }

    private static bool IsVersionNewer(string remote, string local)
    {
        static int[] Parse(string v) => v
            .Trim().TrimStart('v', 'V')
            .Split('-')[0]
            .Split('.')
            .Select(p => int.TryParse(p, out var n) ? n : 0)
            .ToArray();
        var r = Parse(remote);
        var l = Parse(local);
        var len = Math.Max(r.Length, l.Length);
        for (var i = 0; i < len; i++)
        {
            var rv = i < r.Length ? r[i] : 0;
            var lv = i < l.Length ? l[i] : 0;
            if (rv != lv) return rv > lv;
        }
        return false;
    }

    private void OnCopyMcpConfigClick(object sender, RoutedEventArgs e)
    {
        try
        {
            System.Windows.Clipboard.SetText(Snippet.Text);
            ShowFeedback(FeedbackTone.Success, "已复制到剪贴板");
        }
        catch (Exception ex) { ShowFeedback(FeedbackTone.Error, ex.Message); }
    }

    private static string BridgeDirectory => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".figcn", "plugin-bridge");

    private async void OnSyncBridgeClick(object sender, RoutedEventArgs e) => await ManagePackAsync("install");
    private async void OnPackCheckClick(object sender, RoutedEventArgs e) => await ManagePackAsync("check");
    private async void OnPackRollbackClick(object sender, RoutedEventArgs e) => await ManagePackAsync("rollback");

    private async Task ManagePackAsync(string action)
    {
        if (!SyncBridgeButton.IsEnabled) return;
        PackCheck.IsEnabled = PackRollback.IsEnabled = SyncBridgeButton.IsEnabled = OpenBridgePluginButton.IsEnabled = false;
        string? file = null;
        try
        {
            var args = new List<string> { "mcp-pack", action };
            if (action is "install" or "check")
            {
                var resource = action == "check" ? "mcp-version.json" : "mcp-pack.json";
                using var client = UpdateClient();
                var data = await client.GetByteArrayAsync("https://figcn.rainforest.org.cn/" + resource);
                if (data.Length >= 4000000) throw new InvalidDataException("能力包过大");
                file = Path.GetTempFileName();
                await File.WriteAllBytesAsync(file, data);
                args.Add(file);
            }
            BridgeState.Text = await CoreProcessManager.RunOneShotAsync(args.ToArray());
            if (action is "install" or "rollback") ShowFeedback(FeedbackTone.Success, BridgeState.Text);
        }
        catch (Exception ex)
        {
            BridgeState.Text = "能力包操作失败，已保留本地文件。" + ex.Message;
        }
        finally
        {
            PackCheck.IsEnabled = PackRollback.IsEnabled = SyncBridgeButton.IsEnabled = OpenBridgePluginButton.IsEnabled = true;
            if (file != null) try { File.Delete(file); } catch (IOException) { }
            AppendLog("[MCP] " + BridgeState.Text);
        }
    }

    private string EnsureFixedBridgePluginDir()
    {
        var fixedDir = BridgeDirectory;
        if (BridgeFiles.IsReady(fixedDir)) return fixedDir;
        var procDir = Path.GetDirectoryName(Environment.ProcessPath) ?? AppContext.BaseDirectory;
        var candidates = new[]
        {
            Path.Combine(procDir, "plugin-bridge"),
            Path.Combine(AppContext.BaseDirectory, "plugin-bridge"),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "mcp", "plugin-bridge"))
        };
        var srcDir = candidates.FirstOrDefault(BridgeFiles.IsReady);
        if (srcDir != null)
        {
            BridgeFiles.Install(srcDir, fixedDir);
        }
        else
        {
            throw new InvalidDataException("请完整解压 FigCN 安装包并保留 plugin-bridge 文件夹");
        }
        return fixedDir;
    }

    private void OnOpenBridgePluginClick(object sender, RoutedEventArgs e)
    {
        try
        {
            var dir = EnsureFixedBridgePluginDir();
            var manifest = Path.Combine(dir, "manifest.json");
            Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{manifest}\"") { UseShellExecute = true });
            BridgeState.Text = "本地插件已就绪";
            AppendLog($"[MCP] 已校验并定位插件：{manifest}");
        }
        catch (Exception ex)
        {
            AppendLog($"[MCP] 打开插件目录失败：{ex.Message}");
            ShowFeedback(FeedbackTone.Error, "Bridge 插件校验失败，请完整解压安装包并检查目录权限");
        }
    }

    private void OnQuitClick(object sender, RoutedEventArgs e)
    {
        ((App)System.Windows.Application.Current).QuitApplication();
    }

    public void ShutdownCleanup()
    {
        _isShuttingDown = true;
        _generation++;
        _proxyWatchTimer.Stop();
        _updateCheckTimer.Stop();
        if (_isRunning || _isBusy)
        {
            _core.Stop();
            if (SystemProxyManager.HasBackupFile)
            {
                try { SystemProxyManager.ReleaseIfOwned(_config.ListenHost, _config.Port); } catch { }
            }
        }
    }
}
