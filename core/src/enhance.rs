mod catalog;
use crate::upstream::UpstreamMode;
use anyhow::{bail, Context, Result};
use bytes::Bytes;
use http_body_util::{BodyExt, Empty};
use hyper::client::conn::http1;
use hyper::Request;
use hyper_util::rt::TokioIo;
use regex::Regex;
use rustls::pki_types::ServerName;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;
use tokio_rustls::TlsConnector;

pub const ENHANCE_RULES_HOST: &str = "figcn.rainforest.org.cn";
pub const ENHANCE_RULES_PATH: &str = "/enhance-rules.json";
const RULES_CACHE_FILE: &str = "enhance-rules.json";
const RULES_LOCAL_OVERRIDE_FILE: &str = "enhance-rules.local.json";
const STATE_FILE: &str = "enhance-state.json";
const DEFAULT_RULES_JSON: &str = include_str!("../../docs/enhance-rules.json");
const ENHANCE_JS: &str = include_str!("enhance.js");

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct EnhanceFlags {
    pub plugin_search: bool,
    pub font_picker: bool,
    pub ui3_toolbar: bool,
    pub plugin_sidebar: bool,
}

impl EnhanceFlags {
    pub fn any_enabled(&self) -> bool {
        self.plugin_search || self.font_picker || self.ui3_toolbar || self.plugin_sidebar
    }

    pub fn needs_html_injection(&self) -> bool {
        self.any_enabled()
    }
}

#[derive(Debug, Clone, Deserialize)]
struct PluginSearchConfig {
    #[serde(default)]
    api_path_patterns: Vec<String>,
    #[serde(default)]
    query_params: Vec<String>,
    #[serde(default)]
    keywords: HashMap<String, String>,
}

struct CompiledSearchRules {
    path_regexes: Vec<Regex>,
    query_params: Vec<String>,
    /// 按中文关键词长度降序排列，保证优先匹配更具体的词组
    keywords_sorted: Vec<(String, String)>,
}

struct LoadedRules {
    raw_value: serde_json::Value,
    search: CompiledSearchRules,
}

pub struct EnhanceEngine {
    flags: EnhanceFlags,
    cache_dir: PathBuf,
    state_path: PathBuf,
    upstream: Arc<UpstreamMode>,
    tls_connector: TlsConnector,
    loaded: RwLock<LoadedRules>,
    catalog: RwLock<catalog::Catalog>,
    updates: tokio::sync::watch::Sender<u64>,
}

impl EnhanceEngine {
    pub fn new(
        flags: EnhanceFlags,
        base_dir: &std::path::Path,
        cache_dir: PathBuf,
        upstream: Arc<UpstreamMode>,
        tls_connector: TlsConnector,
    ) -> Result<Self> {
        fs::create_dir_all(&cache_dir).context("创建增强规则缓存目录失败")?;
        let state_path = base_dir.join(STATE_FILE);

        let initial_raw = Self::load_initial_raw(&cache_dir);
        let loaded = Self::compile_rules(&initial_raw)
            .or_else(|_| Self::compile_rules(DEFAULT_RULES_JSON))?;

        Ok(Self {
            flags,
            updates: tokio::sync::watch::channel(std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos() as u64).0,
            catalog: RwLock::new(catalog::Catalog::load(&cache_dir).unwrap_or_default()),
            cache_dir,
            state_path,
            upstream,
            tls_connector,
            loaded: RwLock::new(loaded),
        })
    }

    pub fn flags(&self) -> EnhanceFlags {
        self.flags
    }

    pub async fn injection_js(&self, session: &str) -> Bytes {
        let guard = self.loaded.read().await;
        let config = &guard.raw_value["injection"];
        let json = if catalog::valid_injection(config) {
            config.to_string()
        } else {
            include_str!("../../data/injection.json").to_owned()
        };
        Bytes::from(format!("{}({json}, \"{session}\");", include_str!("injection.js")))
    }

    pub fn enhance_js_bytes(&self) -> Bytes {
        Bytes::from_static(ENHANCE_JS.as_bytes())
    }

