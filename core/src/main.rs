mod ca;
mod enhance;
mod export;
mod imports;
mod lang;
mod mcp;
mod netopt;
mod pack;
mod prompt;
mod proxy;
mod upstream;

use anyhow::Result;
use clap::{Parser, Subcommand};
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Parser)]
#[command(name = "figcn-core", version, about = "FigCN 轻量代理内核")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    Prompt { action: String, file: Option<PathBuf> },
    McpPack { action: String, file: Option<PathBuf> },
    /// 启动本地代理服务
    Serve {
        #[arg(long, default_value = "127.0.0.1")]
        host: String,
        #[arg(long, default_value_t = 8080)]
        port: u16,
        /// 监听端口被占用时允许由系统分配可用端口
        #[arg(long)]
        auto_port: bool,
        #[arg(long)]
        upstream: Option<String>,
        #[arg(long)]
        ca_dir: Option<PathBuf>,
        #[arg(long)]
        cache_dir: Option<PathBuf>,
        /// 启用 Figma 智能加速（直连优选 IP；若配置了上游代理则对比双路自动择优）
        #[arg(long, default_value_t = false)]
        fast_direct: bool,
        /// 启用中文搜插件（中文名、关键词和卡片简介）
        #[arg(long, default_value_t = false)]
        enhance_plugin_search: bool,
        /// 启用中文字体选择器增强（中文名显示、中文搜索与字体收藏）
        #[arg(long, default_value_t = false)]
        enhance_font_picker: bool,
        /// 启用上下文菜单（按选中图层类型动态切换）
        #[arg(long, default_value_t = false)]
        enhance_ui3_toolbar: bool,
        /// 启用常用插件侧边栏（右侧贴边浮窗，0ms 原生秒开插件）
        #[arg(long, default_value_t = false)]
        enhance_plugin_sidebar: bool,
        /// 启用本地原生双协议 Figma MCP 服务（支持 Streamable HTTP 与 SSE）
        #[arg(long, default_value_t = false)]
        mcp: bool,
        /// MCP 服务本地监听端口（仅绑定 127.0.0.1）
        #[arg(long, default_value_t = mcp::DEFAULT_MCP_PORT)]
        mcp_port: u16,
    },
    /// 初始化并输出本地根证书路径
    InitCa {
        #[arg(long)]
        ca_dir: Option<PathBuf>,
    },
    /// 仅验证系统当前的本地代理，或确认退出代理后可以直连。永不搜索备用端口。
    CheckRoute {
        #[arg(long)]
        upstream: Option<String>,
        #[arg(long)]
        self_port: u16,
        /// 直连时沿用现有优选 IP 缓存
        #[arg(long)]
        fast_direct: bool,
        /// 返回供桌面端识别当前线路的临时信息
        #[arg(long)]
        details: bool,
    },
    /// 自动探测可用上游代理（自动过滤自身监听端口）
    DetectUpstream {
        #[arg(long, default_value = "127.0.0.1")]
        self_host: String,
        #[arg(long, default_value_t = 8080)]
        self_port: u16,
        /// 仅验证手动填写的地址，不替换为其他候选
        #[arg(long, conflicts_with = "previous")]
        verify: Option<String>,
        /// 上次自动发现的地址，作为本次侦测的后备
        #[arg(long)]
        previous: Option<String>,
    },
    /// 更新语言包、增强规则、字体词典、插件词典和注入字典
    UpdateCache {
        #[arg(long)]
        upstream: Option<String>,
        #[arg(long)]
        cache_dir: Option<PathBuf>,
    },
    /// 测速并优选 Figma 节点（配置 --upstream 时同步对比直连与上游代理速度）
    Speedtest {
        #[arg(long)]
        upstream: Option<String>,
        #[arg(long)]
        cache_dir: Option<PathBuf>,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

fn default_base_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".figcn")
}

