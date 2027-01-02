// Signals are scoped to a single core process by AppState.serviceID.
public struct TranslationCheck: Equatable {
    public enum Stage: Equatable {
        case waiting, served, chinese, english, unknown, offline, unavailable, unmatched
    }
    public private(set) var stage: Stage = .waiting
    public private(set) var hasPack = false
    public init() {}

    public mutating func record(_ line: String) {
        switch line {
        case "[FigCN] CHECK editor": stage = .waiting
        case "[FigCN] CHECK ready":
            hasPack = true
            if stage == .unavailable { stage = .waiting }
        case "[FigCN] CHECK unavailable":
            if !hasPack && stage == .waiting { stage = .unavailable }
        case "[FigCN] CHECK offline":
            if stage == .waiting || stage == .unavailable { stage = .offline }
        case "[FigCN] CHECK online":
            if stage == .offline { stage = .waiting }
        case "[FigCN] CHECK served":
            hasPack = true
            if stage != .chinese { stage = .served }
        case "[FigCN] CHECK unmatched": stage = .unmatched
        case "[FigCN] CHECK en":
            if stage != .unmatched && stage != .unavailable { stage = .english }
        case "[FigCN] CHECK unknown":
            if stage == .waiting || stage == .served { stage = .unknown }
        case "[FigCN] CHECK zh": stage = .chinese
        default: break
        }
    }

    public var title: String {
        switch stage {
        case .waiting: return "等待 Figma 加载中文"
        case .served: return "已提供中文语言包"
        case .chinese: return "已检测到中文界面"
        case .english: return "仍检测到英文界面"
        case .unknown: return "未能确认界面语言"
        case .offline: return "连接 Figma 失败"
        case .unavailable: return "中文语言包不可用"
        case .unmatched: return "未识别新版语言包"
        }
    }

    public func hint(wasOpen: Bool) -> String {
        switch stage {
        case .waiting:
            return wasOpen ? "保存后按 ⌘Q 退出 Figma，再打开。网页版请刷新。" :
                (hasPack ? "语言包已就绪。打开 Figma 设计文件，网页版请刷新。" : "请打开 Figma 设计文件，网页版请刷新。")
        case .served: return "还在确认界面语言。若仍是英文，请重启桌面端或刷新网页。"
        case .chinese: return "已在设计文件中识别到中文控件。"
        case .english: return "网页版请刷新。桌面端重启后仍是英文，可清理缓存再打开。"
        case .unknown: return "如果界面已是中文，无需操作。仍是英文时请重启或刷新。"
        case .offline: return "请检查网络和串联设置，然后重启汉化服务。"
        case .unavailable: return "请点击「更新语言包」，更新后重新打开设计文件。"
        case .unmatched: return "请检查 FigCN 更新。若仍是英文，请反馈运行日志。"
        }
    }

    public var allowsRepair: Bool {
        stage == .waiting || stage == .served || stage == .english || stage == .unknown
    }
}
