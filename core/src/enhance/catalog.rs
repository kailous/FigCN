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

    async fn sync_plugins(&self, config: &Value, manifest: &Value) -> Result<()> {
        let (hash, path) = asset(config, manifest, "plugins", "plugins.json")?;
        if self.catalog.read().await.hash == hash {
            return Ok(());
        }
        let next = Catalog::parse(hash, self.fetch_remote(&path).await?)?;
        let previous = self.catalog.read().await.bytes.clone();
        next.save(&self.cache_dir)?;
        if !previous.is_empty() && plugin_entries_changed(&previous, &next.bytes) {
            println!("[FigCN] UPDATED 插件词典");
        }
        *self.catalog.write().await = next;
        self.signal_update();
        Ok(())
    }

    async fn sync_rules_asset(&self, config: &Value, manifest: &Value, key: &str) -> Result<()> {
        let (file, digest, label) = match key {
            "fonts" => ("fonts.json", "font_digest", "字体词典"),
            "injection" => ("injection.json", "injection_digest", "注入字典"),
            _ => bail!("未知词典"),
        };
        let (hash, path) = asset(config, manifest, key, file)?;
        if self.loaded.read().await.raw_value[digest] == hash {
            return Ok(());
        }
        let bytes = self.fetch_remote(&path).await?;
        let value = if key == "fonts" {
            parse_fonts(hash, &bytes)?
        } else {
            parse_injection(hash, &bytes)?
        };
        let mut guard = self.loaded.write().await;
        let mut next = guard.raw_value.clone();
        next[key] = value;
        next[digest] = Value::String(hash.into());
        let tmp = self
            .cache_dir
            .join(format!("rules-{}.tmp", std::process::id()));
        fs::write(&tmp, serde_json::to_vec(&next)?)?;
        fs::rename(tmp, self.cache_dir.join(RULES_CACHE_FILE))?;
        if guard.raw_value[digest].is_string() && guard.raw_value[key] != next[key] {
            println!("[FigCN] UPDATED {label}");
        }
        guard.raw_value = next;
        self.signal_update();
        println!("[FigCN] {label}已同步");
        Ok(())
    }

    // All assets must use the same manifest, but a bad asset must not block its sibling.
    pub async fn refresh_dictionaries(
        &self,
        fonts: bool,
        plugins: bool,
    ) -> (Result<()>, Result<()>, Result<()>) {
        let config = self.loaded.read().await.raw_value["dictionaries"].clone();
        let fetch = async {
            let path = dictionary_path(&config, "manifest")?;
            let manifest: Value = serde_json::from_slice(&self.fetch_remote(path).await?)?;
            if manifest["schema"] != 1 || !manifest["dictionaries"].is_object() {
                bail!("词典清单无效")
            }
            Ok(manifest)
        };
        let manifest = match tokio::time::timeout(Duration::from_secs(10), fetch)
            .await
            .context("词典清单请求超时")
            .and_then(|r| r)
        {
            Ok(value) => value,
            Err(error) => {
                let result = |enabled| {
                    if enabled {
                        Err(anyhow::anyhow!("词典清单：{error}"))
                    } else {
                        Ok(())
                    }
                };
                return (result(fonts), result(plugins), result(true));
            }
        };
        tokio::join!(
            async {
                if !fonts {
                    return Ok(());
                }
                tokio::time::timeout(Duration::from_secs(15), self.sync_rules_asset(&config, &manifest, "fonts"))
                    .await
                    .context("字体词典更新超时")?
            },
            async {
                if !plugins {
                    return Ok(());
                }
                tokio::time::timeout(
                    Duration::from_secs(15),
                    self.sync_plugins(&config, &manifest),
                )
                .await
                .context("插件词典更新超时")?
            },
            async {
                // Old manifests still use the bundled dictionary.
                let file = config["files"]["injection"].as_str().unwrap_or("injection.json");
                if manifest["dictionaries"].get(file).is_none() {
                    return Ok(());
                }
                tokio::time::timeout(
                    Duration::from_secs(15),
                    self.sync_rules_asset(&config, &manifest, "injection"),
                )
                .await
                .context("注入字典更新超时")?
            }
        )
    }
}

