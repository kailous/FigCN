## FigCN 4.2.7 · 豆包接入与端口显示

- **豆包和其他客户端放在同一行。** 打开「设置 → AI MCP → 快速接入 AI 客户端」，选最右侧的「豆包」即可预览并复制专用提示词。原来的「AI 接入提示词」改名为「通用提示词」。
- **Mac 端口显示修复。** 设置页侧栏现在显示完整地址，例如 `127.0.0.1:8080`。原来的 `8,080` 只是数字格式问题，实际端口没有变化，无需修改网络设置。

接入豆包时，先启用 AI MCP 和汉化服务，在目标设计文件里运行 FigCN Bridge，再把提示词粘贴到豆包本地工作模式，通过 `figma_get_status` 核对文件和页面。Bridge 仍为 1.1.1，已有该版本无需重新导入。

### 升级

4.2.6 用户可通过应用内检查更新升级。Intel Mac 从 4.2.5 升级时，请手动下载 `FigCN-mac-x86_64.zip`。手动安装前请停止服务并退出旧版，完整解压对应安装包。

macOS 13 及以上按芯片选择 Apple Silicon 或 Intel。Mac 包使用临时签名，未经 Apple 公证，Intel 版尚未经过 Intel 真机验证。Windows x64 需安装 .NET 8 桌面运行时。

[下载](https://figcn.rainforest.org.cn/) · [豆包接入指南](https://figcn.rainforest.org.cn/help.html#doubao) · [社区反馈](https://figcn.rainforest.org.cn/community.html?cat=bug)
