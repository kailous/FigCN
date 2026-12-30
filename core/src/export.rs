use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};

const MAX_BYTES: usize = 16 * 1024 * 1024;

// Paths and names are always chosen locally, never supplied by the MCP caller or the design.
pub fn save(dir: &Path, data: Value) -> Result<Value> {
    let encoded = data["base64"]
        .as_str()
        .context("请更新 Bridge 后重新导出")?;
    ensure!(
        encoded.len() <= MAX_BYTES.div_ceil(3) * 4,
        "文件超过 16 MiB"
    );
    let bytes = STANDARD.decode(encoded).context("导出内容损坏")?;
    ensure!(bytes.len() <= MAX_BYTES, "文件超过 16 MiB");
    let ext = match data["format"].as_str() {
        Some("PNG") if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
        Some("JPG") if bytes.starts_with(b"\xff\xd8\xff") => "jpg",
        Some("GIF") if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") => "gif",
        Some("MP4") if bytes.get(4..8) == Some(b"ftyp") => "mp4",
        Some("WEBM") if bytes.starts_with(b"\x1a\x45\xdf\xa3") => "webm",
        Some("PDF") if bytes.starts_with(b"%PDF-") => "pdf",
        Some("SVG")
            if std::str::from_utf8(&bytes)?
                .trim_start()
                .starts_with("<svg") =>
        {
            "svg"
        }
        _ => anyhow::bail!("导出文件格式无效"),
    };
    fs::create_dir_all(dir)?;
    ensure!(dir.symlink_metadata()?.is_dir(), "导出目录无效");
    let mut nonce = [0u8; 12];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut nonce)
        .map_err(|_| anyhow::anyhow!("无法创建文件名"))?;
    let id: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
    let path = dir.join(format!("figcn-{id}.{ext}"));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&path)?;
    if let Err(err) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err(err.into());
    }
    Ok(
        json!({"path":path,"bytes":bytes.len(),"format":data["format"],"nodeId":data["nodeId"],
        "width":data["width"],"height":data["height"]}),
    )
}

pub fn save_batch(dir: &Path, mut data: Value) -> Result<Value> {
    let items = data
        .get_mut("results")
        .and_then(Value::as_array_mut)
        .context("批量导出响应无效")?;
    ensure!(items.len() <= 50, "批量导出数量无效");
    let mut failed = 0;
    for item in items {
        if item.get("error").is_none() {
            let source = item.take();
            let id = source["nodeId"].clone();
            let name = source["name"].clone();
            *item = match save(dir, source) {
                Ok(mut out) => {
                    out["name"] = name;
                    out
                }
                Err(err) => json!({"nodeId":id,"error":err.to_string()}),
            };
        }
        if item.get("error").is_some() {
            failed += 1;
        }
    }
    data["failed"] = json!(failed);
    Ok(data)
}
