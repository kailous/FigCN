# 通用 AI 接入提示词

双端共享 macos/Sources/FigCN/AISetup.md。macOS 发布脚本复制到应用资源目录，Windows 作为程序集资源嵌入。

已在 macOS 上完成 Swift 编译、Windows 交叉编译和模板生成、缺失回退测试。发布前待在双端安装包中检查默认预设、长文滚动、切换预设后复制全文以及修改端口后的剪贴板内容，确认界面无截断。

## 独立更新

内置基线为 1.0.0。日常发布只编辑 docs/prompts/ai-setup.md，递增版本后在签名机执行下列命令，检查两个文件并随官网发布。不要覆盖同版本内容，客户端只安装更高版本。签名密钥沿用 FIGCN_MCP_KEY，私钥不得入库。

```sh
OPENSSL=/opt/homebrew/opt/openssl@3/bin/openssl python3 scripts/sign-prompt.py 1.0.1
cargo test --manifest-path core/Cargo.toml prompt::
```

客户端从 https://figcn.rainforest.org.cn/prompts/manifest.json 获取包含正文的签名清单，限制 128 KiB。启动、设置页及定时检查共用 ~/.figcn/prompts/checked 的 24 小时窗口，失败也计入。手动检查不受时间限制。缓存 manifest.json 与 previous.json 均在读取时验签。回退后暂停自动检查，手动恢复成功才解除。新版内容与当前内置相同无需重复缓存。将来提升内置基线时同步更新 AISetup.md、Rust BUILTIN 和双端初始版本显示。

已完成本地签名、内核自动测试、Swift 编译与 WPF 交叉编译。官网尚未部署，待双端实机检查线上更新、回退、恢复更新及界面显示。
