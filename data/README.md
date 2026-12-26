# FigCN 公开数据

- plugins.json 与线上插件词典一致，ID 使用字符串。
- plugin-history.json 保留启用留档时的已发布版本，以及之后的每次发布、修改和撤回。以 ID 和 revision 定位版本。
- enhance-rules.json 为 docs/enhance-rules.json 合并已审核字体后的完整配置，包含搜索规则、选择器、样式、字体别名和拼音。
- Figma 主界面翻译保存在 [语言包仓库](https://github.com/kailous/figma-zh-CN-localized/blob/main/lang/zh.json)。

官网继续使用数据库处理审核并即时提供线上数据。GitHub Actions 每小时第 13、43 分计划同步，也可手动运行 Archive FigCN dictionaries。调度可能延后。仅数据变化时提交。遇到版本不一致、历史缺失或字体消失时停止写入，检查源数据后重跑。恢复时从指定提交取出文件，核对后经审核接口重新发布。直接编辑快照不会改变官网。

请勿提交后台密钥、个人偏好、待审核申请、反馈、访问记录或统计明细。
