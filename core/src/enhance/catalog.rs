use super::*;
use ring::digest::{digest, SHA256};
use serde_json::Value;
use std::path::Path;
use std::time::Duration;

const CACHE: &str = "plugins-v1.cache";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plugin {
    name: String,
    zh: String,
    creator: String,
    tagline: String,
    short_zh: String,
    keywords: Vec<String>,
    revision: u64,
}

#[derive(Default)]
pub(super) struct Catalog {
    hash: String,
    bytes: Bytes,
    names: HashMap<String, String>,
    keywords: HashMap<String, String>,
}

fn checksum(data: &[u8]) -> String {
    digest(&SHA256, data)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

impl Catalog {
    fn parse(hash: &str, bytes: Bytes) -> Result<Self> {
        if checksum(&bytes) != hash {
            bail!("插件词典校验失败")
        }
        #[derive(Deserialize)]
        struct File {
            schema: u64,
            version: String,
            plugins: HashMap<String, Plugin>,
        }
        let file: File = serde_json::from_slice(&bytes)?;
        if file.schema != 1
            || file.version.len() != 64
            || !file.version.bytes().all(|b| b.is_ascii_hexdigit())
        {
            bail!("插件词典版本无效")
        }
        let mut catalog = Self {
            hash: hash.into(),
            bytes,
            ..Self::default()
        };
        for (id, p) in file.plugins {
            if !(15..=22).contains(&id.len())
                || !id.bytes().all(|b| b.is_ascii_digit())
                || p.revision == 0
                || [&p.name, &p.zh, &p.creator, &p.tagline, &p.short_zh]
                    .iter()
                    .any(|s| s.trim().is_empty())
                || p.keywords.is_empty()
                || p.keywords.iter().any(|s| s.trim().is_empty())
            {
                bail!("插件词条无效")
            }
            // Never assign a shared search term to an arbitrary plugin.
            for (index, keys) in [
                (&mut catalog.names, vec![p.zh]),
                (&mut catalog.keywords, p.keywords),
            ] {
                for k in keys {
                    index
                        .entry(k.to_lowercase())
                        .and_modify(|v| {
                            if *v != p.name {
                                v.clear()
                            }
                        })
                        .or_insert_with(|| p.name.clone());
                }
            }
        }
        Ok(catalog)
    }

    pub(super) fn search(&self, input: &str, legacy: &[(String, String)]) -> Option<String> {
        let key = input.trim().to_lowercase();
        let exact = |m: &HashMap<String, String>| m.get(&key).filter(|v| !v.is_empty()).cloned();
        exact(&self.names)
            .or_else(|| {
                legacy
                    .iter()
                    .find(|(k, _)| k == &key)
                    .map(|(_, v)| v.clone())
            })
            .or_else(|| exact(&self.keywords))
            .or_else(|| translate_chinese_query(input, legacy))
    }

    pub(super) fn load(dir: &Path) -> Option<Self> {
        let data = Bytes::from(fs::read(dir.join(CACHE)).ok()?);
        if data.len() <= 64 {
            return None;
        }
        Self::parse(std::str::from_utf8(&data[..64]).ok()?, data.slice(64..)).ok()
    }

    fn save(&self, dir: &Path) -> Result<()> {
        let tmp = dir.join(format!("{CACHE}.{}.tmp", std::process::id()));
        fs::write(&tmp, [self.hash.as_bytes(), &self.bytes].concat())?;
        fs::rename(tmp, dir.join(CACHE))?;
        Ok(())
    }
}

impl EnhanceEngine {
    pub async fn plugin_payload(&self, known: &str) -> (String, Option<Bytes>) {
        let c = self.catalog.read().await;
        (
            c.hash.clone(),
            (!c.hash.is_empty() && known != c.hash).then(|| c.bytes.clone()),
        )
    }

    async fn sync_plugins(&self) -> Result<()> {
        let config = self.loaded.read().await.raw_value["dictionaries"].clone();
        let path = |key: &str| {
            config[key]
                .as_str()
                .filter(|s| s.starts_with('/') && !s.starts_with("//"))
                .context("词典路径无效")
        };
        let manifest: Value = serde_json::from_slice(&self.fetch_remote(path("manifest")?).await?)?;
        let file = config["files"]["plugins"]
            .as_str()
            .unwrap_or("plugins.json");
        let hash = manifest["dictionaries"][file]["sha256"]
            .as_str()
            .context("缺少插件校验值")?;
        if manifest["schema"] != 1 || hash.len() != 64 {
            bail!("词典清单无效")
        }
        if self.catalog.read().await.hash == hash {
            return Ok(());
        }
        let next = Catalog::parse(hash, self.fetch_remote(path("plugins")?).await?)?;
        next.save(&self.cache_dir)?;
        *self.catalog.write().await = next;
        Ok(())
    }

    async fn sync_fonts(&self) -> Result<()> {
        let config = self.loaded.read().await.raw_value["dictionaries"].clone();
        let path = |key: &str| {
            config[key]
                .as_str()
                .filter(|s| s.starts_with('/') && !s.starts_with("//"))
                .context("字体词典路径无效")
        };
        let manifest: Value = serde_json::from_slice(&self.fetch_remote(path("manifest")?).await?)?;
        let file = config["files"]["fonts"].as_str().unwrap_or("fonts.json");
        let hash = manifest["dictionaries"][file]["sha256"]
            .as_str()
            .context("缺少字体校验值")?;
        if manifest["schema"] != 1 || hash.len() != 64 {
            bail!("字体清单无效")
        }
        if self.loaded.read().await.raw_value["font_digest"] == hash {
            return Ok(());
        }
        let bytes = self.fetch_remote(path("fonts")?).await?;
        let fonts = parse_fonts(hash, &bytes)?;
        let mut guard = self.loaded.write().await;
        let mut next = guard.raw_value.clone();
        next["fonts"] = fonts;
        next["font_digest"] = Value::String(hash.into());
        let tmp = self
            .cache_dir
            .join(format!("rules-{}.tmp", std::process::id()));
        fs::write(&tmp, serde_json::to_vec(&next)?)?;
        fs::rename(tmp, self.cache_dir.join(RULES_CACHE_FILE))?;
        guard.raw_value = next;
        println!("[FigCN] 字体词典已同步");
        Ok(())
    }

    pub async fn refresh_fonts(&self) {
        match tokio::time::timeout(Duration::from_secs(20), self.sync_fonts()).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => eprintln!("[FigCN] 字体词典保持原版本：{e}"),
            Err(_) => eprintln!("[FigCN] 字体词典更新超时，保留原版本"),
        }
    }

    pub async fn refresh_plugins(&self) {
        match tokio::time::timeout(Duration::from_secs(20), self.sync_plugins()).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => eprintln!("[FigCN] 插件词典保持原版本：{e}"),
            Err(_) => eprintln!("[FigCN] 插件词典更新超时，保留原版本"),
        }
    }
}

