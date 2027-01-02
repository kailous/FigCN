using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows;
using Forms = System.Windows.Forms;

namespace FigCN;

public partial class App : System.Windows.Application
{
    private Mutex? _singleInstanceMutex;
    private Forms.NotifyIcon? _trayIcon;
    private MainWindow? _mainWindow;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        _singleInstanceMutex = new Mutex(true, "FigCN_SingleInstance_Mutex", out bool createdNew);
        if (!createdNew)
        {
            System.Windows.MessageBox.Show("FigCN 已在运行中，请在系统托盘查看。", "FigCN", MessageBoxButton.OK, MessageBoxImage.Information);
            Shutdown();
            return;
        }

        _mainWindow = new MainWindow();
        SetupTrayIcon();

        var isAutoStart = e.Args.Any(a => a.Equals("--autostart", StringComparison.OrdinalIgnoreCase));
        if (isAutoStart)
        {
            _mainWindow.TriggerAutoStartIfReady();
        }
        else
        {
            _mainWindow.Show();
        }
    }

    private void SetupTrayIcon()
    {
        Icon? icon = null;
        var icoPath = Path.Combine(AppContext.BaseDirectory, "icon.ico");
        if (File.Exists(icoPath))
        {
            icon = new Icon(icoPath);
        }

        var menu = new Forms.ContextMenuStrip();
        menu.Items.Add("打开控制面板", null, (_, _) => ShowMainWindow());
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add("启动代理", null, (_, _) => _mainWindow?.TriggerStartFromTray());
        menu.Items.Add("停止代理", null, (_, _) => _mainWindow?.TriggerStopFromTray());
        menu.Items.Add("恢复汉化", null, (_, _) => _mainWindow?.TriggerReclaimFromTray());
        menu.Items.Add("恢复系统代理", null, (_, _) => _mainWindow?.TriggerRestoreFromTray());
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add("退出", null, (_, _) => QuitApplication());

        _trayIcon = new Forms.NotifyIcon
        {
            Icon = icon ?? SystemIcons.Application,
            Text = "FigCN (Beta)",
            Visible = true,
            ContextMenuStrip = menu
        };
        _trayIcon.DoubleClick += (_, _) => ShowMainWindow();
        _trayIcon.BalloonTipClicked += (_, _) => ShowMainWindow();
        _trayIcon.MouseClick += (_, args) =>
        {
            if (args.Button == Forms.MouseButtons.Left)
            {
                ToggleMainWindow();
            }
        };
    }

    public void ShowResourceUpdate(string names)
    {
        _trayIcon?.ShowBalloonTip(6000, "FigCN 资源已更新",
            names + "已更新。重新加载 Figma 页面即可查看最新内容。", Forms.ToolTipIcon.Info);
    }

    public void UpdateTrayHijackedState(bool hijacked)
    {
        if (_trayIcon == null) return;
        _trayIcon.Text = hijacked ? "FigCN - 系统代理已被接管" : "FigCN (Beta)";
    }

    internal const string KeepTitle = "请保持 FigCN 为系统代理";
    internal const string KeepBody = "FigCN 已自动恢复两次。其他代理工具保持运行即可，若提示接管系统代理，请选择取消。";

    public void ShowKeepProxyReminder() =>
        _trayIcon?.ShowBalloonTip(8000, KeepTitle, KeepBody, Forms.ToolTipIcon.Info);

    public void ShowProxyHijackedNotification(bool isReminder)
    {
        if (_trayIcon == null) return;
        var title = isReminder ? "FigCN 系统代理仍处于被接管状态" : "FigCN 系统代理已被其他工具接管";
        var body = isReminder
            ? "检测到你正在使用 Figma，当前系统代理未指向 FigCN，点击打开控制面板恢复汉化。"
            : "系统代理已被其他工具修改，FigCN 汉化可能暂时失效。点击打开控制面板一键恢复汉化。";
        _trayIcon.ShowBalloonTip(6000, title, body, Forms.ToolTipIcon.Warning);
    }

    private void ShowMainWindow()
    {
        if (_mainWindow == null) return;
        if (!_mainWindow.IsVisible) _mainWindow.Show();
        if (_mainWindow.WindowState == WindowState.Minimized) _mainWindow.WindowState = WindowState.Normal;
        _mainWindow.Activate();
    }

    private void ToggleMainWindow()
    {
        if (_mainWindow == null) return;
        if (_mainWindow.IsVisible)
        {
            _mainWindow.Hide();
        }
        else
        {
            ShowMainWindow();
        }
    }

    public void QuitApplication()
    {
        _mainWindow?.ShutdownCleanup();
        if (_trayIcon != null)
        {
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
        }
        _singleInstanceMutex?.ReleaseMutex();
        _singleInstanceMutex?.Dispose();
        Shutdown();
    }
}