#[tokio::main]
async fn main() -> Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();

    let cli = Cli::parse();
    let base = default_base_dir();

    match cli.command {
        Commands::Prompt { action, file } => {
            println!("{}", prompt::manage(&base.join("prompts"), &action, file.as_deref())?);
        }
        Commands::McpPack { action, file } => {
            println!("{}", pack::manage(&base, &action, file.as_deref())?);
        }
        Commands::Serve {
            host,
            port,
            auto_port,
            upstream,
            ca_dir,
            cache_dir,
            fast_direct,
            enhance_plugin_search,
            enhance_font_picker,
            enhance_ui3_toolbar,
            enhance_plugin_sidebar,
            mcp,
            mcp_port,
        } => {
            let ca_path = ca_dir.unwrap_or_else(|| base.join("ca"));
            let cache_path = cache_dir.unwrap_or_else(|| base.join("cache"));

            let marker = cache_path.join("manual-update");
            let mut seen = std::fs::read(&marker).ok();
            let listener = proxy::bind_proxy(&host, port, auto_port, mcp.then_some(mcp_port)).await?;
            let port = listener.local_addr()?.port();
            let upstream_mode = Arc::new(upstream::UpstreamMode::parse(
                upstream.as_deref(),
                &host,
                port,
            )?);
            let tls_connector = proxy::build_tls_connector();
            let ca = Arc::new(ca::CaAuthority::load_or_create(&ca_path)?);
            let rules = Arc::new(lang::RuleEngine::new(
                cache_path.clone(),
                Arc::clone(&upstream_mode),
                tls_connector.clone(),
            )?);
            let enhance_flags = enhance::EnhanceFlags {
                plugin_search: enhance_plugin_search,
                font_picker: enhance_font_picker,
                ui3_toolbar: enhance_ui3_toolbar,
                plugin_sidebar: enhance_plugin_sidebar,
            };
            let enhance_engine = Arc::new(enhance::EnhanceEngine::new(
                enhance_flags,
                &base,
                cache_path.clone(),
                Arc::clone(&upstream_mode),
                tls_connector.clone(),
            )?);

            let fast_dns = Arc::new(if fast_direct {
                netopt::FastDnsMap::new(
                    &cache_path,
                    true,
                    upstream.clone(),
                    Arc::clone(&upstream_mode),
                    tls_connector.clone(),
                )?
            } else {
                netopt::FastDnsMap::disabled(
                    &cache_path,
                    Arc::clone(&upstream_mode),
                    tls_connector.clone(),
                )
            });

            let figma_pool = Arc::new(proxy::FigmaUpstreamPool::new(
                Arc::clone(&upstream_mode),
                Arc::clone(&fast_dns),
            ));

            let mcp_state = if mcp {
                Some(mcp::McpState::new(mcp_port))
            } else {
                None
            };

            let state = Arc::new(proxy::ProxyState {
                ca,
                rules,
                enhance: enhance_engine,
                mcp: mcp_state.clone(),
                upstream: upstream_mode,
                fast_dns,
                tls_connector,
                figma_pool,
            });

            println!(
                "[FigCN] CA 就绪: {}",
                state.ca.cert_path.display()
            );
            println!(
                "[FigCN] 缓存目录: {}",
                state.rules.cache_dir().display()
            );
            if enhance_flags.any_enabled() {
                println!(
                    "[FigCN] 增强模块: 中文搜插件={} | 中文字体={} | 上下文菜单={} | 插件侧边栏={}",
                    enhance_flags.plugin_search,
                    enhance_flags.font_picker,
                    enhance_flags.ui3_toolbar,
                    enhance_flags.plugin_sidebar
                );
            }
            let running = Arc::clone(&state);
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                    if let Ok(next) = std::fs::read(&marker) {
                        if seen.as_ref() != Some(&next) {
                            running.rules.invalidate_cache().await;
                            running.enhance.reload_cache().await;
                            seen = Some(next);
                            println!("[FigCN] 已重新加载手动更新的缓存");
                        }
                    }
                }
            });
            proxy::check_connection(state.clone());
            state.rules.spawn_startup_preload();
            state.enhance.spawn_startup_preload();
            state.fast_dns.spawn_background_tasks();
            if let Some(ms) = mcp_state {
                tokio::spawn(async move {
                    if let Err(e) = mcp::run_mcp_server_with_state(ms).await {
                        eprintln!("[FigCN] MCP 服务启动失败 (127.0.0.1:{mcp_port}): {e:#}");
                    }
                });
            }
            proxy::run_server(listener, state).await?;
        }
        Commands::InitCa { ca_dir } => {
            let ca_path = ca_dir.unwrap_or_else(|| base.join("ca"));
            let ca = ca::CaAuthority::load_or_create(&ca_path)?;
            println!("{}", ca.cert_path.display());
        }
        Commands::CheckRoute { upstream, self_port, details, fast_direct } => {
            let cache = base.join("cache");
            let direct_cache = (fast_direct && upstream.is_none() && cache.is_dir()).then_some(cache.as_path());
            let report = upstream::check_route(upstream.as_deref(), self_port, details, direct_cache).await?;
            if details {
                println!("{}", serde_json::to_string(&report)?);
            } else {
                println!("OK");
            }
        }
        Commands::DetectUpstream {
            self_host,
            self_port,
            verify,
            previous,
        } => {
            let res = upstream::detect_upstream(&self_host, self_port, verify, previous).await;
            println!("{}", serde_json::to_string(&res)?);
        }
        Commands::UpdateCache {
            upstream,
            cache_dir,
        } => {
            let cache_path = cache_dir.unwrap_or_else(|| base.join("cache"));
            let upstream_mode = Arc::new(upstream::UpstreamMode::parse(
                upstream.as_deref(),
                "127.0.0.1",
                0,
            )?);
            let tls = proxy::build_tls_connector();
            let engine = lang::RuleEngine::new(
                cache_path.clone(),
                Arc::clone(&upstream_mode),
                tls.clone(),
            )?;
            let language = async {
                tokio::time::timeout(std::time::Duration::from_secs(45), engine.update_all())
                    .await.map_err(|_| anyhow::anyhow!("语言包更新超时"))?
            };
            let dictionaries = async {
                let enh = enhance::EnhanceEngine::new(
                    enhance::EnhanceFlags::default(), &base, cache_path.clone(), upstream_mode, tls,
                )?;
                // If the rules endpoint fails, still try the cached dictionary paths.
                let rules = enh.update_remote_rules().await.map(|_| ());
                let (fonts, plugins, injection) = enh.refresh_dictionaries(true, true).await;
                Ok::<_, anyhow::Error>([("增强规则", rules), ("字体词典", fonts), ("插件词典", plugins), ("注入字典", injection)])
            };
            let (lang, other) = tokio::join!(language, dictionaries);
            let mut results = vec![("语言包", lang)];
            match other {
                Ok(items) => results.extend(items),
                Err(e) => results.push(("增强规则和词典", Err(e))),
            }
            if results.iter().any(|(_, r)| r.is_ok()) {
                let notify = (|| -> std::io::Result<()> {
                    let tmp = cache_path.join(format!("manual-{}.tmp", std::process::id()));
                    std::fs::write(&tmp, format!("{:?}", std::time::SystemTime::now()))?;
                    std::fs::rename(tmp, cache_path.join("manual-update"))
                })();
                results.push(("写入缓存更新标记", notify.map_err(Into::into)));
            }
            let mut failed = false;
            let mut report = Vec::new();
            for (name, result) in results {
                match result {
                    Ok(()) => report.push(format!("[FigCN] {name}：成功")),
                    Err(e) => {
                        failed = true;
                        report.push(format!("[FigCN] {name}失败：{e}"));
                    }
                }
            }
            if failed {
                anyhow::bail!("{}", report.join("\n"));
            }
            println!("{}", report.join("\n"));
        }
        Commands::Speedtest {
            upstream,
            cache_dir,
            json,
        } => {
            let cache_path = cache_dir.unwrap_or_else(|| base.join("cache"));
            let upstream_mode = Arc::new(upstream::UpstreamMode::parse(
                upstream.as_deref(),
                "127.0.0.1",
                0,
            )?);
            let tls_connector = proxy::build_tls_connector();
            let summary = netopt::run_speedtest(
                &cache_path,
                upstream,
                upstream_mode,
                tls_connector,
                !json,
            )
            .await?;
            if json {
                println!("{}", serde_json::to_string(&summary)?);
            } else {
                if summary.upstream.is_some() {
                    println!(
                        "[FigCN] 双路测速完成：{} 域名选直连 · {} 域名选代理（共 {}/{}，耗时 {}ms）",
                        summary.direct_count,
                        summary.upstream_count,
                        summary.optimized_count,
                        summary.total_domains,
                        summary.elapsed_ms
                    );
                } else {
                    println!(
                        "[FigCN] 测速完成：优选 {}/{} 个域名（耗时 {}ms）",
                        summary.optimized_count, summary.total_domains, summary.elapsed_ms
                    );
                }
                for (domain, entry) in &summary.domains {
                    let route_str = match entry.route {
                        netopt::RouteChoice::Direct => "直连",
                        netopt::RouteChoice::Upstream => "代理",
                    };
                    if let Some(up_ms) = entry.upstream_latency_ms {
                        let d_str = entry
                            .direct_latency_ms
                            .map(|m| format!("{m}ms"))
                            .unwrap_or_else(|| "不可达".to_string());
                        println!(
                            "  - {:<24} -> [{}] 直连 {} vs 代理 {}ms ({})",
                            domain,
                            route_str,
                            d_str,
                            up_ms,
                            if entry.best_ip.is_empty() { "-" } else { &entry.best_ip }
                        );
                    } else {
                        println!(
                            "  - {:<24} -> {:<15} ({}ms, 候选 {} 个)",
                            domain, entry.best_ip, entry.latency_ms, entry.tested_count
                        );
                    }
                }
                println!("[FigCN] 已写入缓存: {}", summary.cache_path);
            }
        }
    }

    Ok(())
}
