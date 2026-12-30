//! Local clients may import user-staged images. Never expose arbitrary home files.
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX: usize = 16 * 1024 * 1024;
pub fn supported(tool: &str) -> bool {
    matches!(
        tool,
        "figma_import_images"
            | "figma_replace_images"
            | "figma_set_image_fill"
            | "figma_import_svg"
    )
}
pub fn describe(tool: &mut Value) {
    let name = tool["name"].as_str().unwrap_or_default().to_owned();
    if !supported(&name) {
        return;
    }
    let schema = &mut tool["inputSchema"];
    let path = json!({"type":"string","description":"仅限 ~/.figcn/imports/ 内的相对路径或绝对路径，不能和内联内容同时使用。"});
    if name == "figma_set_image_fill" || name == "figma_import_svg" {
        let field = if name == "figma_import_svg" {
            "svg"
        } else {
            "imageBase64"
        };
        schema["properties"]["filePath"] = path;
        schema["required"] = if name == "figma_import_svg" {
            json!([])
        } else {
            json!(["nodeId"])
        };
        schema["oneOf"] = json!([{"required":[field]},{"required":["filePath"]}]);
    } else {
        schema["properties"]["folder"] = json!({"type":"string","description":"相对 ~/.figcn/imports/ 的文件夹，按文件名排序，去除扩展名作为图层名。最多 50 张，总计 16 MiB。"});
        schema.as_object_mut().unwrap().remove("required");
        schema["oneOf"] = json!([{"required":["items"]},{"required":["folder"]}]);
        let item = &mut schema["properties"]["items"]["items"];
        item.as_object_mut().unwrap().remove("required");
        item["properties"]["filePath"] = path;
        item["oneOf"] = json!([{"required":["filePath"]},{"required":["imageBase64"]}]);
    }
}
fn resolve(root: &Path, value: &str) -> Result<PathBuf> {
    let path = Path::new(value);
    let relative = if path.is_absolute() {
        path.strip_prefix(root).context("路径不在导入目录")?
    } else {
        path
    };
    ensure!(
        !value.is_empty() && root.symlink_metadata()?.is_dir(),
        "请先创建 ~/.figcn/imports 目录"
    );
    let mut current = root.to_path_buf();
    for c in relative.components() {
        if c == Component::CurDir {
            continue;
        }
        ensure!(
            matches!(c, Component::Normal(_)) && !c.as_os_str().to_string_lossy().contains(':'),
            "无效路径"
        );
        current.push(c);
        ensure!(!current.symlink_metadata()?.is_symlink(), "不支持链接");
    }
    let canonical = current.canonicalize()?;
    ensure!(
        canonical.starts_with(root.canonicalize()?),
        "路径超出导入目录"
    );
    Ok(current)
}
fn ext(path: &Path) -> String {
    path.extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}
fn raster(path: &Path) -> bool {
    matches!(ext(path).as_str(), "png" | "jpg" | "jpeg" | "gif")
}
fn load(root: &Path, item: &mut Value, svg: bool, remaining: &mut usize) -> Result<()> {
    let key = if svg { "svg" } else { "imageBase64" };
    if item.get("filePath").is_none() {
        let data = item[key].as_str().context("需要图片内容或 filePath")?;
        let size = if svg {
            data.len()
        } else {
            data.split_once(',')
                .map_or(data, |(_, v)| v)
                .trim_end_matches('=')
                .len()
                * 3
                / 4
        };
        ensure!(size <= *remaining, "图片总计超过 16 MiB");
        *remaining -= size;
        return Ok(());
    }
    ensure!(item.get(key).is_none(), "文件和内联内容不能同时指定");
    let path = resolve(root, item["filePath"].as_str().context("无效 filePath")?)?;
    ensure!(
        path.is_file()
            && if svg {
                ext(&path) == "svg"
            } else {
                raster(&path)
            },
        "文件类型无效"
    );
    let mut data = Vec::new();
    fs::File::open(&path)?
        .take(*remaining as u64 + 1)
        .read_to_end(&mut data)?;
    ensure!(data.len() <= *remaining, "图片总计超过 16 MiB");
    *remaining -= data.len();
    let value = if svg {
        let source = String::from_utf8(data)?;
        ensure!(
            source.contains("<svg") && source.len() <= 4_000_000,
            "SVG 内容无效或过大"
        );
        source
    } else {
        ensure!(
            data.starts_with(b"\x89PNG\r\n\x1a\n")
                || data.starts_with(b"\xff\xd8\xff")
                || data.starts_with(b"GIF87a")
                || data.starts_with(b"GIF89a"),
            "图片内容无效"
        );
        STANDARD.encode(data)
    };
    item.as_object_mut().unwrap().remove("filePath");
    item[key] = Value::String(value);
    if item.get("name").is_none() {
        item["name"] = json!(path
            .file_stem()
            .and_then(|v| v.to_str())
            .context("无效文件名")?);
    }
    Ok(())
}
pub fn prepare(root: &Path, tool: &str, mut args: Value) -> Result<Value> {
    let mut remaining = MAX;
    if matches!(tool, "figma_import_images" | "figma_replace_images") {
        if let Some(folder) = args.get("folder") {
            ensure!(args.get("items").is_none(), "不能同时传 folder 和 items");
            let dir = resolve(root, folder.as_str().context("无效 folder")?)?;
            let mut files = Vec::new();
            for entry in dir.read_dir()? {
                let entry = entry?;
                if entry.file_type()?.is_file() && raster(&entry.path()) {
                    files.push(entry.path());
                    ensure!(files.len() <= 50, "最多 50 项");
                }
            }
            files.sort();
            let mut names = std::collections::HashSet::new();
            let mut items = Vec::new();
            for path in files {
                ensure!(
                    names.insert(path.file_stem().unwrap().to_os_string()),
                    "文件主名重复"
                );
                items.push(json!({"filePath":path.to_str().context("路径不是 UTF-8")?}));
            }
            args.as_object_mut().unwrap().remove("folder");
            args["items"] = Value::Array(items);
        }
        let items = args
            .get_mut("items")
            .and_then(Value::as_array_mut)
            .context("需要 items 或 folder")?;
        ensure!((1..=50).contains(&items.len()), "需要 1 到 50 项");
        for item in items {
            load(root, item, false, &mut remaining)?;
        }
    } else {
        load(root, &mut args, tool == "figma_import_svg", &mut remaining)?;
    }
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn staging_only() {
        let dir = std::env::temp_dir().join(format!("figcn-import-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("cn.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        let out = prepare(&dir, "figma_replace_images", json!({"folder":"."})).unwrap();
        assert_eq!(out["items"][0]["name"], "cn");
        assert!(out["items"][0].get("filePath").is_none());
        assert!(resolve(&dir, "../outside.png").is_err());
        assert!(resolve(&dir, "cn.png:stream").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("cn.png"), dir.join("link.png")).unwrap();
            assert!(resolve(&dir, "link.png").is_err());
        }
        fs::write(dir.join("bad.jpg"), b"invalid").unwrap();
        assert!(prepare(&dir, "figma_import_images", json!({"folder":"."})).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
