use crate::upstream::UpstreamMode;
use anyhow::{bail, Context, Result};
use bytes::Bytes;
use http_body_util::{BodyExt, Empty};
use hyper::client::conn::http1;
use hyper::Request;
use hyper_util::rt::TokioIo;
use regex::Regex;
use rustls::pki_types::ServerName;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::RwLock;
use tokio_rustls::TlsConnector;

#[derive(Clone)]
pub struct LangRule {
    pub name: &'static str,
    pub pattern: Regex,
    pub remote_file: &'static str,
    pub cache_file: &'static str,
}

const LANG_HOST: &str = "kailous.github.io";
const LANG_BASE_PATH: &str = "/figma-zh-CN-localized/lang";

pub struct RuleEngine {
    rules: Vec<LangRule>,
    cache_dir: PathBuf,
    upstream: Arc<UpstreamMode>,
    tls_connector: TlsConnector,
    refreshing: tokio::sync::Mutex<()>,
    mem_cache: RwLock<std::collections::HashMap<String, Bytes>>,
}

impl RuleEngine {
    pub fn new(
        cache_dir: PathBuf,
        upstream: Arc<UpstreamMode>,
        tls_connector: TlsConnector,
    ) -> Result<Self> {
        fs::create_dir_all(&cache_dir).context("创建语言包缓存目录失败")?;
        let rules = vec![LangRule {
            name: "figma_app",
            pattern: Regex::new(
                r"^/webpack-artifacts/assets/(?:figma_app|prototype_app|community|auth)(?:_beta|__react_profile)?(?:__rspack)?-[a-f0-9]+\.min\.en\.json(?:\.br)?$",
            )?,
            remote_file: "zh.json",
            cache_file: "zh.json",
        }];

        Ok(Self {
            rules,
            cache_dir,
            upstream,
            tls_connector,
            refreshing: tokio::sync::Mutex::new(()),
            mem_cache: RwLock::new(std::collections::HashMap::new()),
        })
    }

    pub fn remote_url(&self, rule: &LangRule) -> String {
        format!("https://{}{}/{}", LANG_HOST, LANG_BASE_PATH, rule.remote_file)
    }

    pub fn match_path(&self, path: &str) -> Option<&LangRule> {
        let clean_path = path.split('?').next().unwrap_or(path);
        if !clean_path.starts_with("/webpack-artifacts/assets/") {
            return None;
        }
        self.rules.iter().find(|r| r.pattern.is_match(clean_path))
    }

    /// 启动时后台异步预下载/预更新语言包，不阻塞代理端口监听
    pub fn spawn_startup_preload(self: &Arc<Self>) {
        let engine = Arc::clone(self);
        tokio::spawn(async move {
            for rule in &engine.rules {
                let local_path = engine.cache_dir.join(rule.cache_file);
                let disk_bytes = fs::read(&local_path).ok().filter(|d| Self::is_valid_json(d));
                let has_valid_cache = disk_bytes.is_some();
                if let Some(d) = disk_bytes {
                    println!("[FigCN] CHECK ready");
                    engine
                        .mem_cache
                        .write()
                        .await
                        .insert(rule.cache_file.to_string(), Bytes::from(d));
                }

                match engine.fetch_valid_json(rule.remote_file).await {
                    Ok(bytes) => {
                        engine
                            .mem_cache
                            .write()
                            .await
                            .insert(rule.cache_file.to_string(), bytes.clone());
                        println!("[FigCN] CHECK ready");
                        if Self::store_language(&local_path, &bytes).is_ok() {
                            if has_valid_cache {
                                println!(
                                    "[FigCN] 后台已更新语言包: {} ({} KB)",
                                    rule.name,
                                    bytes.len() / 1024
                                );
                            } else {
                                println!(
                                    "[FigCN] 预下载语言包完成: {} ({} KB)",
                                    rule.name,
                                    bytes.len() / 1024
                                );
                            }
                        }
                    }
                    Err(e) => {
                        if has_valid_cache {
                            println!("[FigCN] 后台检查语言包更新跳过({e})，继续使用本地缓存");
                        } else {
                            println!("[FigCN] CHECK unavailable");
                            eprintln!("[FigCN] 预下载语言包失败({e})，命中时将回退在线/307");
                        }
                    }
                }
            }
        });
    }