    /// 返回给前端注入脚本的完整 JSON（包含开关状态 + 远程/本地解耦的 DOM 规则与字体词典）
    pub async fn rules_payload_json(&self) -> Bytes {
        let revision = self.updates.borrow().to_string();
        let guard = self.loaded.read().await;
        let payload = serde_json::json!({
            "flags": self.flags,
            "revision": revision,
            "rules": guard.raw_value,
        });
        Bytes::from(serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec()))
    }

    fn signal_update(&self) {
        self.updates.send_modify(|version| *version = version.wrapping_add(1));
    }

    pub async fn wait_for_update(&self, known: &str) -> String {
        let mut rx = self.updates.subscribe();
        let current = *rx.borrow_and_update();
        if known == current.to_string() {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(20), rx.changed()).await;
        }
        let latest = *rx.borrow();
        latest.to_string()
    }

    pub fn read_user_state(&self) -> Bytes {
        if let Ok(data) = fs::read(&self.state_path) {
            if serde_json::from_slice::<serde_json::Value>(&data).is_ok() {
                return Bytes::from(data);
            }
        }
        Bytes::from_static(b"{}")
    }

    // Old editors submit full objects. New editors send changed fields and
    // their last acknowledged values so unrelated edits can be merged.
    pub fn write_user_state(&self, data: &[u8], patch: bool) -> Result<bool> {
        static WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = WRITER.lock().unwrap_or_else(|err| err.into_inner());
        if data.len() > 256 * 1024 {
            bail!("状态数据过大");
        }
        let parsed: serde_json::Value =
            serde_json::from_slice(data).context("状态数据不是合法 JSON")?;
        let mut state: serde_json::Value = match fs::read(&self.state_path) {
            Ok(raw) => serde_json::from_slice(&raw)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::json!({}),
            Err(e) => return Err(e.into()),
        };
        let values = if patch { &parsed["changes"] } else { &parsed };
        let values = values.as_object().context("状态必须为对象")?;
        let current = state.as_object_mut().context("本地状态无效")?;
        for (key, value) in values {
            if patch {
                let expected = parsed["expected"].get(key).context("缺少原始值")?;
                let old = current.get(key).unwrap_or(&serde_json::Value::Null);
                if old != expected && old != value {
                    return Ok(false);
                }
            }
            current.insert(key.clone(), value.clone());
        }
        let pretty = serde_json::to_vec_pretty(&state)?;
        if pretty.len() > 256 * 1024 {
            bail!("状态数据过大");
        }
        if let Some(parent) = self.state_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp = self.state_path.with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&tmp, pretty)?;
        fs::rename(tmp, &self.state_path)?;
        Ok(true)
    }

    /// 代理层纯 HTTP 改写：将 Figma 插件/社区搜索接口中的中文关键词转换为英文关键词（零 JS 注入）
    pub async fn rewrite_plugin_search_uri(&self, path_and_query: &str) -> Option<String> {
        if !self.flags.plugin_search {
            return None;
        }
        let (path, query) = path_and_query.split_once('?')?;
        let guard = self.loaded.read().await;
        let search = &guard.search;

        if !search.path_regexes.iter().any(|re| re.is_match(path)) {
            return None;
        }

        let catalog = self.catalog.read().await;
        let mut changed = false;
        let mut pairs: Vec<(String, String)> = Vec::new();
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            let key = k.into_owned();
            let val = v.into_owned();
            if search.query_params.iter().any(|p| p.eq_ignore_ascii_case(&key))
                && contains_cjk(&val)
            {
                if let Some(translated) = catalog.search(&val, &search.keywords_sorted) {
                    println!("[FigCN] 中文搜插件改写: \"{val}\" -> \"{translated}\"");
                    pairs.push((key, translated));
                    changed = true;
                    continue;
                }
            }
            pairs.push((key, val));
        }

        if !changed {
            return None;
        }

        let mut serializer = url::form_urlencoded::Serializer::new(String::new());
        for (k, v) in pairs {
            serializer.append_pair(&k, &v);
        }
        let new_query = serializer.finish();
        Some(format!("{path}?{new_query}"))
    }

    /// 启动时后台异步拉取远程规则配置（若存在本地 override 文件则优先使用本地配置）
    pub fn spawn_startup_preload(self: &Arc<Self>) {
        let local_override = self.cache_dir.join(RULES_LOCAL_OVERRIDE_FILE);
        if local_override.exists() {
            println!(
                "[FigCN] 增强规则：使用本地覆盖配置 {}",
                local_override.display()
            );
            return;
        }

        let engine = Arc::clone(self);
        tokio::spawn(async move {
            match engine.update_remote_rules().await {
                Ok(kb) => {
                    println!("[FigCN] 后台已更新增强规则配置 ({kb} KB)");
                }
                Err(e) => {
                    println!("[FigCN] 增强规则远程更新跳过({e})，继续使用本地/内置规则");
                }
            }
            let mut retry = 10;
            while !engine.cache_dir.join(RULES_LOCAL_OVERRIDE_FILE).exists() {
                let (fonts, plugins, injection) = engine.refresh_dictionaries(
                    engine.flags.font_picker, engine.flags.plugin_search
                ).await;
                let failed = fonts.is_err() || plugins.is_err() || injection.is_err();
                for (name, result) in [("字体", fonts), ("插件", plugins), ("注入", injection)] {
                    if let Err(e) = result {
                        eprintln!("[FigCN] {name}词典保持原版本：{e}");
                    }
                }
                let delay = if failed { retry } else { 60 };
                retry = if failed { (retry * 2).min(60) } else { 10 };
                tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
            }
        });
    }

    pub async fn reload_cache(&self) {
        if self.cache_dir.join(RULES_LOCAL_OVERRIDE_FILE).exists() {
            return;
        }
        if let Ok(text) = fs::read_to_string(self.cache_dir.join(RULES_CACHE_FILE)) {
            if let Ok(next) = Self::compile_rules(&text) {
                *self.loaded.write().await = next;
            }
        }
        if let Some(next) = catalog::Catalog::load(&self.cache_dir) {
            *self.catalog.write().await = next;
        }
        self.signal_update();
    }

    pub async fn update_remote_rules(&self) -> Result<usize> {
        let bytes = tokio::time::timeout(std::time::Duration::from_secs(15), self.fetch_remote(ENHANCE_RULES_PATH)).await??;
        let text = std::str::from_utf8(&bytes).context("远程增强规则不是合法 UTF-8")?;
        let mut compiled = Self::compile_rules(text)?;
        // Keep the verified dictionary until its replacement passes manifest validation.
        let mut guard = self.loaded.write().await;
        if guard.raw_value["font_digest"].is_string() {
            for key in ["fonts", "font_digest"] {
                compiled.raw_value[key] = guard.raw_value[key].clone();
            }
        }
        for key in ["injection", "injection_digest"] {
            if let Some(value) = guard.raw_value.get(key) {
                compiled.raw_value[key] = value.clone();
            } else {
                compiled.raw_value.as_object_mut().unwrap().remove(key);
            }
        }
        let bytes = serde_json::to_vec(&compiled.raw_value)?;
        let cache_path = self.cache_dir.join(RULES_CACHE_FILE);
        let tmp = self.cache_dir.join(format!("rules-{}.tmp", std::process::id()));
        fs::write(&tmp, &bytes)?;
        let previous = fs::read(&cache_path).ok()
            .and_then(|data| serde_json::from_slice(&data).ok());
        fs::rename(tmp, &cache_path)
            .with_context(|| format!("写入增强规则缓存失败: {}", cache_path.display()))?;
        if let Some(old) = previous {
            for name in changed_rules(old, &compiled.raw_value) {
                println!("[FigCN] UPDATED {name}");
            }
        }
        *guard = compiled;
        self.signal_update();
        Ok((bytes.len() / 1024).max(1))
    }

    fn load_initial_raw(cache_dir: &std::path::Path) -> String {
        let local_override = cache_dir.join(RULES_LOCAL_OVERRIDE_FILE);
        if let Ok(text) = fs::read_to_string(&local_override) {
            if Self::compile_rules(&text).is_ok() {
                return text;
            }
        }
        let cached = cache_dir.join(RULES_CACHE_FILE);
        if let Ok(text) = fs::read_to_string(&cached) {
            if Self::compile_rules(&text).is_ok() {
                return text;
            }
        }
        DEFAULT_RULES_JSON.to_string()
    }

    fn compile_rules(raw: &str) -> Result<LoadedRules> {
        let parsed: serde_json::Value =
            serde_json::from_str(raw).context("增强规则 JSON 解析失败")?;
        if parsed.get("schema_version").is_none() {
            bail!("增强规则缺少 schema_version 字段");
        }
        // 以内置最新规则为底、叠加外部规则；若外部规则 updated_at 更旧，则只补充缺失字段，防止旧缓存覆盖新功能规则
        // A verified snapshot replaces the bundled font list, including withdrawals.
        let verified_fonts = parsed["font_digest"].is_string().then(|| parsed["fonts"].clone());
        let mut val = if let Ok(mut builtin) = serde_json::from_str::<serde_json::Value>(DEFAULT_RULES_JSON) {
            let builtin_date = builtin.get("updated_at").and_then(|v| v.as_str()).unwrap_or("");
            let remote_date = parsed.get("updated_at").and_then(|v| v.as_str()).unwrap_or("");
            if remote_date >= builtin_date {
                merge_json_values(&mut builtin, &parsed);
                builtin
            } else {
                let mut merged = parsed;
                merge_json_values(&mut merged, &builtin);
                merged
            }
        } else {
            parsed
        };
        if let Some(fonts) = verified_fonts.filter(|v| v["aliases"].is_object()) {
            val["fonts"] = fonts;
        }
        let ps_cfg: PluginSearchConfig = val
            .get("plugin_search")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or(PluginSearchConfig {
                api_path_patterns: Vec::new(),
                query_params: Vec::new(),
                keywords: HashMap::new(),
            });

        let mut path_regexes = Vec::new();
        for pat in ps_cfg.api_path_patterns {
            if let Ok(re) = Regex::new(&pat) {
                path_regexes.push(re);
            }
        }

        let mut keywords_sorted: Vec<(String, String)> = ps_cfg.keywords.into_iter().collect();
        keywords_sorted.sort_by(|a, b| b.0.chars().count().cmp(&a.0.chars().count()));

        Ok(LoadedRules {
            raw_value: val,
            search: CompiledSearchRules {
                path_regexes,
                query_params: ps_cfg.query_params,
                keywords_sorted,
            },
        })
    }

    async fn fetch_remote(&self, endpoint: &str) -> Result<Bytes> {
        let mut host = ENHANCE_RULES_HOST.to_string();
        let mut path = endpoint.to_string();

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
            let collected = http_body_util::Limited::new(resp.into_body(), 16 * 1024 * 1024).collect().await.map_err(|e|anyhow::anyhow!("{e}"))?;
            return Ok(collected.to_bytes());
        }

        bail!("https://{host}{path} 重定向次数过多");
    }
}

