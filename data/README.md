# FigCN 词典分发

正式词典由 [语言包仓库](https://github.com/kailous/figma-zh-CN-localized/tree/main/lang) 的 Publish FigCN dictionaries 工作流维护。Watcher 手动或批量审核后请求运行，定时任务也会检查待发布数据。官网数据库只处理申请、修订队列和已验证的缓存。

## 稳定接口

- /enhance-rules.json 保留旧版字段。仓库里的 fonts 是内置离线兜底，线上使用 lang/fonts.json。新增字体只在语言包仓库发布。
- /data/manifest.json 给出四个文件的版本、更新时间和 SHA-256。/data/plugins.json、/data/plugin-history.json、/data/fonts.json、/data/injection.json 返回经过校验的文件。
- /api/plugins、/api/plugins?archive=1、/api/fonts?catalog=1 和 /data/release.json 保持兼容。

## 更换来源

先在新位置发布相同结构的清单与词典，再修改 docs/enhance-rules.json 中 dictionaries.source 和 files。保留官网路径与响应结构。文件格式变化在 docs/lib/dictionaries.js 转换，旧客户端只依赖原接口。调整生产者仓库时同步迁移 GitHub Actions、队列只读凭据和维护端的触发目标。无需让普通用户更换客户端。

官网从 GitHub 读取清单与文件，整批校验后再切换。GitHub 和官网都有缓存，发布可能延迟。源文件异常时使用上次校验通过的版本。首次加载失败且无缓存时字体使用内置保底，插件接口返回 503。回滚时以更高版本发布旧内容。

## 注入字典

在语言包仓库修改 `lang/injection.json`，由同一发布工作流生成清单。FigCN 通过 `docs/enhance-rules.json` 的 `dictionaries.injection` 和 `dictionaries.files.injection` 加载。这里的 `data/injection.json` 仅供新客户端首次离线启动使用，发布客户端时同步快照。旧清单缺少此项时继续使用缓存或内置字典。

`rules.relative_time.enabled` 控制相对时间汉化，`styles` 指定匹配的显示形式，默认只处理 long。`dictionary.relative_time_locales` 将英文映射到 zh-CN，由 Intl 处理数字、单位与单复数。只接受声明式配置，新增规则类型需在内核实现。更新字典后重新加载 Figma 页面生效。
