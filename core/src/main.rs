mod ca;
mod lang;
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
    /// 启动本地代理服务
    Serve {
        #[arg(long, default_value = "127.0.0.1")]
        host: String,
        #[arg(long, default_value_t = 8080)]
        port: u16,
        #[arg(long)]
        upstream: Option<String>,
        #[arg(long)]
        ca_dir: Option<PathBuf>,
        #[arg(long)]
        cache_dir: Option<PathBuf>,
    },
    /// 初始化并输出本地根证书路径
    InitCa {
        #[arg(long)]
        ca_dir: Option<PathBuf>,
    },
    /// 自动探测可用上游代理（自动过滤自身监听端口）
    DetectUpstream {
        #[arg(long, default_value = "127.0.0.1")]
        self_host: String,
        #[arg(long, default_value_t = 8080)]
        self_port: u16,
    },
    /// 更新本地汉化语言包缓存
    UpdateCache {
        #[arg(long)]
        upstream: Option<String>,
        #[arg(long)]
        cache_dir: Option<PathBuf>,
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
        Commands::Serve {
            host,
            port,
            upstream,
            ca_dir,
            cache_dir,
        } => {
            let ca_path = ca_dir.unwrap_or_else(|| base.join("ca"));
            let cache_path = cache_dir.unwrap_or_else(|| base.join("cache"));

            let upstream_mode = Arc::new(upstream::UpstreamMode::parse(
                upstream.as_deref(),
                &host,
                port,
            )?);
            let tls_connector = proxy::build_tls_connector();
            let ca = Arc::new(ca::CaAuthority::load_or_create(&ca_path)?);
            let rules = Arc::new(lang::RuleEngine::new(
                cache_path,
                Arc::clone(&upstream_mode),
                tls_connector.clone(),
            )?);

            let state = Arc::new(proxy::ProxyState {
                ca,
                rules,
                upstream: upstream_mode,
                tls_connector,
            });

            println!(
                "[FigCN] CA 就绪: {}",
                state.ca.cert_path.display()
            );
            println!(
                "[FigCN] 缓存目录: {}",
                state.rules.cache_dir().display()
            );
            state.rules.spawn_startup_preload();
            proxy::run_server(&host, port, state).await?;
        }
        Commands::InitCa { ca_dir } => {
            let ca_path = ca_dir.unwrap_or_else(|| base.join("ca"));
            let ca = ca::CaAuthority::load_or_create(&ca_path)?;
            println!("{}", ca.cert_path.display());
        }
        Commands::DetectUpstream {
            self_host,
            self_port,
        } => {
            let res = upstream::detect_upstream(&self_host, self_port).await;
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
            let engine = lang::RuleEngine::new(
                cache_path,
                upstream_mode,
                proxy::build_tls_connector(),
            )?;
            engine.update_all().await?;
        }
    }

    Ok(())
}
