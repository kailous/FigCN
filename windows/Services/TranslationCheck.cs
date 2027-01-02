namespace FigCN.Services;

// Keep in sync with ProxyPolicy. MainWindow rejects logs from older generations.
internal enum TranslationStage { Waiting, Served, Chinese, English, Unknown, Offline, Unavailable, Unmatched }

internal sealed class TranslationCheck
{
    internal TranslationStage Stage { get; private set; }
    internal bool HasPack { get; private set; }

    internal void Record(string line)
    {
        switch (line)
        {
            case "[FigCN] CHECK editor": Stage = TranslationStage.Waiting; break;
            case "[FigCN] CHECK ready":
                HasPack = true;
                if (Stage == TranslationStage.Unavailable) Stage = TranslationStage.Waiting;
                break;
            case "[FigCN] CHECK unavailable":
                if (!HasPack && Stage == TranslationStage.Waiting) Stage = TranslationStage.Unavailable;
                break;
            case "[FigCN] CHECK offline":
                if (Stage is TranslationStage.Waiting or TranslationStage.Unavailable) Stage = TranslationStage.Offline;
                break;
            case "[FigCN] CHECK online":
                if (Stage == TranslationStage.Offline) Stage = TranslationStage.Waiting;
                break;
            case "[FigCN] CHECK served":
                HasPack = true;
                if (Stage != TranslationStage.Chinese) Stage = TranslationStage.Served;
                break;
            case "[FigCN] CHECK unmatched": Stage = TranslationStage.Unmatched; break;
            case "[FigCN] CHECK en":
                if (Stage is not (TranslationStage.Unmatched or TranslationStage.Unavailable)) Stage = TranslationStage.English;
                break;
            case "[FigCN] CHECK unknown":
                if (Stage is TranslationStage.Waiting or TranslationStage.Served) Stage = TranslationStage.Unknown;
                break;
            case "[FigCN] CHECK zh": Stage = TranslationStage.Chinese; break;
        }
    }

    internal string Title => Stage switch
    {
        TranslationStage.Served => "已提供中文语言包",
        TranslationStage.Chinese => "已检测到中文界面",
        TranslationStage.English => "仍检测到英文界面",
        TranslationStage.Unknown => "未能确认界面语言",
        TranslationStage.Offline => "连接 Figma 失败",
        TranslationStage.Unavailable => "中文语言包不可用",
        TranslationStage.Unmatched => "未识别新版语言包",
        _ => "等待 Figma 加载中文"
    };

    internal string Hint(bool wasOpen) => Stage switch
    {
        TranslationStage.Served => "还在确认界面语言。若仍是英文，请重启桌面端或刷新网页。",
        TranslationStage.Chinese => "已在设计文件中识别到中文控件。",
        TranslationStage.English => "网页版请刷新。桌面端重启后仍是英文，可清理缓存再打开。",
        TranslationStage.Unknown => "如果界面已是中文，无需操作。仍是英文时请重启或刷新。",
        TranslationStage.Offline => "请检查网络和串联设置，然后重启汉化服务。",
        TranslationStage.Unavailable => "请点击「更新语言包」，更新后重新打开设计文件。",
        TranslationStage.Unmatched => "请检查 FigCN 更新。若仍是英文，请反馈运行日志。",
        _ when wasOpen => "请保存工作，完全退出 Figma 再打开。网页版请刷新。",
        _ => HasPack ? "语言包已就绪。打开 Figma 设计文件，网页版请刷新。" : "请打开 Figma 设计文件，网页版请刷新。"
    };

    internal bool AllowsRepair => Stage is TranslationStage.Waiting or TranslationStage.Served
        or TranslationStage.English or TranslationStage.Unknown;
}
