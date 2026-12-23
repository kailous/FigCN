# 常用插件侧边栏（仿 FigmaEX）开发复盘与踩坑记录

- **记录日期**：2026-12-23
- **关联版本**：v3.0.3（最终决定暂缓上线并移除，仅保留「双端开机自启动」与「中文字体搜索升级」）
- **状态**：已下线 / 归档备忘，待后续找到稳定直启方案后再评估重启

---

## 一、原始需求与目标

希望吸收 **FigmaEX** 最受设计师欢迎的「常用插件侧边栏」能力，作为 FigCN 的可选项：
1. 画布侧边常驻窄图标栏（类似 FigmaEX `ExBar`，46px 宽），支持悬停看中文备注、右键置顶/备注/移除、拖拽排序、点击展开中文搜索与管理面板；
2. 同步用户真实插件列表与高清图标，并区分「插件」与「效果」；
3. 点击图标能够直接启动对应插件，无需打开原生「工具」面板或走搜索。

---

## 二、FigmaEX 公开资料调研结论

- `Moonvy/figmaEX` GitHub 仓库**仅作讨论区，扩展源码未开源**。
- 仓库内可参考的公开资源：
  - `cover.png`：展示典型的 46px 窄竖排圆角图标栏形态（顶部三色 Logo 按钮 + 下方 30×30 圆角图标列）。
  - `note-name/zh-cn/note-name.json`：50+ 常用 Figma 插件的中文备注词典。
  - `Moonvy/Figma-CSS-Skins`（`figmex-skins/figmaex-toolbar.css` & `dark.css`）：揭示 `ExBar` 定位在画布右侧属性栏外侧（`right: 242px; top: 51px;`）或左侧图层栏外侧（`left: 261px; top: 71px;`），默认不遮挡属性栏。

---

## 三、Figma 2026 客户端实测踩坑全记录

### 坑 1：JS 合成快捷键（`⌘K` / `⌘/`）在 Figma 桌面端无效
- **现象**：通过 `dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', keyCode: 75, metaKey: true }))` 无法呼出 Quick Actions / Actions 面板。
- **原因**：
  1. Figma 桌面端（Electron）的全局快捷键走原生应用菜单加速器或校验 `e.isTrusted === true`，脚本合成事件会被忽略；
  2. 早期实现曾在同一循环里连续派发 `⌘K` 和 `⌘/`，即便生效也会导致弹窗刚打开又被第二个快捷键立刻切关闭。

### 坑 2：宽泛选择器误抓页面已有输入框和列表按钮
- **现象**：点击插件后只弹了「正在启动 xxx…」，没有继续打开面板也没有报错提示。
- **原因**：
  1. `findQuickActionsInput()` 使用了 `input[placeholder*='搜索']`，直接命中了页面里已经存在的其他搜索框，导致流程误判 Actions 弹窗已打开，把插件名填进了无关输入框。
  2. 扫描底部按钮时正则 `/actions/i` 误命中了左侧工具列表中大量的 `button[aria-label="More actions for <Name>"]`。
- **经验**：若需查找点击后新弹出的输入框，必须采用**触发前快照已有 `input` 集合 + 触发后做 DOM Diff** 的方式，严禁裸用 `placeholder*="搜索"`。

### 坑 3：UI3 底部工具栏同时挂载了 3 个 `toolbelt-actions` 按钮
- **实测 DOM 结果**：
  - 按钮属性为：`aria-label="操作"`、`data-tooltip="操作"`、`data-testid="操作-tool"`、`data-onboarding-key="toolbelt-actions"`。
  - 但 DOM 中**同时存在 3 个** `[data-onboarding-key="toolbelt-actions"]`（分别对应开发模式、设计模式、绘图模式工具栏）。
  - 直接用 `document.querySelector` 会抓到第 1 个处于隐藏/非激活态的开发模式按钮，点击完全无反应。
- **解法**：遍历所有候选节点，结合父链 `display/visibility/opacity/pointerEvents` 与 `document.elementFromPoint(cx, cy)` 命中测试，才能锁定当前屏幕上真正可见可点的按钮。

### 坑 4：Figma 2026 已原生内置左侧「工具」面板，且启动插件需要两步点击（导致 DOM 自动化体验不可用）
- **新版原生形态**：
  - Figma 2026 最左侧竖排导航栏（`x < 64px`）新增了手提箱图标的**「工具」面板**，内置「搜索 全部 工具」「源 / 分类」筛选、「最近使用」与「建议」列表，且自带真实高清图标。
- **两步启动交互**：
  1. 点击左侧「工具」列表里的插件行（如 `SmoothShadow`），**不会直接运行插件**，而是先在面板右侧弹出一个**详情预览浮窗**；
  2. 必须再点击详情浮窗底部的蓝色 **`运行` / `Run`** 按钮，插件窗口才会真正启动。
