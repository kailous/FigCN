using FigCN.Services;
using System.Net.NetworkInformation;
using Microsoft.Win32;
using System.Windows;
using System.Windows.Controls;

namespace FigCN;

public partial class MainWindow
{
    private string _detectedUpstream = "";
    private SystemProxyBackup? _previewSnapshot, _pendingSnapshot;
    private Task _preview = Task.CompletedTask;
    private bool _syncingMode;
    private NetworkRoute? _networkRoute;
    private bool _networkUnavailable, _checkingNetwork;
    private int _networkEpoch, _retryDelay = 5, _loginRetries, _loginEpoch;
    private bool _powerSubscribed;
    private string? _conflictReason;
    private ProxyConflictWindow _conflicts = new();

    private ProxyMode Mode => _config.ConnectionMode ?? ProxyMode.Automatic;
    private string EffectiveUpstream => Mode switch
    {
        ProxyMode.Manual => _config.Upstream.Trim(),
        ProxyMode.Automatic => _detectedUpstream,
        _ => ""
    };

    private void OnDismissProxyReminder(object sender, RoutedEventArgs e) =>
        KeepProxyBanner.Visibility = Visibility.Collapsed;

    private void ConfirmRecovery()
    {
        if (!_isRunning || _isShuttingDown || _proxyHijacked ||
            !SystemProxyManager.IsSystemProxyPointingTo(_config.ListenHost, _config.Port) ||
            !_conflicts.ConfirmedRecovery(Environment.TickCount64)) return;
        KeepProxyTitle.Text = App.KeepTitle;
        KeepProxyBody.Text = App.KeepBody;
        KeepProxyBanner.Visibility = Visibility.Visible;
        FeedbackBanner.Visibility = Visibility.Collapsed;
        AppendLog("[网络] 已自动恢复两次，请保持 FigCN 为系统代理。");
        ((App)System.Windows.Application.Current).ShowKeepProxyReminder();
    }

    private string RouteHint()
    {
        if (_recovering) return "正在验证新网络，请稍候…";
        if (_proxyHijacked) return _conflictReason ?? "请恢复汉化，或保持当前网络";
        if (_upstreamHint != null) return _upstreamHint;
        if (Mode == ProxyMode.Direct) return "强制直连 · 不自动接管";
        if (Mode == ProxyMode.Manual) return UpstreamLabel(null);
        if (_checkingNetwork || (_isRunning && !_networkUnavailable && _translation.Stage == TranslationStage.Offline)) return "正在确认 Figma 连接…";
        if (_networkUnavailable) return "正在等待网络恢复，将自动重试";
        return _networkRoute?.Label(_detectedUpstream.Length > 0) ?? "自动跟随系统网络";
    }

    private void OnSmartToggle(object sender, RoutedEventArgs e)
    {
        if (_isLoadingConfig || _syncingMode) return;
        ModePicker.SelectedIndex = SmartToggle.IsChecked == true ? (int)ProxyMode.Automatic : (int)ProxyMode.Direct;
    }

