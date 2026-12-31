use anyhow::{ensure, Context, Result};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::Deserialize;
use serde_json::Value;
use std::{fs, path::Path};

#[derive(Deserialize)]
struct Envelope {
    payload: String,
    signature: Vec<u8>,
}

#[derive(Deserialize)]
pub struct Pack {
    pub version: String,
    protocol: u32,
    pub tools: Vec<Value>,
    code: String,
    ui: String,
    manifest: String,
}

pub(crate) fn number(v: &str) -> Result<[u32; 3]> {
    let parts = v
        .split('.')
        .map(str::parse)
        .collect::<Result<Vec<u32>, _>>()?;
    parts
        .try_into()
        .map_err(|_| anyhow::anyhow!("能力包版本无效"))
}

pub(crate) fn signed_payload(data: &[u8]) -> Result<String> {
    ensure!(data.len() < 4_000_000, "能力包过大");
    let e: Envelope = serde_json::from_slice(data)?;
    UnparsedPublicKey::new(&ED25519, include_bytes!("mcp-public.bin"))
        .verify(e.payload.as_bytes(), &e.signature)
        .map_err(|_| anyhow::anyhow!("能力包签名无效"))?;
    Ok(e.payload)
}

fn verify(data: &[u8]) -> Result<Pack> {
    let p: Pack = serde_json::from_str(&signed_payload(data)?)?;
    number(&p.version)?;
    ensure!(p.protocol == 1, "协议不兼容，请升级 FigCN");
    let manifest: Value = serde_json::from_str(&p.manifest)?;
    ensure!(
        manifest["main"] == "code.js"
            && manifest["ui"] == "ui.html"
            && p.code
                .contains(&format!("const BRIDGE_VERSION = '{}'", p.version))
            && p.ui
                .contains(&format!("const UI_VERSION = '{}'", p.version)),
        "Bridge 版本不一致"
    );
    let mut names = std::collections::HashSet::new();
    let reserved = file_tools();
    for t in &p.tools {
        let name = t["name"].as_str().context("缺少工具名")?;
        ensure!(
            name.starts_with("figma_")
                && !reserved.iter().any(|tool| tool["name"] == name)
                && names.insert(name)
                && t["inputSchema"]["type"] == "object"
                && p.code.contains(&format!("case '{name}':")),
            "无效工具 {name}"
        );
    }
    ensure!(names.contains("figma_get_status"), "缺少状态工具");
    Ok(p)
}
const BUILTIN: &[u8] = include_bytes!("../../docs/mcp-pack.json");
fn read(dir: &Path) -> Result<(Pack, Vec<u8>)> {
    let data = fs::read(dir.join("mcp-pack.json"))?;
    let p = verify(&data)?;
    Ok((p, data))
}
pub fn file_tools() -> Vec<Value> {
    serde_json::from_str(include_str!("file-tools.json")).expect("invalid core tool definitions")
}

pub fn current() -> Pack {
    read(&crate::default_base_dir().join("plugin-bridge"))
        .map(|x| x.0)
        .unwrap_or_else(|_| verify(BUILTIN).expect("invalid bundled MCP pack"))
}

