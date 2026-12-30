# Bridge 1.0.5 与内核配套改动

- 两端使用同一 Bridge、签名能力包和内核实现。重新加载插件后验证团队库权限。导入变量时先查集合，再用变量自身的发布 key。
- figma_get_page_structure 默认按直接子层分页，limit 默认 50、上限 200，depth 为 0–4，默认 2。返回精简大纲，名称最长 200 个 UTF-16 码元。详情改用 figma_get_node。先以 depth=0 获取完整目录，下一页使用返回的 nodeId 和 nextOffset 作为 nodeId、offset。嵌套分支有 nextOffset 时使用分支 id 续读。分页期间如图层顺序有变化，应重新读取。
- figma_export_image 默认 inline。新版内核、Bridge 1.0.5 和不携带 Origin 的本机客户端可传 output=file。固定写入 ~/.figcn/exports/，随机文件名、禁止覆盖。单文件最大 16 MiB。默认内联 SVG 超过 48000 字节、PNG 超过 512000 字节时会提示切换。用户自行管理已保存文件。
- 同一活跃目标可保留最近 64 个已确认会话。切换文件时清除原确认，仍只允许操作全局活跃文件。多文件无状态 HTTP 请求须带 bridgeId。请等待切换成功再并发读取。此改动不保证不同客户端同时编辑不同文件。
- 未发布。待在 macOS 和 Windows 真机验证团队库真实资源、Figma 插件重载、实际大型文件导出、WorkBuddy 并发复测。两端应同时升级应用内核，仅更新 Bridge 不会给旧内核增加本地文件导出能力。
