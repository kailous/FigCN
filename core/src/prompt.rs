use crate::pack::{number, signed_payload};
use anyhow::{ensure, Result};
use ring::digest::{digest, SHA256};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

const BUILTIN: &str = "1.0.0";
const LIMIT: u64 = 131072;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Prompt {
    kind: String,
    version: String,
    min_app_version: String,
    sha256: String,
    template: String,
}

fn validate(p: &Prompt) -> Result<()> {
    ensure!(p.kind == "figcn-prompt-v1", "提示词类型不匹配");
    ensure!(number(&p.version)? >= number(BUILTIN)?, "提示词版本过旧");
    ensure!(
        number(&p.min_app_version)? <= number(env!("CARGO_PKG_VERSION"))?,
        "请升级 FigCN"
    );
    let hash: String = digest(&SHA256, p.template.as_bytes())
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    ensure!(hash == p.sha256, "提示词校验失败");
    let mut rest = p.template.clone();
    for key in ["{{port}}", "{{svg}}", "{{png}}"] {
        ensure!(rest.contains(key), "提示词缺少占位符");
        rest = rest.replace(key, "");
    }
    ensure!(
        !rest.contains("{{") && !rest.contains("}}") && !rest.contains('\0'),
        "提示词格式错误"
    );
    Ok(())
}

fn verify(data: &[u8]) -> Result<Prompt> {
    ensure!(data.len() <= LIMIT as usize, "提示词过大");
    let p = serde_json::from_str(&signed_payload(data)?)?;
    validate(&p)?;
    Ok(p)
}

fn read(path: &Path) -> Result<(Prompt, Vec<u8>)> {
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)?;
    Ok((verify(&bytes)?, bytes))
}

fn save(path: &Path, data: &[u8]) -> Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = fs::File::options()
        .write(true)
        .create_new(true)
        .open(&tmp)?;
    let result = (|| -> Result<()> {
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

pub fn manage(dir: &Path, action: &str, file: Option<&Path>) -> Result<Value> {
    manage_with_builtin(dir, action, file, BUILTIN)
}

fn manage_with_builtin(
    dir: &Path,
    action: &str,
    file: Option<&Path>,
    builtin: &str,
) -> Result<Value> {
    let current = dir.join("manifest.json");
    let previous = dir.join("previous.json");
    let pin = dir.join("rollback");
    let stamp = dir.join("checked");
    let mut active = read(&current).ok();
    let mut backup = read(&previous).ok();
    if active.is_none() {
        active = backup.take();
    }
    let mut pinned = pin.exists() && active.is_some();
    let latest = active.as_ref().map_or(builtin, |(p, _)| p.version.as_str());
    let mut fetch = false;
    match action {
        "auto" | "manual" => {
            let recent = fs::metadata(&stamp)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|t| t.as_secs() < 86400);
            fetch = action == "manual" || (!recent && !pinned);
            if fetch && fs::create_dir_all(dir).is_ok() {
                let _ = save(&stamp, b"");
            }
        }
        "install" => {
            let (p, bytes) = read(file.ok_or_else(|| anyhow::anyhow!("缺少提示词"))?)?;
            ensure!(number(&p.version)? >= number(latest)?, "拒绝降级");
            fs::create_dir_all(dir)?;
            if number(&p.version)? > number(latest)? {
                if let Some((_, old)) = &active {
                    save(&previous, old)?;
                }
                save(&current, &bytes)?;
                backup = active.replace((p, bytes));
            }
            if pin.exists() {
                fs::remove_file(pin)?;
            }
            pinned = false;
        }
        "rollback" => {
            ensure!(active.is_some() && !pinned, "没有可回退的版本");
            save(&pin, b"")?;
            pinned = true;
        }
        _ => anyhow::bail!("未知操作"),
    }
    let selected = if pinned { &backup } else { &active };
    Ok(json!({
        "version": selected.as_ref().map_or(builtin, |(p,_)| &p.version),
        "template": selected.as_ref().map(|(p,_)| &p.template),
        "fetch": fetch, "pinned": pinned, "canRollback": !pinned && active.is_some()
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    const RELEASE: &[u8] = include_bytes!("../../docs/prompts/manifest.json");

    #[test]
    fn release_is_signed_and_matches_source() {
        let mut p = verify(RELEASE).unwrap();
        assert_eq!(
            p.template,
            include_str!("../../docs/prompts/ai-setup.md").replace("\r\n", "\n")
        );
        p.min_app_version = "999.0.0".into();
        assert!(validate(&p).is_err());
        p.min_app_version = "4.2.3".into();
        p.sha256.clear();
        assert!(validate(&p).is_err());
    }

    #[test]
    fn update_offline_rollback_and_recovery() -> Result<()> {
        let dir = std::env::temp_dir().join(format!(
            "figcn-prompt-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        fs::create_dir(&dir)?;
        let file = dir.join("download");
        fs::write(&file, RELEASE)?;
        let run = |action| manage_with_builtin(&dir, action, Some(&file), "0.9.0");
        assert_eq!(run("auto")?["fetch"], true);
        assert_eq!(run("auto")?["fetch"], false);
        assert_eq!(run("manual")?["fetch"], true);
        let new = run("install")?;
        assert!(new["template"].is_string());
        assert_eq!(run("auto")?, new);
        let mut tampered: Value = serde_json::from_slice(RELEASE)?;
        tampered["signature"][0] = json!(tampered["signature"][0].as_u64().unwrap() ^ 1);
        fs::write(&file, serde_json::to_vec(&tampered)?)?;
        assert!(run("install").is_err());
        assert_eq!(run("auto")?, new);
        assert_eq!(run("rollback")?["version"], "0.9.0");
        fs::remove_file(dir.join("checked"))?;
        assert_eq!(run("auto")?["fetch"], false);
        assert!(run("install").is_err());
        assert_eq!(run("auto")?["pinned"], true);
        fs::write(&file, RELEASE)?;
        assert_eq!(run("install")?, new);
        fs::write(dir.join("manifest.json"), b"broken")?;
        assert!(run("auto")?["template"].is_null());
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