    pub async fn get_localized_json(self: &Arc<Self>, rule: &LangRule) -> Result<(Bytes, &'static str)> {
        if let Some(cached) = self.mem_cache.read().await.get(rule.cache_file).cloned() {
            let engine = Arc::clone(self);
            let rule_clone = rule.clone();
            tokio::spawn(async move {
                let _ = engine.refresh_rule(&rule_clone).await;
            });
            return Ok((cached, "cache"));
        }

        let local_path = self.cache_dir.join(rule.cache_file);
        if let Ok(data) = fs::read(&local_path) {
            if Self::is_valid_json(&data) {
                let bytes = Bytes::from(data);
                self.mem_cache
                    .write()
                    .await
                    .insert(rule.cache_file.to_string(), bytes.clone());
                let engine = Arc::clone(self);
                let rule_clone = rule.clone();
                tokio::spawn(async move {
                    let _ = engine.refresh_rule(&rule_clone).await;
                });
                return Ok((bytes, "cache"));
            }
        }

        let bytes = self.fetch_valid_json(rule.remote_file).await?;
        self.mem_cache
            .write()
            .await
            .insert(rule.cache_file.to_string(), bytes.clone());
        let _ = Self::store_language(&local_path, &bytes);
        Ok((bytes, "remote"))
    }

    pub async fn invalidate_cache(&self) {
        self.mem_cache.write().await.clear();
    }

    fn store_language(path: &Path, bytes: &[u8]) -> Result<()> {
        static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
        let old = fs::read(path).ok();
        if old.as_deref() == Some(bytes) {
            return Ok(());
        }
        let changed = old.as_deref().is_some_and(|data| {
            serde_json::from_slice::<serde_json::Value>(data).is_ok_and(|previous| {
                serde_json::from_slice::<serde_json::Value>(bytes).is_ok_and(|next| previous != next)
            })
        });
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&tmp, bytes)?;
        fs::rename(tmp, path)?;
        if changed {
            println!("[FigCN] UPDATED 语言包");
        }
        Ok(())
    }

    pub async fn update_all(&self) -> Result<()> {
        for rule in &self.rules {
            let bytes = self.fetch_valid_json(rule.remote_file).await?;
            let local_path = self.cache_dir.join(rule.cache_file);
            Self::store_language(&local_path, &bytes)
                .with_context(|| format!("写入缓存失败: {}", local_path.display()))?;
            println!(
                "[FigCN] 已更新语言包: {} ({} KB) -> {}",
                rule.name,
                bytes.len() / 1024,
                local_path.display()
            );
        }
        Ok(())
    }

    async fn refresh_rule(&self, rule: &LangRule) -> Result<()> {
        // Dropping the task (including cancellation) also releases the refresh slot.
        let Ok(_refresh) = self.refreshing.try_lock() else {
            return Ok(());
        };

        if let Ok(bytes) = self.fetch_valid_json(rule.remote_file).await {
            self.mem_cache
                .write()
                .await
                .insert(rule.cache_file.to_string(), bytes.clone());
            let local_path = self.cache_dir.join(rule.cache_file);
            let _ = Self::store_language(&local_path, &bytes);
        }

        Ok(())
    }

    fn is_valid_json(data: &[u8]) -> bool {
        // Reject empty dictionaries and JSON error responses before replacing a good cache.
        serde_json::from_slice::<serde_json::Value>(data).is_ok_and(|json| {
            json.as_object().is_some_and(|entries| entries.values().any(|entry| {
                entry.get("string").and_then(|value| value.as_str())
                    .is_some_and(|text| text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)))
            }))
        })
    }

    async fn fetch_valid_json(&self, remote_file: &str) -> Result<Bytes> {
        let bytes = tokio::time::timeout(std::time::Duration::from_secs(15), self.fetch_remote(remote_file))
            .await.context("语言包下载超时")??;
        if !Self::is_valid_json(&bytes) {
            bail!("远程返回的语言包不是合法 JSON（已跳过写入缓存）");
        }
        Ok(bytes)
    }

    async fn fetch_remote(&self, remote_file: &str) -> Result<Bytes> {
        let mut host = LANG_HOST.to_string();
        let mut path = format!("{}/{}", LANG_BASE_PATH, remote_file);

        for _ in 0..3 {
            let tcp = self.upstream.connect(&host, 443).await?;
            let server_name = ServerName::try_from(host.clone())?;
            let tls = self.tls_connector.connect(server_name, tcp).await?;

            let (mut sender, conn) = http1::Builder::new().handshake(TokioIo::new(tls)).await?;
            tokio::spawn(async move {
                let _ = conn.await;
            });

            let req = Request::builder()
                .method("GET")
                .uri(&path)
                .header("Host", &host)
                .header("User-Agent", "FigCN-Core/0.1")
                .header("Accept", "application/json")
                .header("Connection", "close")
                .body(Empty::<Bytes>::new())?;

            let resp = sender.send_request(req).await?;
            let status = resp.status();

            if status.is_redirection() {
                if let Some(loc) = resp.headers().get("location").and_then(|v| v.to_str().ok()) {
                    if let Ok(parsed) = url::Url::parse(loc) {
                        if let Some(h) = parsed.host_str() {
                            host = h.to_string();
                        }
                        path = if let Some(q) = parsed.query() {
                            format!("{}?{}", parsed.path(), q)
                        } else {
                            parsed.path().to_string()
                        };
                        continue;
                    } else if loc.starts_with('/') {
                        path = loc.to_string();
                        continue;
                    }
                }
            }

            if !status.is_success() {
                bail!("https://{host}{path} 返回 {status}");
            }
            let collected = resp.into_body().collect().await?;
            return Ok(collected.to_bytes());
        }

        bail!("https://{host}{path} 重定向次数过多");
    }

    pub fn cache_dir(&self) -> &Path {
        &self.cache_dir
    }
}

