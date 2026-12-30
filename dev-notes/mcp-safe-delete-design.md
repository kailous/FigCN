# Bridge 1.0.6 删除行为

使用 Figma 原生 remove() 和 commitUndo()，沿用只读保护与活跃文件选择。没有额外的权限分级、Bridge 弹窗、会话创建记录限制或全局撤销工具。与官方 use_figma 不同，FigCN 只开放结构化工具，不执行外部传入的任意脚本。

## 客户端约定

三个工具都声明 destructiveHint。dryRun 默认为 true。用户明确指定并授权删除的目标可传 dryRun=false，无需先提交预览。授权由调用客户端负责，Bridge 不验证聊天记录。新内核对携带 Origin 的请求仅允许预览。建议传 bridgeId 锁定目标。单个删除目标可传 expectedName，名称不符则停止。

- figma_delete_nodes 接受 nodeIds（1–100 项）。只接受当前页的非页面、非文档图层。拒绝锁定目标与锁定祖先，父子目标去重。删除父层会连同全部后代一起删除。预览统计后代，但不检查每个后代的锁定状态。
- figma_delete_variable 接受 variableId。figma_delete_variable_collection 接受 collectionId，连同所有成员一起删除。仅支持本地对象。预览提供变量数量，未检查全部绑定、别名及跨文件引用，不能视为无影响证明。

执行前解析所有目标。同步删除前后划分撤销边界。逐项检查 deleted、failed、skipped 和 undoWarning，部分失败时保留已经完成的结果，不自动重试或触发全局撤销。删除父层时 deleted 只列直接操作的目标。原生撤销的实际恢复范围以 Figma 实机测试为准。

## 验证边界

模拟测试覆盖预览、只读拒绝、名称变化、远程资源、跨页面、父子去重、部分失败和撤销边界。双端共用 Bridge。发布前在 macOS 和 Windows 的 Figma 测试副本验证原生撤销、变量引用、只读模式及版本升级。无真实设计稿删除。新内核的 Origin 限制不会因单独下载能力包而生效。