fn dictionary_path<'a>(config: &'a Value, key: &str) -> Result<&'a str> {
    config[key]
        .as_str()
        .filter(|s| s.starts_with('/') && !s.starts_with("//"))
        .context("词典路径无效")
}

fn asset<'a>(
    config: &Value,
    manifest: &'a Value,
    key: &str,
    default: &str,
) -> Result<(&'a str, String)> {
    let file = config["files"][key].as_str().unwrap_or(default);
    let hash = manifest["dictionaries"][file]["sha256"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .context("词典校验值无效")?;
    let path = dictionary_path(config, key)?;
    let sep = if path.contains('?') { '&' } else { '?' };
    Ok((hash, format!("{path}{sep}v={hash}")))
}

fn plugin_entries_changed(previous: &[u8], next: &[u8]) -> bool {
    let entries = |data: &[u8]| {
        serde_json::from_slice::<Value>(data)
            .ok()
            .and_then(|mut file| file.get_mut("plugins").map(Value::take))
    };
    matches!((entries(previous), entries(next)), (Some(a), Some(b)) if a != b)
}

#[test]
fn plugin_notifications_compare_entries() {
    let old = br#"{"plugins":{},"version":1}"#;
    assert!(!plugin_entries_changed(
        old,
        br#"{"plugins":{},"version":2}"#
    ));
    assert!(plugin_entries_changed(old, br#"{"plugins":{"1":{}}}"#));
}

pub(super) fn valid_injection(value: &Value) -> bool {
    let rule = &value["rules"]["relative_time"];
    value["schema"] == 1
        && rule["enabled"].is_boolean()
        && rule["styles"].as_array().is_some_and(|styles| {
            styles.iter().all(|style| matches!(style.as_str(), Some("long" | "short" | "narrow")))
        })
        && value["dictionary"]["relative_time_locales"]["en"] == "zh-CN"
}

fn parse_injection(hash: &str, bytes: &[u8]) -> Result<Value> {
    if bytes.len() > 65536 || checksum(bytes) != hash {
        bail!("注入字典校验失败")
    }
    let value = serde_json::from_slice(bytes)?;
    if !valid_injection(&value) {
        bail!("注入字典格式无效")
    }
    Ok(value)
}

#[test]
fn injection_requires_valid_rules_and_checksum() {
    let bytes = include_bytes!("../../../data/injection.json");
    assert!(parse_injection(&checksum(bytes), bytes).is_ok());
    assert!(parse_injection("bad", bytes).is_err());
    assert!(parse_injection(&checksum(b"{}"), b"{}").is_err());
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

    #[test]
    fn each_asset_uses_its_manifest_hash() {
        let config = json!({"fonts":"/fonts?channel=a","plugins":"/plugins"});
        let digest = "a".repeat(64);
        let manifest = json!({"dictionaries":{"fonts.json":{"sha256":digest},"plugins.json":{"sha256":"bad"}}});
        let (_, path) = asset(&config, &manifest, "fonts", "fonts.json").unwrap();
        assert_eq!(path, format!("/fonts?channel=a&v={digest}"));
        assert!(asset(&config, &manifest, "plugins", "plugins.json").is_err());
    }

    #[tokio::test]
    async fn local_update_reaches_all_waiters_and_late_subscribers() {
        let tmp = std::env::temp_dir().join(format!("figcn-watch-{}", std::process::id()));
        let _ = rustls::crypto::ring::default_provider().install_default();
        let engine = EnhanceEngine::new(
            EnhanceFlags::default(),
            &tmp,
            tmp.clone(),
            Arc::new(UpstreamMode::Direct),
            crate::proxy::build_tls_connector(),
        )
        .unwrap();
        let old = engine.wait_for_update("").await;
        let (a, b, ()) = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(
                engine.wait_for_update(&old),
                engine.wait_for_update(&old),
                async {
                    tokio::task::yield_now().await;
                    engine.signal_update();
                }
            )
        })
        .await
        .unwrap();
        assert_eq!(a, b);
        assert_ne!(a, old);
        assert_eq!(engine.wait_for_update(&old).await, a);
        fs::remove_dir(tmp).unwrap();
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
        let (fonts, plugins, injection) = engine.refresh_dictionaries(true, true).await;
        fonts.unwrap();
        plugins.unwrap();
        injection.unwrap();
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
