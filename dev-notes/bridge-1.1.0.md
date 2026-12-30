# Bridge 1.1.0 · FigCN 4.2.4

已随 FigCN 4.2.4 发布。签名包提供 65 个画布工具，Rust 内核追加列出文件和切换文件两个工具。客户端统一发现 67 个。保留协议 1。macOS 和 Windows 使用同一份插件与内核源码。新增本地文件功能需要 FigCN 4.2.4。

## 接入与边界

- 热更新能提供画布工具。已发布的旧内核不会增加本地导入、分块下发、视频和批量文件保存的参数，也没有新的超时策略。以 tools/list 返回的实际 schema 为准。
- 非浏览器请求支持从用户主目录下的 .figcn/imports/ 读取图片和 SVG。目录由用户或经授权的客户端创建。支持目录内绝对路径和相对路径，拒绝上级目录、符号链接和目录外文件。浏览器来源不提供这些路径入参和本地文件输出。
- 放入 .figcn/imports/flags/cn.png 和 us.png 后，可使用 figma_replace_images，参数为 `{"folder":"flags","parentId":"1:2"}`。主名精确匹配作用域内唯一可填充节点，重复、缺失时记录单项错误。指定单项 nodeId 时直接定位，parentId 只限定名称搜索。导入新图层用 figma_import_images。文件夹仅一层，不递归，最多 50 张，总计 16 MiB。文件预读取失败则整批不下发。写入失败按项报告。使用 index 保留其他填充，不传会替换全部填充。
- 大型命令由内核按 512 KiB 分块，通过 SSE 下发，UI 重组。结果仍使用单次 HTTP POST，32 MiB 请求上限。未实现断点续传。原图读取和导出单文件最大 16 MiB。视频导出限顶层动画画板。保存到 .figcn/exports/ 下的随机新文件，不覆盖已有文件。
- 发布版本 4.2.3 的导出只支持 PNG 和 SVG。当前内核新增 JPG、PDF、GIF、MP4 和 WebM 的文件格式校验。仅支持的导出工具提供 output=file。
- 批量操作只允许白名单动作。省略 dryRun 默认只检查动作名、部分必要字段和向前引用，不能预测 Figma 权限、字体、布局等运行时错误。dryRun=false 后前后调用 commitUndo，默认遇错停止。continueOnError=true 可继续。已完成操作不自动回滚。禁止内嵌删除、切换文件或嵌套批量。重要改动前可以单独调用 figma_save_version。
- 没有开放任意 JS 执行。代码映射使用组件插件数据，勿写密钥或私有代码内容。不会发布到官方 Code Connect。设计上下文 code 模式提供 CSS，框架代码由调用方生成。团队库仅列举已启用变量库，团队组件和样式仍需已发布 key。
- HTML 转图层使用浏览器临时布局，输入内容不在画布中运行。只支持常见静态标签、基础内联样式和可编辑文本，使用本机可用字体。复杂样式、图片、伪元素、外部样式表、脚本、嵌入内容、交互和网页字体无法完整还原。
- 对已获授权的网页，浏览器客户端可载入 scripts/capture-figcn-section.js，在页面内调用 captureFigcnSection(element)，把返回的 html、width 作为 figma_html_to_figma 参数。代码自身不导航、不发送请求。可见文本可能包含隐私数据，按用户指定范围选取。页面采集需要浏览器权限，Bridge 不会自行打开网址。
- FigJam 工具接收结构化节点和边，Mermaid 由 AI 转为对应结构。Motion 和 Shader 使用宿主公开的接口，受客户端版本、文件类型和访问权限限制。未接入官方云端评论、帐号席位、分支、新建云文件、生成插件或 Shader 源码、AI 图片生成等服务。

## 批量创建示例

```json
{
  "dryRun": true,
  "operations": [
    {"action":"create_frame","ref":"card","args":{"name":"名片","layoutMode":"VERTICAL","padding":16,"itemSpacing":8}},
    {"action":"create_text","args":{"parentId":"$card","text":"产品设计","fontSize":20,"lineHeight":28}},
    {"action":"create_shape","args":{"parentId":"$card","type":"RECTANGLE","width":120,"height":24,"fill":"#1570EF"}}
  ]
}
```

## 验证记录与下一步

- macOS Swift 调试构建、Rust 调试构建、Windows WPF 交叉编译、Swift 与 C# 同步及回退测试、Windows 恢复逻辑测试均在 macOS 主机执行。GitHub Actions 的 macOS 与 Windows 原生构建、Rust 测试及版本检查通过。未在 Windows 实机操作 GUI。
- 运行 scripts/test-mcp-authoring.mjs、test-mcp-design.mjs、test-text-colors.mjs、test-bridge-versions.mjs。前者使用签名包和模拟 Figma API。HTTP/SSE 测试使用临时 HOME、真实 Rust 进程和模拟 Figma 宿主，覆盖 1.0.7 升级、回退、旧版本拒绝、文件路由、Origin 限制和分块。
- scripts/test-bridge-html.cjs 需要 Playwright 和 Chrome。在真实浏览器检查共用插件 DOM、静态布局、文本采集、过滤脚本和官网桌面/移动端工具搜索。
- 后续优先在 macOS 和 Windows 的真实 Figma 副本检查导入、布局和字体、组件变体、批操作撤销、历史版本、视频、Shader、FigJam。已从 GitHub Release 取回两个原生包与离线插件包，SHA-256、压缩包完整性、双端版本及插件文件校验通过。
