# FigCN 词典发布

GitHub main 是正式数据源。为使官网直接部署同一份文件，原 data 下的 JSON 已移入官网目录。

- [插件词典](../docs/data/plugins.json)
- [插件发布和撤回历史](../docs/data/plugin-history.json)
- [增强配置、字体和拼音](../docs/enhance-rules.json)
- [Figma 主界面语言包](https://github.com/kailous/figma-zh-CN-localized/blob/main/lang/zh.json)

官网数据库负责申请、审核队列和修订编号。Watcher 审核后请求运行 Publish FigCN dictionaries。网页审核和触发失败的任务由每 15 分钟一次的计划任务接手，GitHub 调度可能延迟。工作流使用专用只读密钥读取已审核数据，合并到 main 的词典，校验并提交。Vercel 部署成功后官网才切换。无变更不重复提交，推送冲突时重跑。若部署失败，在 Vercel 重试对应提交。

修改插件通过 Watcher 发布新修订，撤回也会形成新版本。配置直接走 Git 提交。回滚时恢复目标内容并保留历史最高修订编号，防止队列重放。不要把密钥、私人设置、原始提交记录写入仓库。