#[test]
fn rejects_empty_and_error_payloads() {
    for input in ["{}", "[]", "null", r#"{"error":"网络错误"}"#, r#"{"a":{"string":"Share"}}"#] {
        assert!(!RuleEngine::is_valid_json(input.as_bytes()));
    }
    assert!(RuleEngine::is_valid_json(r#"{"a":{"string":"分享"}}"#.as_bytes()));
}

#[tokio::test]
async fn stalled_language_fetch_releases_refresh_slot() {
    use tokio::{io::AsyncWriteExt, net::TcpListener, time::{timeout, Duration}};
    let _ = rustls::crypto::ring::default_provider().install_default();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream = Arc::new(UpstreamMode::Http {
        host: "127.0.0.1".into(),
        port: listener.local_addr().unwrap().port(),
        auth_header: None,
    });
    let cache = std::env::temp_dir().join(format!("figcn-stall-{}", std::process::id()));
    let engine = Arc::new(RuleEngine::new(
        cache.clone(), upstream, crate::proxy::build_tls_connector(),
    ).unwrap());
    let run = || {
        let e = engine.clone();
        tokio::spawn(async move { e.refresh_rule(&e.rules[0]).await })
    };
    let task = run();
    let (_first, _) = timeout(Duration::from_secs(3), listener.accept()).await.unwrap().unwrap();
    task.abort();
    let _ = task.await;
    assert!(engine.refreshing.try_lock().is_ok());
    let task = run();
    let (mut second, _) = timeout(Duration::from_secs(3), listener.accept()).await.unwrap().unwrap();
    // CONNECT succeeds, then the server never completes TLS.
    second.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
    timeout(Duration::from_secs(18), task).await.unwrap().unwrap().unwrap();
    assert!(engine.refreshing.try_lock().is_ok());
    assert!(engine.mem_cache.read().await.is_empty());
    fs::remove_dir_all(cache).unwrap();
}
