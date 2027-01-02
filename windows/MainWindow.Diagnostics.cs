using System.Diagnostics;
using System.IO;
using System.Windows;
using FigCN.Services;
using Forms = System.Windows.Forms;

namespace FigCN;

public partial class MainWindow
{
    private TranslationCheck _translation = new();
    private bool _figmaWasOpen, _hasFigmaCache, _repairing;

    private static bool FigmaRunning()
    {
        var apps = Process.GetProcessesByName("Figma");
        foreach (var app in apps) app.Dispose();
        return apps.Length > 0;
    }

    private void InspectStartup(bool preview = true)
    {
        if (_isRunning || _isBusy || _repairing) return;
        if (preview) PreviewRoute();
        _figmaWasOpen = FigmaRunning();
        _hasFigmaCache = CertAndCacheManager.HasFigmaCache();
        RefreshBanners();
    }

    private async Task CheckAlreadyOpenAsync(int generation)
    {
        if (!_figmaWasOpen) return;
        await Task.Delay(TimeSpan.FromSeconds(30));
        if (generation != _generation || _isShuttingDown || !_isRunning || !_figmaWasOpen ||
            _translation.Stage != TranslationStage.Waiting || !FigmaRunning()) return;
        _translation.Record("[FigCN] CHECK unknown");
        RefreshStatus();
    }

    private void RefreshTranslation(bool connected)
    {
        var confirmed = connected && !_networkUnavailable && _translation.Stage == TranslationStage.Chinese;
        if (_isRunning && !_isBusy)
        {
            SetStatus(_recovering ? "正在适配新网络" : _proxyHijacked ? "系统代理已被接管" :
                _networkUnavailable ? "暂时连不上 Figma" : !connected ? "请检查本地证书" :
                _translation.Title, confirmed ? "#2ECC71" : "#E59400");
        }
        LangStep.Fill = confirmed ? System.Windows.Media.Brushes.LightGreen : System.Windows.Media.Brushes.Gray;
        Endpoint.Text = TranslationHint(connected, confirmed);
        NetworkRetry.Visibility = _isRunning && _networkUnavailable && !_proxyHijacked ? Visibility.Visible : Visibility.Collapsed;
        NetworkRetry.Content = _checkingNetwork ? "正在检查…" : "重新检查网络";
        NetworkRetry.IsEnabled = !_checkingNetwork;
        RepairButton.Visibility = connected && !_networkUnavailable && _translation.AllowsRepair ? Visibility.Visible : Visibility.Collapsed;
        RepairButton.Content = _repairing ? "正在处理…" : "仍是英文？修复桌面端…";
        RepairButton.IsEnabled = ClearCacheButton.IsEnabled = !_isBusy && !_repairing && !_detectingUpstream;
        PrimaryButton.IsEnabled = !_isBusy && !_repairing && !_detectingUpstream && (_isRunning || _trusted);
    }

    private string TranslationHint(bool connected, bool confirmed)
    {
        if (_isBusy) return "正在处理系统代理，请稍候…";
        if (_isRunning)
        {
            if (_recovering) return "正在确认 Figma 连接，验证通过后再恢复汉化。";
            if (_proxyHijacked) return "已保留当前网络，汉化可能暂时失效。";
            if (_networkUnavailable) return "请检查网络或代理。连接恢复后会自动继续汉化。";
            if (!connected) return "安装后请完全退出 Figma 再打开。";
            if (confirmed) return $"{_config.ListenHost}:{_config.Port} · " + (_config.FastDirectEnabled ? "智能加速" : "标准连接");
            return _translation.Hint(_figmaWasOpen);
        }
        if (!_trusted) return "安装证书后即可开启汉化服务。";
        if (_figmaWasOpen) return "Figma 已打开。开启服务后请完全退出再打开。";
        return _hasFigmaCache ? "检测到桌面缓存。开启服务后若仍是英文，可在此修复。" :
            "开启汉化服务，再打开 Figma 或刷新网页。";
    }

    private async void OnRepairClick(object sender, RoutedEventArgs e)
    {
        if (_repairing || _isBusy || _detectingUpstream) return;
        bool reopen = sender == RepairButton;
        var generation = _generation;
        var exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Figma", "Figma.exe");
        var apps = Process.GetProcessesByName("Figma");
        try
        {
            if (reopen && !File.Exists(exe))
            {
                ShowFeedback(FeedbackTone.Info, "未找到 Figma 默认安装目录。请手动重启，网页版请刷新。");
                return;
            }

            var hasCache = CertAndCacheManager.HasFigmaCache();
            var action = new Forms.TaskDialogButton(reopen ? (apps.Length > 0 ? "仅重启" : "打开 Figma") : "清理缓存");
            var clean = new Forms.TaskDialogButton("清理并打开");
            var dialog = new Forms.TaskDialogPage
            {
                Caption = "FigCN",
                Heading = reopen ? "重新打开 Figma？" : "清理 Figma 桌面缓存？",
                Text = "请先保存并同步工作。" + (apps.Length == 0 ? "" : "将请求 Figma 退出，未退出时不会清理。")
                    + (reopen ? (hasCache ? "建议先重启，仍为英文再清理缓存。网页版请刷新。" : "没有检测到桌面缓存。网页版请刷新。") : "清理后需手动重新打开 Figma。"),
                AllowCancel = true
            };
            dialog.Buttons.Add(action);
            if (reopen && hasCache) dialog.Buttons.Add(clean);
            var cancel = Forms.TaskDialogButton.Cancel;
            dialog.Buttons.Add(cancel);
            dialog.DefaultButton = cancel;
            var choice = Forms.TaskDialog.ShowDialog(new System.Windows.Interop.WindowInteropHelper(this).Handle, dialog);
            if ((choice != action && choice != clean) || generation != _generation || _isShuttingDown) return;
            _repairing = true;
            RefreshStatus();
            foreach (var app in apps)
            {
                if (!app.HasExited && app.MainWindowHandle != IntPtr.Zero) app.CloseMainWindow();
            }
            for (var i = 0; i < 48 && FigmaRunning(); ++i) await Task.Delay(250);
            if (generation != _generation || _isShuttingDown) return;
            if (FigmaRunning())
            {
                ShowFeedback(FeedbackTone.Error, "Figma 仍在运行，未清理。请从托盘退出后重试。");
                return;
            }
            if (!reopen || choice == clean)
            {
                var (cleared, errors) = await Task.Run(() => CertAndCacheManager.ClearFigmaCache());
                if (generation != _generation || _isShuttingDown) return;
                _hasFigmaCache = CertAndCacheManager.HasFigmaCache();
                AppendLog($"[缓存] 已清理 {cleared} 个目录，失败 {errors.Count} 个。");
                if (errors.Count > 0)
                {
                    ShowFeedback(FeedbackTone.Error, "部分缓存清理失败，请检查文件权限后重试。");
                    return;
                }
                ShowFeedback(FeedbackTone.Info, cleared > 0 ? "已清理桌面缓存，请重新打开设计文件" : "未发现需要清理的缓存");
            }
            _figmaWasOpen = false;
            _translation.Record("[FigCN] CHECK editor");
            if (reopen) Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false })?.Dispose();
        }
        catch (Exception ex)
        {
            AppendLog($"[修复] {ex.Message}");
            ShowFeedback(FeedbackTone.Error, "修复未完成，请手动重启 Figma 并查看运行日志。");
        }
        finally
        {
            foreach (var app in apps) app.Dispose();
            _repairing = false;
            RefreshStatus();
        }
    }
}