pub fn manage(base: &Path, action: &str, file: Option<&Path>) -> Result<String> {
    let dir = base.join("plugin-bridge");
    let backup = base.join("mcp-previous");
    let stage = base.join(format!("mcp-stage-{}", std::process::id()));
    fs::create_dir_all(base)?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(base.join("mcp-update.lock"))?;
    lock.try_lock()
        .context("另一个能力包操作正在进行，请稍后重试")?;
    if !dir.exists() && backup.join("mcp-pack.json").is_file() {
        fs::rename(&backup, &dir)?;
    }
    let old = read(&dir).ok();
    // A rollback pins only that signed version. Explicit install clears the pin.
    let pin = base.join("mcp-rollback");
    let pinned = fs::read_to_string(&pin).ok();
    let builtin = verify(BUILTIN)?;
    let prior = old.as_ref().map(|x| &x.0).unwrap_or(&builtin);
    let data = match action {
        "ensure" => old
            .as_ref()
            .filter(|x| pinned.as_ref() == Some(&x.0.version)
                || number(&x.0.version).ok() >= number(&builtin.version).ok())
            .map(|x| x.1.clone())
            .unwrap_or_else(|| BUILTIN.to_vec()),
        "rollback" => read(&backup).context("没有可用的上一版")?.1,
        "check" | "install" => fs::read(file.context("缺少能力包路径")?)?,
        _ => anyhow::bail!("未知能力包操作"),
    };
    if action == "check" {
        #[derive(Deserialize)]
        struct Index {
            version: String,
            protocol: u32,
            count: usize,
        }
        let index: Index = serde_json::from_str(&signed_payload(&data)?)?;
        ensure!(index.protocol == 1, "能力包协议不兼容，请升级 FigCN");
        return Ok(
            match number(&index.version)?.cmp(&number(&prior.version)?) {
                std::cmp::Ordering::Greater => {
                    format!(
                        "可更新至 {} · {} 个工具",
                        index.version,
                        index.count + file_tools().len()
                    )
                }
                std::cmp::Ordering::Less => {
                    format!("本地 {} 高于线上 {}", prior.version, index.version)
                }
                _ => format!(
                    "能力包 {} 已是最新 · {} 个工具",
                    prior.version,
                    prior.tools.len() + file_tools().len()
                ),
            },
        );
    }
    let p = verify(&data)?;
    let version = number(&p.version)?;
    if action == "install" {
        ensure!(version >= number(&prior.version)?, "拒绝旧版能力包");
        if p.version == prior.version {
            ensure!(
                signed_payload(old.as_ref().map(|x| x.1.as_slice()).unwrap_or(BUILTIN))?
                    == signed_payload(&data)?,
                "同版本内容冲突"
            );
        }
    }
    let icons: [(&str, &[u8]); 2] = [
        ("icon.png", include_bytes!("../../mcp/plugin-bridge/icon.png")),
        ("icon.svg", include_bytes!("../../mcp/plugin-bridge/icon.svg")),
    ];
    let update_pin = || -> Result<()> {
        if action == "rollback" {
            fs::write(&pin, &p.version)?;
        } else if action == "install" && pin.exists() {
            fs::remove_file(&pin)?;
        }
        Ok(())
    };
    let files = [
        ("code.js", p.code.as_bytes()),
        ("ui.html", p.ui.as_bytes()),
        ("manifest.json", p.manifest.as_bytes()),
        ("mcp-pack.json", &data),
    ];
    if files
        .iter()
        .all(|(k, v)| fs::read(dir.join(k)).ok().as_deref() == Some(*v))
    {
        for (name, bytes) in icons {
            if !dir.join(name).try_exists()? {
                fs::OpenOptions::new().write(true).create_new(true).open(dir.join(name))
                    .and_then(|mut file| std::io::Write::write_all(&mut file, bytes))?;
            }
        }
        update_pin()?;
        return Ok(format!(
            "能力包 {} · {} 个工具",
            p.version,
            p.tools.len() + file_tools().len()
        ));
    }
    fs::create_dir(&stage).context("更新正在进行或存在未完成的暂存目录")?;
    let result = (|| -> Result<()> {
        for (name, bytes) in files {
            fs::write(stage.join(name), bytes)?;
        }
        // Preserve local icons and other user files. Do not follow symlinks.
        if dir.exists() {
            for entry in fs::read_dir(&dir)? {
                let entry = entry?;
                let name = entry.file_name();
                if stage.join(&name).exists() {
                    continue;
                }
                ensure!(
                    entry.file_type()?.is_file(),
                    "插件目录含额外目录或链接，请先移出后更新"
                );
                fs::copy(entry.path(), stage.join(name))?;
            }
        }
        for (name, bytes) in icons {
            if !stage.join(name).exists() {
                fs::write(stage.join(name), bytes)?;
            }
        }
        if backup.exists() {
            ensure!(
                backup.join("manifest.json").is_file() || backup.join("mcp-pack.json").is_file(),
                "备份目录包含未知内容，已取消更新"
            );
            fs::remove_dir_all(&backup)?;
        }
        if dir.exists() {
            fs::rename(&dir, &backup)?;
        }
        if let Err(err) = fs::rename(&stage, &dir) {
            if backup.exists() {
                fs::rename(&backup, &dir)?;
            }
            return Err(err.into());
        }
        Ok(())
    })();
    if stage.exists() {
        let _ = fs::remove_dir_all(stage);
    }
    result?;
    update_pin()?;
    Ok(format!(
        "能力包 {} · {} 个工具，请重开 Bridge 并刷新工具列表",
        p.version,
        p.tools.len() + file_tools().len()
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signed_pack() {
        let p = verify(BUILTIN).unwrap();
        assert_eq!(
            p.tools,
            serde_json::from_str::<Vec<Value>>(include_str!("../../mcp/plugin-bridge/tools.json"))
                .unwrap()
        );
        assert_eq!(
            p.code,
            include_str!("../../mcp/plugin-bridge/code.js").replace("\r\n", "\n")
        );
        assert_eq!(
            p.ui,
            include_str!("../../mcp/plugin-bridge/ui.html").replace("\r\n", "\n")
        );
        assert_eq!(
            p.manifest,
            include_str!("../../mcp/plugin-bridge/manifest.json").replace("\r\n", "\n")
        );
        let index: Value = serde_json::from_str(
            &signed_payload(include_bytes!("../../docs/mcp-version.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(index["version"], p.version);
        assert_eq!(index["count"], p.tools.len());
        let mut data = BUILTIN.to_vec();
        let i = data.windows(5).position(|s| s == b"figma").unwrap();
        data[i] = b'x';
        assert!(verify(&data).is_err());
        let base = std::env::temp_dir().join(format!("figcn-test-pack-{}", std::process::id()));
        manage(&base, "ensure", None).unwrap();
        let dir = base.join("plugin-bridge");
        assert!(dir.join("icon.svg").is_file());
        fs::remove_file(dir.join("icon.png")).unwrap();
        fs::write(dir.join("icon.svg"), "custom").unwrap();
        manage(&base, "ensure", None).unwrap();
        assert!(dir.join("icon.png").is_file());
        assert_eq!(fs::read_to_string(dir.join("icon.svg")).unwrap(), "custom");
        fs::write(dir.join("code.js"), "broken").unwrap();
        manage(&base, "ensure", None).unwrap();
        assert_eq!(fs::read_to_string(dir.join("code.js")).unwrap(), p.code);
        assert!(manage(&base, "rollback", None).is_ok());
        assert_eq!(fs::read_to_string(base.join("mcp-rollback")).unwrap(), p.version);
        manage(&base, "ensure", None).unwrap();
        manage(&base, "install", Some(&dir.join("mcp-pack.json"))).unwrap();
        assert!(!base.join("mcp-rollback").exists());
        fs::remove_dir_all(base).unwrap();
    }
}