fn merge_json_values(base: &mut serde_json::Value, overlay: &serde_json::Value) {
    match (base, overlay) {
        (serde_json::Value::Object(base_map), serde_json::Value::Object(overlay_map)) => {
            for (k, v) in overlay_map {
                match base_map.get_mut(k) {
                    Some(existing) => merge_json_values(existing, v),
                    None => {
                        base_map.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (base_slot, overlay_val) => {
            *base_slot = overlay_val.clone();
        }
    }
}

fn contains_cjk(s: &str) -> bool {
    s.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

fn translate_chinese_query(input: &str, keywords_sorted: &[(String, String)]) -> Option<String> {
    let trimmed = input.trim();
    // 1. 精确匹配优先
    for (zh, en) in keywords_sorted {
        if trimmed == zh {
            return Some(en.clone());
        }
    }
    // 2. 子串替换（按关键词长度降序）
    let mut out = trimmed.to_string();
    let mut matched = false;
    for (zh, en) in keywords_sorted {
        if out.contains(zh.as_str()) {
            out = out.replace(zh.as_str(), &format!(" {en} "));
            matched = true;
        }
    }
    if !matched {
        return None;
    }
    let normalized = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        None
    } else {
        Some(normalized)
    }
}

fn changed_rules(mut old: serde_json::Value, new: &serde_json::Value) -> Vec<&'static str> {
    let mut changes = Vec::new();
    if !old["schema_version"].is_number() {
        return changes;
    }
    if old["fonts"].is_object() && old["fonts"] != new["fonts"] {
        changes.push("字体词典");
    }
    let mut next = new.clone();
    for value in [&mut old, &mut next] {
        if let Some(map) = value.as_object_mut() {
            for key in ["fonts", "font_digest", "updated_at"] {
                map.remove(key);
            }
        }
    }
    if old != next {
        changes.push("增强规则");
    }
    changes
}

#[test]
fn resource_notifications_ignore_metadata_and_separate_fonts() {
    use serde_json::json;
    let old = json!({"schema_version":1,"fonts":{"aliases":{}},"updated_at":"x"});
    let mut next = old.clone();
    next["updated_at"] = json!("y");
    next["font_digest"] = json!("new");
    assert!(changed_rules(old.clone(), &next).is_empty());
    next["fonts"]["aliases"]["A"] = json!("甲");
    assert_eq!(changed_rules(old.clone(), &next), ["字体词典"]);
    next["css_patches"] = json!(["a"]);
    assert_eq!(changed_rules(old, &next), ["字体词典", "增强规则"]);
}

#[tokio::test]
async fn independent_editor_preferences_merge_and_conflicts_are_rejected() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = std::env::temp_dir().join(format!("figcn-editors-{}", std::process::id()));
    let engine = EnhanceEngine::new(
        EnhanceFlags::default(), &dir, dir.clone(), Arc::new(UpstreamMode::Direct),
        crate::proxy::build_tls_connector(),
    ).unwrap();
    let save = |bytes| engine.write_user_state(bytes, true).unwrap();
    assert!(save(br#"{"changes":{"favorite_fonts":["Inter"]},"expected":{"favorite_fonts":null}}"#));
    assert!(save(br#"{"changes":{"plugin_sidebar_pins":["demo"]},"expected":{"plugin_sidebar_pins":null}}"#));
    assert!(!save(br#"{"changes":{"favorite_fonts":[]},"expected":{"favorite_fonts":null}}"#));
    let state: serde_json::Value = serde_json::from_slice(&engine.read_user_state()).unwrap();
    assert_eq!(state["favorite_fonts"][0], "Inter");
    assert_eq!(state["plugin_sidebar_pins"][0], "demo");
    fs::remove_dir_all(dir).unwrap();
}