fn parse_fonts(hash: &str, bytes: &[u8]) -> Result<Value> {
    if checksum(bytes) != hash {
        bail!("字体词典校验失败")
    }
    let fonts: Value = serde_json::from_slice(bytes)?;
    for key in ["aliases", "pinyin"] {
        let map = fonts[key].as_object().context("字体词典格式无效")?;
        if map.is_empty()
            || map
                .iter()
                .any(|(k, v)| k.trim().is_empty() || v.as_str().unwrap_or("").trim().is_empty())
        {
            bail!("字体词条无效")
        }
    }
    Ok(fonts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn font_integrity() {
        let bytes = br#"{"aliases":{"A":"B"},"pinyin":{"A":"b"}}"#;
        assert!(parse_fonts(&checksum(bytes), bytes).is_ok());
        assert!(parse_fonts("bad", bytes).is_err());
        assert!(parse_fonts(&checksum(b"{}"), b"{}").is_err());
    }

    fn sample(entries: Value) -> Catalog {
        let bytes =
            Bytes::from(json!({"schema":1,"version":"0".repeat(64),"plugins":entries}).to_string());
        Catalog::parse(&checksum(&bytes), bytes).unwrap()
    }
    fn fixture() -> Value {
        json!({"1219749104610050886":{"name":"Skew","zh":"斜切","creator":"Microsoft","tagline":"Skew layers","shortZh":"斜切图层","revision":1,"keywords":["水平斜切","变形"]}})
    }
    #[test]
    fn exact_search_and_ambiguous_aliases() {
        let mut entries = fixture();
        let c = sample(entries.clone());
        assert_eq!(c.search(" 斜切 ", &[]).as_deref(), Some("Skew"));
        assert_eq!(c.search("水平斜切", &[]).as_deref(), Some("Skew"));
        assert_eq!(
            c.search("变形", &[("变形".into(), "transform".into())])
                .as_deref(),
            Some("transform")
        );
        entries["1219749104610050887"] = entries["1219749104610050886"].clone();
        entries["1219749104610050887"]["name"] = json!("Other");
        let c = sample(entries);
        assert_eq!(c.search("斜切", &[]), None);
        assert_eq!(c.search("变形", &[]), None);
        assert!(EnhanceFlags {
            plugin_search: true,
            ..Default::default()
        }
        .needs_html_injection());
        assert!(!EnhanceFlags::default().needs_html_injection());
    }

    #[test]
    fn cache_rejects_corruption_and_replaces_withdrawals() {
        let tmp = std::env::temp_dir().join(format!("figcn-test-catalog-{}", std::process::id()));
        fs::create_dir_all(&tmp).unwrap();
        let c = sample(fixture());
        c.save(&tmp).unwrap();
        assert_eq!(Catalog::load(&tmp).unwrap().hash, c.hash);
        assert!(Catalog::parse("wrong", c.bytes.clone()).is_err());
        sample(json!({})).save(&tmp).unwrap();
        assert!(Catalog::load(&tmp).unwrap().names.is_empty());
        fs::write(tmp.join(CACHE), b"truncated").unwrap();
        assert!(Catalog::load(&tmp).is_none());
        fs::remove_file(tmp.join(CACHE)).unwrap();
        fs::remove_dir(tmp).unwrap();
    }

    #[tokio::test]
    #[ignore = "uses the production dictionary over HTTPS"]
    async fn live_catalog() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let tmp = std::env::temp_dir().join(format!("figcn-live-{}", std::process::id()));
        let engine = EnhanceEngine::new(
            EnhanceFlags {
                plugin_search: true,
                ..Default::default()
            },
            &tmp,
            tmp.clone(),
            Arc::new(UpstreamMode::Direct),
            crate::proxy::build_tls_connector(),
        )
        .unwrap();
        engine.update_remote_rules().await.unwrap();
        engine.sync_fonts().await.unwrap();
        engine.sync_plugins().await.unwrap();
        let (hash, body) = engine.plugin_payload("").await;
        assert!(body.is_some());
        assert!(engine.plugin_payload(&hash).await.1.is_none());
        assert_eq!(
            engine
                .rewrite_plugin_search_uri("/api/plugins/search?q=斜切&limit=5")
                .await
                .as_deref(),
            Some("/api/plugins/search?q=Skew&limit=5")
        );
        assert!(engine
            .rewrite_plugin_search_uri("/api/files?q=斜切")
            .await
            .is_none());
        assert!(engine
            .rewrite_plugin_search_uri("/api/plugins/search?q=Skew")
            .await
            .is_none());
        fs::remove_file(tmp.join(CACHE)).unwrap();
        fs::remove_file(tmp.join(RULES_CACHE_FILE)).unwrap();
        fs::remove_dir(tmp).unwrap();
    }
}