    private void OnModeChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_isLoadingConfig || ModePicker.SelectedIndex < 0) return;
        ResetNetworkChecks();
        _networkRoute = null;
        _syncingMode = true;
        SmartToggle.IsChecked = ModePicker.SelectedIndex == (int)ProxyMode.Automatic;
        _syncingMode = false;
        _upstreamHint = null;
        _previewSnapshot = null;
        SaveConfig();
        UpdateInputEnabledState();
        PreviewRoute();
    }

    private void WatchNetwork()
    {
        NetworkChange.NetworkAddressChanged += NetworkChanged;
        try
        {
            SystemEvents.PowerModeChanged += PowerChanged;
            _powerSubscribed = true;
        }
        catch (InvalidOperationException) { /* Session has no power notifications. */ }
    }

    private void PowerChanged(object sender, PowerModeChangedEventArgs e)
    {
        if (e.Mode == PowerModes.Resume) NetworkChanged(sender, EventArgs.Empty);
    }

    private void NetworkChanged(object? sender, EventArgs args) =>
        Dispatcher.InvokeAsync(() => ScheduleNetworkCheck());

    private void ResetNetworkChecks()
    {
        _networkEpoch++;
        _loginEpoch++;
        _loginRetries = 0;
        _retryDelay = 5;
        _checkingNetwork = _networkUnavailable = false;
    }

    private async void ScheduleLoginRetry(int seconds)
    {
        var epoch = ++_loginEpoch;
        await Task.Delay(TimeSpan.FromSeconds(seconds));
        await _preview;
        if (epoch == _loginEpoch && !_isShuttingDown && !_isRunning && !_isBusy)
            StartProxy();
    }

    private void OnCheckNetworkClick(object sender, RoutedEventArgs e) => ScheduleNetworkCheck(0);

    // Recheck the current route without ever reclaiming the system proxy.
    // Ignore superseded results, including a disconnect during a newer check.
    private async void ScheduleNetworkCheck(int seconds = 2)
    {
        if (_isShuttingDown || Mode != ProxyMode.Automatic) return;
        var epoch = ++_networkEpoch;
        _checkingNetwork = false;
        await Task.Delay(TimeSpan.FromSeconds(seconds));
        if (epoch != _networkEpoch || _isShuttingDown) return;
        if (_isBusy || _detectingUpstream || _recovering) { ScheduleNetworkCheck(); return; }
        if (!_isRunning) { _previewSnapshot = null; PreviewRoute(); return; }
        var snapshot = SystemProxyManager.Snapshot();
        if (_proxyHijacked || snapshot?.Owned(_config.ListenHost, _config.Port) != true) return;
        var generation = _generation;
        bool Current() => epoch == _networkEpoch && generation == _generation && _isRunning &&
            !_isShuttingDown && !_recovering && snapshot == SystemProxyManager.Snapshot();
        _checkingNetwork = true;
        RefreshStatus();
        try
        {
            var report = await VerifyRouteAsync(EffectiveUpstream);
            if (!Current()) return;
            if (_networkUnavailable) AppendLog("[网络] 已恢复 Figma 连接");
            _networkRoute = report;
            _networkUnavailable = false;
            _retryDelay = 5;
            _translation.Record("[FigCN] CHECK online");
            _upstreamHint = null;
        }
        catch (InvalidOperationException)
        {
            if (!Current()) return;
            if (!_networkUnavailable) AppendLog("[网络] 暂时无法连接 Figma，等待网络恢复");
            _networkUnavailable = true;
            _networkRoute = null;
            ScheduleNetworkCheck(_retryDelay);
            _retryDelay = Math.Min(60, _retryDelay * 3);
        }
        finally
        {
            if (epoch == _networkEpoch) _checkingNetwork = false;
            if (!_isShuttingDown) RefreshStatus();
        }
    }

    private async Task<NetworkRoute> VerifyRouteAsync(string route)
    {
        var args = new List<string> { "check-route", "--details", "--self-port", _config.Port.ToString() };
        if (route.Length > 0) args.AddRange(new[] { "--upstream", route });
        else if (_config.FastDirectEnabled) args.Add("--fast-direct");
        try
        {
            var raw = await CoreProcessManager.RunOneShotAsync(args.ToArray());
            return await Task.Run(() => NetworkRoute.Decode(raw));
        }
        catch (Exception) { /* Present a fixed error without proxy details. */ }
        throw new InvalidOperationException(route.Length == 0 ? "暂时连不上 Figma，请检查网络或 VPN" : "本机代理无法连接 Figma，请检查代理后重试");
    }

    private void PreviewRoute()
    {
        if (Mode != ProxyMode.Automatic || _isRunning || _isBusy || _detectingUpstream || _isShuttingDown) return;
        var snapshot = SystemProxyManager.Snapshot();
        if (snapshot == null) { _previewSnapshot = null; _upstreamHint = "无法读取系统代理，请重试"; RefreshStatus(); return; }
        if (_previewSnapshot == snapshot) return;
        _previewSnapshot = snapshot;
        _preview = CheckAutomaticAsync(snapshot);
    }

    private async Task<bool> CheckAutomaticAsync(SystemProxyBackup snapshot, bool start = false)
    {
        var checkingRoute = false;
        _detectingUpstream = true;
        _upstreamHint = "正在检查 Figma 连接…";
        UpdateInputEnabledState();
        try
        {
            var route = snapshot.Route(_config.Port);
            checkingRoute = true;
            var verified = await VerifyRouteAsync(route);
            if (_isShuttingDown || Mode != ProxyMode.Automatic) return false;
            if (snapshot != SystemProxyManager.Snapshot()) throw new InvalidOperationException("系统代理已变化，请重新启动汉化服务");
            _networkRoute = verified;
            if (start) _loginRetries = 0;
            _detectedUpstream = route;
            _upstreamHint = null;
            _previewSnapshot = snapshot;
            AppendLog("[智能代理] " + RouteHint());
            return true;
        }
        catch (InvalidOperationException ex)
        {
            if (_isShuttingDown) return false;
            _networkRoute = null;
            _detectedUpstream = "";
            if (!start) { _upstreamHint = ex.Message; return false; }
            if (checkingRoute && _loginRetries > 0)
            {
                _loginRetries--;
                _upstreamHint = "正在等待网络就绪，将自动重试";
                ScheduleLoginRetry(_loginRetries == 1 ? 5 : 15);
                return false;
            }
            _loginRetries = 0;
            return UpstreamFailed(ex.Message);
        }
        finally
        {
            _detectingUpstream = false;
            if (!start && snapshot != SystemProxyManager.Snapshot()) ScheduleNetworkCheck();
            UpdateInputEnabledState();
        }
    }

    // A live route is changed only while the external tool owns the system
    // proxy. Never stop the core for an unverified replacement.
    private async Task<bool> RecoverAsync(bool reclaim, bool automatic)
    {
        if (!_isRunning || _isBusy || _recovering || _isShuttingDown) return false;
        var generation = _generation;
        var epoch = _restoreEpoch;
        bool Stale() => !_isRunning || _isShuttingDown || generation != _generation || epoch != _restoreEpoch;
        _recovering = true;
        SystemProxyBackup? snapshot = null;
        if (reclaim) { ResetNetworkChecks(); _translation = new(); }
        RefreshStatus();
        try
        {
            snapshot = SystemProxyManager.Snapshot() ?? throw new InvalidOperationException("无法读取系统代理，请重试");
            var ours = snapshot.Owned(_config.ListenHost, _config.Port);
            if (reclaim && ours) { ClearHijackState(true); return true; }
            if (Mode == ProxyMode.Automatic)
            {
                if (!reclaim && !ours) return false;
                var route = reclaim ? snapshot.Route(_config.Port) : EffectiveUpstream;
                var verified = await VerifyRouteAsync(route);
                if (Stale()) return false;
                if (snapshot != SystemProxyManager.Snapshot()) return true; // Watch the new owner next tick.
                _networkRoute = verified;
                if (!automatic) { _conflicts = new(); _guardPaused = false; }
                if (route != _detectedUpstream)
                {
                    _detectedUpstream = route;
                    _upstreamHint = null;
                    AppendLog("[智能代理] 线路已变化，正在切换内核");
                    _generation++;
                    _proxyWatchTimer.Stop();
                    _isRunning = false;
                    _activeListener = null;
                    _core.Stop();
                    StartProxy(switching: true, expected: snapshot);
                    return true;
                }
            }
            else if (Mode == ProxyMode.Manual)
            {
                var args = new[] { "detect-upstream", "--self-host", _config.ListenHost, "--self-port",
                    _config.Port.ToString(), "--verify", EffectiveUpstream };
                var result = System.Text.Json.JsonSerializer.Deserialize<DetectResult>(await CoreProcessManager.RunOneShotAsync(args));
                if (Stale()) return false;
                if (string.IsNullOrWhiteSpace(result?.upstream)) throw new InvalidOperationException("手动上游不可用，请检查端口");
            }
            if (!reclaim) { _upstreamHint = null; return true; }
            SystemProxyManager.SetSystemProxy(_config.ListenHost, _config.Port, snapshot, reclaim: true);
            if (!SystemProxyManager.IsSystemProxyPointingTo(_config.ListenHost, _config.Port))
                throw new InvalidOperationException("代理再次被改写");
            _upstreamHint = null;
            ClearHijackState(true);
            ShowFeedback(FeedbackTone.Success, "已恢复汉化代理，请刷新设计文件");
            if (automatic) ConfirmRecovery();
            return true;
        }
        catch (Exception ex)
        {
            if (Stale()) return false;
            if (snapshot != null && snapshot != SystemProxyManager.Snapshot()) return true;
            var reason = ex is InvalidOperationException ? ex.Message : "代理复检失败，请检查代理后重试";
            AppendLog("[智能代理] " + reason);
            if (reclaim) { _guardPaused = true; _conflictReason = reason; }
            else _upstreamHint = reason;
            ShowFeedback(FeedbackTone.Error, reason);
            return false;
        }
        finally { _recovering = false; RefreshStatus(); }
    }
}
