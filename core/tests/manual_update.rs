use std::{fs, net::TcpListener, process::Command};

#[test]
fn offline_update_reports_each_resource_and_keeps_cache() {
    let dir = std::env::temp_dir().join(format!("figcn-offline-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let lang = dir.join("zh.json");
    fs::write(&lang, b"{}").unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let upstream = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    let output = Command::new(env!("CARGO_BIN_EXE_figcn-core"))
        .args(["update-cache", "--upstream", &upstream, "--cache-dir"])
        .arg(&dir)
        .output()
        .unwrap();
    assert!(!output.status.success());
    let error = String::from_utf8_lossy(&output.stderr);
    for item in ["语言包", "增强规则", "字体词典", "插件词典", "注入字典"] {
        assert!(error.contains(&format!("{item}失败")), "{error}");
    }
    assert_eq!(fs::read(&lang).unwrap(), b"{}");
    assert!(!dir.join("manual-update").exists());
    fs::remove_file(lang).unwrap();
    fs::remove_dir(dir).unwrap();
}