- **致命问题**：
  - 走「记录当前左侧标签页 → 点击左侧工具栏 → 等面板挂载 → 填入搜索框 → 等过滤结果 → 点击插件行 → 等详情浮窗 → 点击蓝色运行按钮 → 清空搜索框 → 切回原标签页」的整条 DOM 自动化链路过长、异步步骤过多，任何一步动画延迟或网络抖动都会失败，且界面会明显闪切左侧栏，**远达不到稳定可用的产品标准**。

### 坑 5：核心内部 API 探查结果（重要资产，下次直接用！）
在 Figma 2026 客户端 DevTools Console 实测发现了以下关键内部对象：

1. **`window.store`（Redux Store）可直接读取，极有价值！**
   - `window.store.getState()` 中包含以下插件/微件相关字段：
     - `installedPluginVersions.plugins`：用户已安装/保存的全部插件对象，含：
       - `plugin_id`（如 `"1582596167941990279"`）
       - `name`、`tagline`、`manifest.menu`
       - `redirect_icon_url`（形如 `/community/icon?resource_type=plugin&resource_id=...&fuid=...`，同源直出高清图标）
     - `publishedPlugins` / `fetchedPlugins`：加载过或运行过的社区插件，含：
       - `id`、`current_plugin_version_id`、`is_widget`（可精确区分插件与小组件）
       - `current_user_has_run`、`current_user_first_ran_at`
       - `versions[curVerId].redirect_icon_url` / `direct_icon_url`
     - `publishedWidgets` / `fetchedWidgets` / `whitelistedPlugins`
   - **结论**：以后获取用户真实插件列表、真实 ID、高清图标和精确类型，**完全不需要扫 DOM 或调外部搜索接口**，直接读 `window.store.getState()` 即可！

2. **`window.App.triggerAction` 与 `window.store.dispatch` 无法直接启动插件**
   - `window.App` 上暴露了 `triggerAction`，`window._fullscreen_` 上暴露了 `_actionHandler`。
   - 实测调用 `window.App.triggerAction('run-installed-plugin', { pluginId })` 返回 `undefined` 且无反应。
   - 对 `window.App.triggerAction` 和 `window.store.dispatch` 挂钩抓包后，手动点击原生「工具」栏插件及蓝色「运行」按钮，**两者均无任何调用日志**（插件真正启动时控制台会输出 `Clearing and silencing console.log from Figma`）。
   - **结论**：新版 Figma 启动插件的实际函数封装在 React 组件 / `rspackChunk_figma_web_bundler` 内部闭包中，不再经过公开的 `App.triggerAction` 或 Redux `dispatch`。

### 坑 6：原生「工具」面板混排「插件」「效果」「小组件」
- 新版「工具」面板将以下四类混排在一起：
  - 传统插件（拼图图标，如 `Shadowkit`、`SmoothShadow`、`Select Layers`）
  - 效果 / 着色器 / Make（波浪或方框图标，如 `Halftone`、`Dither`、`Crystal glass stroke`、`Liquid Metal`）
  - 小组件 / 微件（星标图标，如 `Approval Beat`、`Customizable Status Stamp + Dates`）
  - Web 工具（`W` 图标，如 `Glass It`）
- 仅靠 DOM 文本与 SVG 启发式判断容易误分类；若要准确分类，应以 `window.store` 数据源（`installedPluginVersions` / `publishedPlugins` / `publishedWidgets`）为准。

---

## 四、下次重启该功能的建议方向

> **核心原则：不再走「模拟点击左侧工具面板 + 搜索 + 点运行按钮」的脆弱 DOM 自动化路线。**

### 方向 A：攻克真正的「无面板直启函数」（若仍要做独立 EX 侧边栏）
1. 在 Figma 打开任意插件的详情预览浮窗时，直接检查蓝色 **`运行` 按钮**的 React Fiber（`__reactProps$...` 上的 `onClick` 函数体与闭包，或向上追溯 Fiber 树找到真正触发插件运行的模块函数）。
2. 或者在 `rspackChunk_figma_web_bundler` 中定位插件运行模块（例如按插件运行特征字符串检索模块导出）。
3. 只要拿到真正可用的 `runPluginById(pluginId, command)`，再配合已经验证可用的 `window.store.getState()`（`installedPluginVersions` + `publishedPlugins` + `redirect_icon_url`），即可实现**零 DOM 依赖、零闪烁、1ms 直启**。

### 方向 B：顺势增强原生「工具」面板（投入产出比更高）
既然 Figma 2026 已经自带左侧原生「工具」面板（带最近使用、高清图标和原生一键运行体验），更稳妥的路线是**不另造重复浮窗**，改为对原生「工具」面板做轻量无侵入增强：
- 在原生「搜索 全部 工具」输入框下方叠加**中文关键词搜插件**（已有的代理层翻译或候选条）；
- 为原生「工具」面板条目叠加**常用星标置顶区**与**中文备注标签**。
这样完全不破坏 Figma 原生启动链路，兼容性与稳定性最高。
