# MCP 文本颜色

两端需同时更新 core 和 plugin-bridge，重启服务、重开插件并刷新 MCP 工具列表。旧 Bridge 不识别 rangeFills，不能只更新 core。

- 混色节点返回 text.rangeFills。figma_update_node 可传 rangeFills 数组，例如 [{"start":3,"end":5,"fill":"#FB530B"}]。UTF-16 左闭右开，直接覆盖该范围的填充。
- figma_replace_text_color 示例 {"nodeIds":["1:2"],"from":"#B11F22","to":"#FB530B","digitsOnly":true}。只处理列出的文本节点。核对 matches、skippedSegments 和 failed 后传 dryRun=false 重新扫描并写入。matched 和 applied 按连续区间计数。部分失败时先重新预览，必要时在 Figma 撤销。
- 运行 node scripts/test-text-colors.mjs 和 bash scripts/test-bridge-sync.sh。双端编译与模拟测试已通过，待在 macOS 和 Windows 实机确认设置页换行、Figma 混合字体和绑定颜色、只读预览、写入及撤销。本地验证结果见下文。

## 组件、变量与设计检查

更新后先检查 figma_get_status 的 capabilities。需要 components 和 variables。当前共 23 个工具。启用只读保护时允许检索、统计、预览，阻止导入、改选区和写入。

- figma_find_nodes 按 scope、nodeType、name、text、color 组合筛选。默认递归选区，scope=page 查当前页。figma_audit_styles 按 RGB 和字体规格统计图层数，不区分透明度。figma_get_text_runs 读取排版和填充细节。传 nextOffset 作为下一次 offset，直到返回 null。
- figma_select_nodes 定位当前页节点。figma_batch_rename 传 updates，每项包含 nodeId、expectedName、name，先预览，原名不符的节点会跳过。
- figma_get_components 默认检索当前页本地组件，allPages=true 可能耗时。传实例 ID 作为 nodeId 读取主组件、组件集、完整属性名和变体。发布组件使用 figma_import_asset 按 key 导入。figma_edit_instance 使用 create、swap、set 分步操作，set 的 properties 要保留属性名后缀。
- figma_get_library_variables 获取已启用库的集合 key，再传 collectionKey 查变量。figma_import_asset 的 kind=VARIABLE 可按 key 导入。figma_get_variables 查询本地变量、模式及值，支持 name、offset 和 limit。
- figma_edit_variable 的 createCollection、addMode、create、set 分别创建集合、增加模式、创建变量、修改值。改值影响所有引用该变量的图层。远程变量只读。figma_bind_variable 支持普通纯色画笔和尺寸、间距、可见性等属性，unbind=true 解除。figma_set_variable_mode 用 modeId 切换，用 inherit=true 恢复继承。
- 导入、实例操作、变量操作直接执行，不支持 dryRun。远程库发布、删除资源、枚举团队远程组件目录不在本次范围。
- 已运行 node scripts/test-mcp-design.mjs 和 Rust 工具注册检查。待两端实机核对授权库导入、变体、变量生效和原生撤销，以及设置页与 Bridge 运行提示。大文件全页检索可能超过 25 秒，优先按选区检索。

## macOS 本机测试包

在 dist-swift/mcp-local-23/FigCN.app 验证了 Release 组装、本地临时签名、内置 Bridge 一致性。运行以下命令分别通过 53 和 13 次 JSON-RPC 请求。每次启动隔离端口和临时缓存，加载包内 code.js，模拟 Figma API 和插件窗口消息转发。未测试真实插件窗口、Figma 写入、Windows 实机。没有切换已运行的 18456 服务或替换已安装的 Bridge。

```sh
node scripts/test-mcp-design.mjs dist-swift/mcp-local-23/FigCN.app
node scripts/test-text-colors.mjs dist-swift/mcp-local-23/FigCN.app
```
