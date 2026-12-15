use crate::upstream::UpstreamMode;
use anyhow::{Context, Result};
use bytes::Bytes;
use http_body_util::{BodyExt, Empty};
use hyper::client::conn::http1;
use hyper::Request;
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::net::TcpStream;
use tokio::sync::{RwLock, Semaphore};
use tokio_rustls::TlsConnector;

pub const CACHE_FILE_NAME: &str = "fast-ips.json";
const CACHE_TTL_SECS: u64 = 24 * 3600;
const PROBE_TIMEOUT_MS: u64 = 2500;
const UPSTREAM_PROBE_TIMEOUT_MS: u64 = 4000;
const DOH_TIMEOUT_MS: u64 = 2500;
const MAX_PROBE_CONCURRENCY: usize = 16;
const MAX_CANDIDATES_PER_DOMAIN: usize = 3;

/// Figma 核心加速域名列表（参考 Figma-Net-OK 及 Figma 实际资源域名）
pub const TARGET_DOMAINS: &[&str] = &[
    "www.figma.com",
    "static.figma.com",
    "cdn.figma.com",
    "s3-alpha-sig.figma.com",
    "s3-alpha.figma.com",
    "figma.com",
];

/// 用于 EDNS Client Subnet (ECS) 探测的亚太/国内代表性网段，
/// 以便从 CloudFront / AWS / Cloudflare 发现更多低延迟边缘节点 IP
const ECS_SUBNETS: &[&str] = &[
    "202.96.128.0/24",  // 广东电信
    "210.22.70.0/24",   // 上海联通
    "221.130.33.0/24",  // 江苏移动
    "203.80.96.0/24",   // 香港
    "168.95.1.0/24",    // 台湾
    "210.130.1.0/24",   // 日本
    "168.126.63.0/24",  // 韩国
    "118.200.0.0/24",   // 新加坡
    "1.1.1.0/24",       // Cloudflare Anycast
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RouteChoice {
    Direct,
    Upstream,
}

fn default_route_choice() -> RouteChoice {
    RouteChoice::Direct
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DomainSpeedEntry {
    /// 最优直连 IP（若直连全部不可达则为空字符串）
    pub best_ip: String,
    /// 最优直连延迟 ms（若直连全部不可达则为 None）
    #[serde(default)]
    pub direct_latency_ms: Option<u64>,
    /// 经过上游代理的延迟 ms（仅在配置了上游代理时测得）
    #[serde(default)]
    pub upstream_latency_ms: Option<u64>,
    /// 最终胜出路径的延迟 ms（兼容旧字段）
    pub latency_ms: u64,
    /// 择优决策：direct（优选 IP 直连）或 upstream（走上游代理）
    #[serde(default = "default_route_choice")]
    pub route: RouteChoice,
    /// 备用直连 IP 列表（按延迟升序）
    pub candidates: Vec<String>,
    pub tested_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FastIpCache {
    pub updated_at: u64,
    /// 测速时使用的上游代理标识（直连模式为 None）
    #[serde(default)]
    pub upstream: Option<String>,
    pub domains: BTreeMap<String, DomainSpeedEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SpeedtestSummary {
    pub ok: bool,
    pub cache_path: String,
    pub updated_at: u64,
    pub upstream: Option<String>,
    pub domains: BTreeMap<String, DomainSpeedEntry>,
    pub optimized_count: usize,
    pub direct_count: usize,
    pub upstream_count: usize,
    pub total_domains: usize,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone)]
pub enum RouteDecision {
    /// 优先尝试直连这些优选 IP，全部失败时由调用方回退到默认路径（系统 DNS 或上游代理）
    PreferDirect(Vec<IpAddr>),
    /// 走默认路径（直连模式走系统 DNS；上游模式走上游代理）
    Default,
}

#[derive(Debug, Clone)]
struct CachedDomainRoute {
    route: RouteChoice,
    ips: Vec<IpAddr>,
}

/// 代理内核内部使用的智能择优路由表（支持热加载、双路对比与自动降级）
pub struct FastDnsMap {
    cache_path: PathBuf,
    enabled: bool,
    upstream_key: Option<String>,
    upstream_mode: Arc<UpstreamMode>,
    cache_upstream_matches: RwLock<bool>,
    entries: RwLock<HashMap<String, CachedDomainRoute>>,
    last_mtime: RwLock<Option<SystemTime>>,
    tls_connector: TlsConnector,
}

impl FastDnsMap {
    pub fn disabled(
        cache_dir: &Path,
        upstream_mode: Arc<UpstreamMode>,
        tls_connector: TlsConnector,
    ) -> Self {
        Self {
            cache_path: cache_dir.join(CACHE_FILE_NAME),
            enabled: false,
            upstream_key: None,
            upstream_mode,
            cache_upstream_matches: RwLock::new(false),
            entries: RwLock::new(HashMap::new()),
            last_mtime: RwLock::new(None),
            tls_connector,
        }
    }

    pub fn new(
        cache_dir: &Path,
        enabled: bool,
        upstream_key: Option<String>,
        upstream_mode: Arc<UpstreamMode>,
        tls_connector: TlsConnector,
    ) -> Result<Self> {
        fs::create_dir_all(cache_dir).context("创建优选 IP 缓存目录失败")?;
        let cache_path = cache_dir.join(CACHE_FILE_NAME);
        let map = Self {
            cache_path,
            enabled,
            upstream_key: normalize_upstream_key(upstream_key),
            upstream_mode,
            cache_upstream_matches: RwLock::new(false),
            entries: RwLock::new(HashMap::new()),
            last_mtime: RwLock::new(None),
            tls_connector,
        };
        if enabled {
            let _ = map.load_from_disk_sync();
        }
        Ok(map)
    }

    /// 根据当前模式和测速缓存决定目标域名的连接策略
    pub async fn decide(&self, host: &str) -> RouteDecision {
        if !self.enabled {
            return RouteDecision::Default;
        }
        let key = host.trim().to_ascii_lowercase();
        let guard = self.entries.read().await;
        let Some(item) = guard.get(&key) else {
            return RouteDecision::Default;
        };

        if self.upstream_mode.is_direct() {
            // 纯直连模式：只要有可用直连优选 IP 就直接用
            if !item.ips.is_empty() {
                RouteDecision::PreferDirect(item.ips.clone())
            } else {
                RouteDecision::Default
            }
        } else {
            // 上游代理模式：仅当缓存与当前上游匹配且直连测速胜出时才直连绕过上游，否则走上游代理
            let matches = *self.cache_upstream_matches.read().await;
            if matches && item.route == RouteChoice::Direct && !item.ips.is_empty() {
                RouteDecision::PreferDirect(item.ips.clone())
            } else {
                RouteDecision::Default
            }
        }
    }

    fn parse_cache_map(parsed: &FastIpCache) -> HashMap<String, CachedDomainRoute> {
        let mut map = HashMap::new();
        for (domain, entry) in &parsed.domains {
            let mut ips = Vec::new();
            for s in &entry.candidates {
                if let Ok(ip) = s.parse::<IpAddr>() {
                    if !ips.contains(&ip) {
                        ips.push(ip);
                    }
                }
            }
            if ips.is_empty() && !entry.best_ip.is_empty() {
                if let Ok(ip) = entry.best_ip.parse::<IpAddr>() {
                    ips.push(ip);
                }
            }
            map.insert(
                domain.to_ascii_lowercase(),
                CachedDomainRoute {
                    route: entry.route,
                    ips,
                },
            );
        }
        map
    }

    fn load_from_disk_sync(&self) -> Option<FastIpCache> {
        let meta = fs::metadata(&self.cache_path).ok()?;
        let mtime = meta.modified().ok();
        let data = fs::read(&self.cache_path).ok()?;
        let parsed: FastIpCache = serde_json::from_slice(&data).ok()?;

        let map = Self::parse_cache_map(&parsed);
        let upstream_matches = normalize_upstream_key(parsed.upstream.clone()) == self.upstream_key;

        if let Ok(mut guard) = self.entries.try_write() {
            *guard = map;
        }
        if let Ok(mut m) = self.cache_upstream_matches.try_write() {
            *m = upstream_matches;
        }
        if let Ok(mut mt) = self.last_mtime.try_write() {
            *mt = mtime;
        }
        Some(parsed)
    }

    async fn reload_if_changed(&self) -> bool {
        let Ok(meta) = fs::metadata(&self.cache_path) else {
            return false;
        };
        let Ok(mtime) = meta.modified() else {
            return false;
        };
        {
            let last = self.last_mtime.read().await;
            if *last == Some(mtime) {
                return false;
            }
        }
        let Ok(data) = fs::read(&self.cache_path) else {
            return false;
        };
        let Ok(parsed) = serde_json::from_slice::<FastIpCache>(&data) else {
            return false;
        };

        let map = Self::parse_cache_map(&parsed);
        let upstream_matches = normalize_upstream_key(parsed.upstream.clone()) == self.upstream_key;
        let direct_n = map
            .values()
            .filter(|v| v.route == RouteChoice::Direct && !v.ips.is_empty())
            .count();
        let upstream_n = map
            .values()
            .filter(|v| v.route == RouteChoice::Upstream)
            .count();

        *self.entries.write().await = map;
        *self.cache_upstream_matches.write().await = upstream_matches;
        *self.last_mtime.write().await = Some(mtime);

        if self.upstream_mode.is_direct() {
            println!("[FigCN] 已热加载智能加速缓存（{direct_n} 个域名优选直连）");
        } else if upstream_matches {
            println!(
                "[FigCN] 已热加载双路择优缓存（{direct_n} 个域名直连更优，{upstream_n} 个域名代理更优）"
            );
        } else {
            println!("[FigCN] 检测到缓存上游配置不一致，暂沿用上游代理");
        }
        true
    }

    /// 启动后台任务：
    /// 1) 若无缓存、缓存已过期（>24h）或上游配置发生变化，自动触发一次后台测速对比；
    /// 2) 定期检测 fast-ips.json 变更，实现用户手动测速后免重启热生效。
    pub fn spawn_background_tasks(self: &Arc<Self>) {
        if !self.enabled {
            return;
        }

        let this = Arc::clone(self);
        tokio::spawn(async move {
            let needs_initial = match fs::read(&this.cache_path)
                .ok()
                .and_then(|d| serde_json::from_slice::<FastIpCache>(&d).ok())
            {
                Some(cache) => {
                    let age = now_unix_secs().saturating_sub(cache.updated_at);
                    let empty = cache.domains.is_empty();
                    let cache_up = normalize_upstream_key(cache.upstream.clone());
                    let upstream_changed =
                        !this.upstream_mode.is_direct() && cache_up != this.upstream_key;

                    if !empty && age < CACHE_TTL_SECS && !upstream_changed {
                        if this.upstream_mode.is_direct() {
                            println!(
                                "[FigCN] 智能加速已启用：已加载 {} 个域名优选直连缓存",
                                cache.domains.len()
                            );
                        } else {
                            let d_cnt = cache
                                .domains
                                .values()
                                .filter(|e| e.route == RouteChoice::Direct)
                                .count();
                            let u_cnt = cache
                                .domains
                                .values()
                                .filter(|e| e.route == RouteChoice::Upstream)
                                .count();
                            println!(
                                "[FigCN] 智能加速已启用（双路择优）：{} 域名直连更优，{} 域名代理更优",
                                d_cnt, u_cnt
                            );
                        }
                        false
                    } else {
                        true
                    }
                }
                None => true,
            };

            if needs_initial {
                if this.upstream_mode.is_direct() {
                    println!("[FigCN] 智能加速：正在后台测速优选 Figma 直连节点…");
                } else {
                    println!("[FigCN] 智能加速：正在后台对比直连与上游代理速度…");
                }
                let cache_dir = this
                    .cache_path
                    .parent()
                    .unwrap_or_else(|| Path::new("."))
                    .to_path_buf();
                match run_speedtest(
                    &cache_dir,
                    this.upstream_key.clone(),
                    Arc::clone(&this.upstream_mode),
                    this.tls_connector.clone(),
                    false,
                )
                .await
                {
                    Ok(summary) => {
                        let _ = this.reload_if_changed().await;
                        if this.upstream_mode.is_direct() {
                            println!(
                                "[FigCN] 智能加速就绪：已优选 {}/{} 个域名（耗时 {}ms）",
                                summary.optimized_count, summary.total_domains, summary.elapsed_ms
                            );
                        } else {
                            println!(
                                "[FigCN] 双路择优就绪：{} 域名直连更优 · {} 域名代理更优（耗时 {}ms）",
                                summary.direct_count, summary.upstream_count, summary.elapsed_ms
                            );
                        }
                    }
                    Err(e) => {
                        eprintln!("[FigCN] 后台智能测速失败({e:#})，将沿用默认连接路径");
                    }
                }
            }

            // 监听外部 `figcn-core speedtest` 写入后的文件变更，免重启热加载
            let mut interval = tokio::time::interval(Duration::from_secs(3));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                let _ = this.reload_if_changed().await;
            }
        });
    }
}

/// 执行完整的 Figma 域名候选 IP 发现 + 并发 TLS/HTTPS 测速；
/// 若配置了上游代理，同步测速上游代理并按域名自动选择更快的一侧。
pub async fn run_speedtest(
    cache_dir: &Path,
    upstream_key: Option<String>,
    upstream_mode: Arc<UpstreamMode>,
    tls_connector: TlsConnector,
    verbose: bool,
) -> Result<SpeedtestSummary> {
    fs::create_dir_all(cache_dir).context("创建优选 IP 缓存目录失败")?;
    let started = Instant::now();
    let sem = Arc::new(Semaphore::new(MAX_PROBE_CONCURRENCY));
    let normalized_upstream = if upstream_mode.is_direct() {
        None
    } else {
        normalize_upstream_key(upstream_key)
    };

    let mut domain_tasks = Vec::with_capacity(TARGET_DOMAINS.len());
    for &domain in TARGET_DOMAINS {
        let tls = tls_connector.clone();
        let sem = Arc::clone(&sem);
        let up = Arc::clone(&upstream_mode);
        domain_tasks.push(tokio::spawn(async move {
            let entry = optimize_single_domain(domain, up, tls, sem, verbose).await;
            (domain.to_string(), entry)
        }));
    }

    let mut domains = BTreeMap::new();
    let mut direct_count = 0usize;
    let mut upstream_count = 0usize;
    for handle in domain_tasks {
        if let Ok((domain, Some(entry))) = handle.await {
            match entry.route {
                RouteChoice::Direct => direct_count += 1,
                RouteChoice::Upstream => upstream_count += 1,
            }
            domains.insert(domain, entry);
        }
    }

    let updated_at = now_unix_secs();
    let cache = FastIpCache {
        updated_at,
        upstream: normalized_upstream.clone(),
        domains: domains.clone(),
    };

    let cache_path = cache_dir.join(CACHE_FILE_NAME);
    let json = serde_json::to_vec_pretty(&cache)?;
    let tmp_path = cache_dir.join(format!("{CACHE_FILE_NAME}.tmp"));
    fs::write(&tmp_path, &json)
        .with_context(|| format!("写入临时缓存失败: {}", tmp_path.display()))?;
    fs::rename(&tmp_path, &cache_path)
        .with_context(|| format!("更新优选 IP 缓存失败: {}", cache_path.display()))?;

    let optimized_count = domains.len();
    Ok(SpeedtestSummary {
        ok: optimized_count > 0,
        cache_path: cache_path.display().to_string(),
        updated_at,
        upstream: normalized_upstream,
        domains,
        optimized_count,
        direct_count,
        upstream_count,
        total_domains: TARGET_DOMAINS.len(),
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

async fn optimize_single_domain(
    domain: &str,
    upstream_mode: Arc<UpstreamMode>,
    tls_connector: TlsConnector,
    sem: Arc<Semaphore>,
    verbose: bool,
) -> Option<DomainSpeedEntry> {
    let has_upstream = !upstream_mode.is_direct();

    // 并发执行：1) 发现并测速直连候选 IP；2) 如配置了上游代理，同时测速上游代理路径
    let upstream_probe_task = if has_upstream {
        let host = domain.to_string();
        let up = Arc::clone(&upstream_mode);
        let tls = tls_connector.clone();
        Some(tokio::spawn(async move {
            probe_via_upstream(&host, &up, &tls).await
        }))
    } else {
        None
    };

    let candidates = discover_candidate_ips(domain, &tls_connector).await;
    let tested_count = candidates.len();

    let mut handles = Vec::with_capacity(candidates.len());
    for ip in candidates {
        let sem = Arc::clone(&sem);
        let tls = tls_connector.clone();
        let host = domain.to_string();
        handles.push(tokio::spawn(async move {
            let Ok(_permit) = sem.acquire_owned().await else {
                return None;
            };
            let latency = probe_ip_https(&host, ip, &tls).await?;
            Some((ip, latency))
        }));
    }

    let mut direct_results: Vec<(Ipv4Addr, u64)> = Vec::new();
    for h in handles {
        if let Ok(Some(item)) = h.await {
            direct_results.push(item);
        }
    }
    direct_results.sort_by_key(|(_, ms)| *ms);

    let upstream_ms = match upstream_probe_task {
        Some(h) => h.await.ok().flatten(),
        None => None,
    };

    let best_direct = direct_results.first().copied();
    let top_candidates: Vec<String> = direct_results
        .iter()
        .take(MAX_CANDIDATES_PER_DOMAIN)
        .map(|(ip, _)| ip.to_string())
        .collect();

    match (best_direct, upstream_ms) {
        (Some((best_ip, direct_ms)), Some(up_ms)) => {
            let (route, winner_ms) = if direct_ms <= up_ms {
                (RouteChoice::Direct, direct_ms)
            } else {
                (RouteChoice::Upstream, up_ms)
            };
            if verbose {
                let tag = if route == RouteChoice::Direct {
                    "选直连"
                } else {
                    "选代理"
                };
                eprintln!(
                    "[Speedtest] {domain} -> {tag} (直连 {direct_ms}ms [{best_ip}] vs 代理 {up_ms}ms)"
                );
            }
            Some(DomainSpeedEntry {
                best_ip: best_ip.to_string(),
                direct_latency_ms: Some(direct_ms),
                upstream_latency_ms: Some(up_ms),
                latency_ms: winner_ms,
                route,
                candidates: top_candidates,
                tested_count,
            })
        }
        (Some((best_ip, direct_ms)), None) => {
            if verbose {
                if has_upstream {
                    eprintln!(
                        "[Speedtest] {domain} -> 选直连 (直连 {direct_ms}ms [{best_ip}]，代理不可达)"
                    );
                } else {
                    eprintln!(
                        "[Speedtest] {domain} -> {best_ip} ({direct_ms}ms, 可用 {}/{})",
                        direct_results.len(),
                        tested_count
                    );
                }
            }
            Some(DomainSpeedEntry {
                best_ip: best_ip.to_string(),
                direct_latency_ms: Some(direct_ms),
                upstream_latency_ms: None,
                latency_ms: direct_ms,
                route: RouteChoice::Direct,
                candidates: top_candidates,
                tested_count,
            })
        }
        (None, Some(up_ms)) => {
            if verbose {
                eprintln!("[Speedtest] {domain} -> 选代理 (代理 {up_ms}ms，直连不可达)");
            }
            Some(DomainSpeedEntry {
                best_ip: String::new(),
                direct_latency_ms: None,
                upstream_latency_ms: Some(up_ms),
                latency_ms: up_ms,
                route: RouteChoice::Upstream,
                candidates: Vec::new(),
                tested_count,
            })
        }
        (None, None) => {
            if verbose {
                eprintln!("[Speedtest] {domain}: 直连与代理均不可达");
            }
            None
        }
    }
}

/// 并发聚合系统 DNS + 多源 DoH（含亚太 ECS 网段）发现候选 IPv4
async fn discover_candidate_ips(domain: &str, tls_connector: &TlsConnector) -> Vec<Ipv4Addr> {
    let mut tasks = Vec::new();

    // 1. 系统默认 DNS 作为保底基线
    let d_sys = domain.to_string();
    tasks.push(tokio::spawn(async move {
        let mut out = Vec::new();
        if let Ok(Ok(addrs)) = tokio::time::timeout(
            Duration::from_millis(DOH_TIMEOUT_MS),
            tokio::net::lookup_host((d_sys.as_str(), 443)),
        )
        .await
        {
            for addr in addrs {
                if let IpAddr::V4(v4) = addr.ip() {
                    if is_routable_public_v4(v4) {
                        out.push(v4);
                    }
                }
            }
        }
        out
    }));

    // 2. 国内高速 DoH（阿里 DNS + 腾讯 DNSPod，无 ECS）
    for &(doh_host, doh_path_prefix) in &[
        ("dns.alidns.com", "/resolve"),
        ("doh.pub", "/resolve"),
    ] {
        let d = domain.to_string();
        let tls = tls_connector.clone();
        tasks.push(tokio::spawn(async move {
            let path = format!("{doh_path_prefix}?name={d}&type=A");
            query_doh_json(doh_host, &path, &tls).await.unwrap_or_default()
        }));
    }

    // 3. 阿里 DoH + 亚太/国内多地区 ECS 探测，发掘更多低延迟边缘节点
    for &ecs in ECS_SUBNETS {
        let d = domain.to_string();
        let tls = tls_connector.clone();
        tasks.push(tokio::spawn(async move {
            let path = format!("/resolve?name={d}&type=A&edns_client_subnet={ecs}");
            query_doh_json("dns.alidns.com", &path, &tls)
                .await
                .unwrap_or_default()
        }));
    }

    // 4. 国际 DoH 补充（若当前网络可达）
    for &(doh_host, path_tmpl) in &[
        ("cloudflare-dns.com", "/dns-query?name="),
        ("dns.google", "/resolve?name="),
    ] {
        let d = domain.to_string();
        let tls = tls_connector.clone();
        tasks.push(tokio::spawn(async move {
            let path = format!("{path_tmpl}{d}&type=A");
            query_doh_json(doh_host, &path, &tls).await.unwrap_or_default()
        }));
    }

    let mut unique = HashSet::new();
    for t in tasks {
        if let Ok(list) = t.await {
            for ip in list {
                if is_routable_public_v4(ip) {
                    unique.insert(ip);
                }
            }
        }
    }

    let mut out: Vec<Ipv4Addr> = unique.into_iter().collect();
    out.sort();
    out
}

#[derive(Deserialize)]
struct DohResponse {
    #[serde(rename = "Answer")]
    answer: Option<Vec<DohAnswer>>,
}

#[derive(Deserialize)]
struct DohAnswer {
    #[serde(rename = "type")]
    record_type: Option<u16>,
    data: Option<String>,
}

async fn query_doh_json(
    doh_host: &str,
    path: &str,
    tls_connector: &TlsConnector,
) -> Option<Vec<Ipv4Addr>> {
    let fut = async {
        let tcp = TcpStream::connect((doh_host, 443)).await.ok()?;
        let server_name = ServerName::try_from(doh_host.to_string()).ok()?;
        let tls = tls_connector.connect(server_name, tcp).await.ok()?;
        let (mut sender, conn) = http1::Builder::new().handshake(TokioIo::new(tls)).await.ok()?;
        tokio::spawn(async move {
            let _ = conn.await;
        });

        let req = Request::builder()
            .method("GET")
            .uri(path)
            .header("Host", doh_host)
            .header("Accept", "application/dns-json")
            .header("User-Agent", "FigCN-Core/0.1")
            .header("Connection", "close")
            .body(Empty::<Bytes>::new())
            .ok()?;

        let resp = sender.send_request(req).await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let body = resp.into_body().collect().await.ok()?.to_bytes();
        let parsed: DohResponse = serde_json::from_slice(&body).ok()?;
        let mut ips = Vec::new();
        if let Some(answers) = parsed.answer {
            for ans in answers {
                if ans.record_type.unwrap_or(1) == 1 {
                    if let Some(data) = ans.data {
                        if let Ok(ip) = data.trim().parse::<Ipv4Addr>() {
                            ips.push(ip);
                        }
                    }
                }
            }
        }
        Some(ips)
    };

    tokio::time::timeout(Duration::from_millis(DOH_TIMEOUT_MS), fut)
        .await
        .ok()
        .flatten()
}

/// 真实直连测速：TCP 建连 + 带真实 SNI 的 TLS 握手（校验证书）+ 轻量 HEAD 响应
async fn probe_ip_https(
    domain: &str,
    ip: Ipv4Addr,
    tls_connector: &TlsConnector,
) -> Option<u64> {
    let addr = SocketAddr::new(IpAddr::V4(ip), 443);
    let fut = async {
        let start = Instant::now();
        let tcp = TcpStream::connect(addr).await.ok()?;
        let _ = tcp.set_nodelay(true);
        probe_https_over_stream(domain, tcp, tls_connector, start).await
    };

    tokio::time::timeout(Duration::from_millis(PROBE_TIMEOUT_MS), fut)
        .await
        .ok()
        .flatten()
}

/// 上游代理真实测速：经上游代理隧道 + TLS 握手 + 轻量 HEAD 响应（与直连完全同口径）
async fn probe_via_upstream(
    domain: &str,
    upstream_mode: &UpstreamMode,
    tls_connector: &TlsConnector,
) -> Option<u64> {
    let fut = async {
        let start = Instant::now();
        let tcp = upstream_mode.connect(domain, 443).await.ok()?;
        let _ = tcp.set_nodelay(true);
        probe_https_over_stream(domain, tcp, tls_connector, start).await
    };

    tokio::time::timeout(Duration::from_millis(UPSTREAM_PROBE_TIMEOUT_MS), fut)
        .await
        .ok()
        .flatten()
}

async fn probe_https_over_stream(
    domain: &str,
    tcp: TcpStream,
    tls_connector: &TlsConnector,
    start: Instant,
) -> Option<u64> {
    let server_name = ServerName::try_from(domain.to_string()).ok()?;
    let tls = tls_connector.connect(server_name, tcp).await.ok()?;

    let (mut sender, conn) = http1::Builder::new().handshake(TokioIo::new(tls)).await.ok()?;
    tokio::spawn(async move {
        let _ = conn.await;
    });

    let req = Request::builder()
        .method("HEAD")
        .uri("/")
        .header("Host", domain)
        .header("User-Agent", "FigCN-Speedtest/0.1")
        .header("Connection", "close")
        .body(Empty::<Bytes>::new())
        .ok()?;

    let _resp = sender.send_request(req).await.ok()?;
    let elapsed = start.elapsed().as_millis() as u64;
    Some(elapsed.max(1))
}

fn normalize_upstream_key(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
}

fn is_routable_public_v4(ip: Ipv4Addr) -> bool {
    !ip.is_private()
        && !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_broadcast()
        && !ip.is_documentation()
        && !ip.is_unspecified()
        && !ip.is_multicast()
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
