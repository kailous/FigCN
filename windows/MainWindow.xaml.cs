using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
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
    string Upstream = ""
);

public record DetectResult(
    string upstream,
    string source,
    string? client_name,
    bool skipped_self,
    string? error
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

    private readonly CoreProcessManager _core = new();
    private readonly DispatcherTimer _proxyWatchTimer;
    private AppConfig _config = new();
    private bool _isLoadingConfig = true;
    private bool _isRunning;
    private bool _isBusy;
    private bool _isShuttingDown;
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
            VersionText.Text = $"v{ver.Major}.{ver.Minor}.{ver.Build}";
        }
        _proxyWatchTimer = new DispatcherTimer
        {
            Interval = TimeSpan.FromSeconds(3)
        };
        _proxyWatchTimer.Tick += (_, _) => EvaluateProxyOwnership();
        LoadConfig();
        RefreshBanners();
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
        UpstreamCheck.IsChecked = _config.UpstreamEnabled;
        UpstreamInput.Text = _config.Upstream;
        UpdateInputEnabledState();
        _isLoadingConfig = false;
    }

    private void SaveConfig()
    {
        if (_isLoadingConfig) return;
        var port = int.TryParse(PortInput.Text.Trim(), out var p) && p is >= 1 and <= 65535 ? p : 8080;
        var host = string.IsNullOrWhiteSpace(HostInput.Text) ? "127.0.0.1" : HostInput.Text.Trim();
        _config = new AppConfig(
            ListenHost: host,
            Port: port,
            UpstreamEnabled: UpstreamCheck.IsChecked == true,
            Upstream: UpstreamInput.Text.Trim()
        );
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
            File.WriteAllText(ConfigPath, JsonSerializer.Serialize(_config));
        }
        catch { }
    }

    private void RefreshBanners()
    {
        var trusted = CertAndCacheManager.IsCATrusted();
        CertBanner.Visibility = trusted ? Visibility.Collapsed : Visibility.Visible;
        InstallCAButton.Content = trusted ? "重装证书" : "安装证书";
        BackupBanner.Visibility = SystemProxyManager.HasBackupFile && !_isRunning ? Visibility.Visible : Visibility.Collapsed;
        HijackBanner.Visibility = _isRunning && _proxyHijacked ? Visibility.Visible : Visibility.Collapsed;
    }

    private void EvaluateProxyOwnership()
    {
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

    private void ReclaimSystemProxy()
    {
        if (!_isRunning) return;
        try
        {
            SystemProxyManager.SetSystemProxy(_config.ListenHost, _config.Port);
            ClearHijackState(logRecovery: false);
            AppendLog("[系统代理] 已重新接管系统代理。");
        }
        catch (Exception ex)
        {
            AppendLog($"[系统代理] 重新接管失败: {ex.Message}");
        }
    }

    private void OnReclaimProxyClick(object sender, RoutedEventArgs e) => ReclaimSystemProxy();

    private void OnIgnoreHijackClick(object sender, RoutedEventArgs e)
    {
        if (!_proxyHijacked) return;
        _hijackMutedForCurrentSession = true;
        AppendLog("[系统代理] 已忽略本次被接管提醒。");
    }

    private void UpdateInputEnabledState()
    {
        var locked = _isRunning || _isBusy;
        var upOn = UpstreamCheck.IsChecked == true;
        UpstreamCheck.IsEnabled = !locked;
        UpstreamInput.IsEnabled = upOn && !locked;
        DetectButton.IsEnabled = upOn && !locked;
        HostInput.IsEnabled = !locked;
        PortInput.IsEnabled = !locked;
        PrimaryButton.IsEnabled = !_isBusy;
    }

    private void SetStatus(string text, string hexColor)
    {
        StatusText.Text = text;
        StatusDot.Fill = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(hexColor));
    }

    private void AppendLog(string line)
    {
        Dispatcher.Invoke(() =>
        {
            LogBox.AppendText(line + Environment.NewLine);
            LogBox.ScrollToEnd();
        });
    }

    private void OnConfigInputChanged(object sender, RoutedEventArgs e) => SaveConfig();

    private void OnUpstreamToggleChanged(object sender, RoutedEventArgs e)
    {
        if (_isLoadingConfig) return;
        var on = UpstreamCheck.IsChecked == true;
        if (on)
        {
            var host = string.IsNullOrWhiteSpace(HostInput.Text) ? "127.0.0.1" : HostInput.Text.Trim();
            var port = int.TryParse(PortInput.Text.Trim(), out var p) ? p : 8080;
            if (SystemProxyManager.IsSystemProxyPointingTo(host, port))
            {
                _isLoadingConfig = true;
                UpstreamCheck.IsChecked = false;
                _isLoadingConfig = false;
                AppendLog("[上游] 检测到系统代理已指向自身端口，请先恢复系统代理后再开启上游。");
                System.Windows.MessageBox.Show("检测到系统代理已指向本程序监听端口，请先停止并恢复系统代理。", "FigCN");
                UpdateInputEnabledState();
                return;
            }
        }
        UpdateInputEnabledState();
        SaveConfig();
        if (on && string.IsNullOrWhiteSpace(UpstreamInput.Text))
        {
            _ = DetectUpstreamAsync();
        }
    }

    private async void OnDetectClick(object sender, RoutedEventArgs e) => await DetectUpstreamAsync();

    private async Task DetectUpstreamAsync()
    {
        DetectButton.IsEnabled = false;
        var host = string.IsNullOrWhiteSpace(HostInput.Text) ? "127.0.0.1" : HostInput.Text.Trim();
        var port = int.TryParse(PortInput.Text.Trim(), out var p) ? p : 8080;
        AppendLog($"[探测] 正在检测系统代理与常见本地端口（自动跳过 {host}:{port}）...");

        try
        {
            var json = await CoreProcessManager.RunOneShotAsync("detect-upstream", "--self-host", host, "--self-port", port.ToString());
            var res = JsonSerializer.Deserialize<DetectResult>(json);
            if (res != null && !string.IsNullOrEmpty(res.upstream))
            {
                UpstreamInput.Text = res.upstream;
                SaveConfig();
                var label = !string.IsNullOrWhiteSpace(res.client_name) ? res.client_name : res.source;
                AppendLog($"[探测] 发现 {label} ({res.upstream})");
            }
            else
            {
                AppendLog("[探测] 未发现可用上游代理。");
            }
        }
        catch (Exception ex)
        {
            AppendLog($"[探测] 失败: {ex.Message}");
        }
        finally
        {
            UpdateInputEnabledState();
        }
    }

    private void OnPrimaryClick(object sender, RoutedEventArgs e)
    {
        if (_isRunning) StopProxy();
        else StartProxy();
    }

    public void TriggerStartFromTray() => Dispatcher.Invoke(() => { if (!_isRunning && !_isBusy) StartProxy(); });
    public void TriggerStopFromTray() => Dispatcher.Invoke(() => { if (_isRunning && !_isBusy) StopProxy(); });
    public void TriggerReclaimFromTray() => Dispatcher.Invoke(() => { if (_isRunning && !_isBusy) ReclaimSystemProxy(); });
    public void TriggerRestoreFromTray() => Dispatcher.Invoke(RestoreSystemProxy);

    private void StartProxy()
    {
        SaveConfig();
        _isBusy = true;
        UpdateInputEnabledState();
        SetStatus("启动中…", "#E59400");

        var host = _config.ListenHost;
        var port = _config.Port;
        var upstream = _config.UpstreamEnabled ? _config.Upstream : null;
        AppendLog($"[启动] 正在启动 figcn-core ({host}:{port})...");

        try
        {
            _core.Start(
                host,
                port,
                upstream,
                onLog: AppendLog,
                onReady: () => Dispatcher.Invoke(() =>
                {
                    try
                    {
                        SystemProxyManager.SetSystemProxy(host, port);
                        _isBusy = false;
                        _isRunning = true;
                        ClearHijackState(logRecovery: false);
                        _proxyWatchTimer.Start();
                        SetStatus("运行中", "#2ECC71");
                        PrimaryButton.Content = "停止代理并恢复网络";
                        PrimaryButton.Background = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#C0392B"));
                        PrimaryButton.BorderBrush = PrimaryButton.Background;
                        AppendLog($"[系统代理] 已设置为 {host}:{port}。");
                        RefreshBanners();
                        UpdateInputEnabledState();
                    }
                    catch (Exception ex)
                    {
                        _isBusy = false;
                        _isRunning = false;
                        _core.Stop();
                        SetStatus("异常", "#E74C3C");
                        AppendLog($"[系统代理] 设置失败: {ex.Message}");
                        UpdateInputEnabledState();
                    }
                }),
                onExit: code => Dispatcher.Invoke(() =>
                {
                    if (_isRunning || _isBusy)
                    {
                        _proxyWatchTimer.Stop();
                        _isRunning = false;
                        _isBusy = false;
                        ClearHijackState(logRecovery: false);
                        SetStatus(code == 0 ? "未启动" : $"异常({code})", code == 0 ? "#888888" : "#E74C3C");
                        PrimaryButton.Content = "启动汉化代理";
                        PrimaryButton.Background = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#0A66C2"));
                        PrimaryButton.BorderBrush = PrimaryButton.Background;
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
            AppendLog($"[启动失败] {ex.Message}");
            UpdateInputEnabledState();
        }
    }

    private void StopProxy()
    {
        _isBusy = true;
        _proxyWatchTimer.Stop();
        UpdateInputEnabledState();
        SetStatus("停止中…", "#E59400");
        _core.Stop();
        _isRunning = false;
        ClearHijackState(logRecovery: false);

        if (SystemProxyManager.HasBackupFile)
        {
            try
            {
                SystemProxyManager.RestoreSystemProxy();
                AppendLog("[系统代理] 已恢复此前备份的系统代理。");
            }
            catch (Exception ex)
            {
                AppendLog($"[系统代理] 恢复失败: {ex.Message}");
            }
        }

        _isBusy = false;
        SetStatus("未启动", "#888888");
        PrimaryButton.Content = "启动汉化代理";
        PrimaryButton.Background = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#0A66C2"));
        PrimaryButton.BorderBrush = PrimaryButton.Background;
        RefreshBanners();
        UpdateInputEnabledState();
    }

    private async void OnInstallCAClick(object sender, RoutedEventArgs e)
    {
        AppendLog("[证书] 正在准备并安装 FigCN 根证书...");
        try
        {
            var certPath = await CoreProcessManager.RunOneShotAsync("init-ca");
            var msg = CertAndCacheManager.InstallCA(certPath);
            AppendLog($"[证书] {msg}");
            RefreshBanners();
        }
        catch (Exception ex)
        {
            AppendLog($"[证书] 安装失败: {ex.Message}");
            System.Windows.MessageBox.Show($"证书安装失败：\n{ex.Message}", "FigCN");
        }
    }

    private async void OnUpdateCacheClick(object sender, RoutedEventArgs e)
    {
        AppendLog("[语言包] 正在拉取最新中文语言包到本地缓存...");
        try
        {
            var args = _config.UpstreamEnabled && !string.IsNullOrWhiteSpace(_config.Upstream)
                ? new[] { "update-cache", "--upstream", _config.Upstream }
                : new[] { "update-cache" };
            var output = await CoreProcessManager.RunOneShotAsync(args);
            foreach (var line in output.Split('\n', StringSplitOptions.RemoveEmptyEntries))
            {
                AppendLog(line.Trim());
            }
            AppendLog("[语言包] 更新完成。");
        }
        catch (Exception ex)
        {
            AppendLog($"[语言包] 更新失败: {ex.Message}");
        }
    }

    private void OnClearCacheClick(object sender, RoutedEventArgs e)
    {
        var (cleared, errors) = CertAndCacheManager.ClearFigmaCache();
        AppendLog(errors.Count == 0
            ? $"[缓存] 已清理 {cleared} 个 Figma 缓存目录。"
            : $"[缓存] 部分清理失败: {string.Join("; ", errors)}");
    }

    private void OnRestoreProxyClick(object sender, RoutedEventArgs e) => RestoreSystemProxy();

    private void RestoreSystemProxy()
    {
        try
        {
            SystemProxyManager.RestoreSystemProxy();
            ClearHijackState(logRecovery: false);
            AppendLog("[系统代理] 已手动恢复备份的系统代理。");
            RefreshBanners();
        }
        catch (Exception ex)
        {
            AppendLog($"[系统代理] 恢复失败: {ex.Message}");
        }
    }

    private void OnToggleLogClick(object sender, RoutedEventArgs e)
    {
        var show = LogBox.Visibility != Visibility.Visible;
        LogBox.Visibility = show ? Visibility.Visible : Visibility.Collapsed;
        ToggleLogButton.Content = show ? "隐藏日志" : "查看日志";
    }

    private void OnQuitClick(object sender, RoutedEventArgs e)
    {
        ((App)System.Windows.Application.Current).QuitApplication();
    }

    public void ShutdownCleanup()
    {
        _isShuttingDown = true;
        _proxyWatchTimer.Stop();
        if (_isRunning)
        {
            _core.Stop();
            if (SystemProxyManager.HasBackupFile)
            {
                try { SystemProxyManager.RestoreSystemProxy(); } catch { }
            }
        }
    }
}
