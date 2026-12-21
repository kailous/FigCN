use anyhow::{Context, Result};
use dashmap::DashMap;
use rcgen::{
    BasicConstraints, Certificate, CertificateParams, DistinguishedName, DnType,
    ExtendedKeyUsagePurpose, IsCa, KeyPair, KeyUsagePurpose,
};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use std::fs;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use time::{Duration, OffsetDateTime};

pub struct CaAuthority {
    ca_cert: Certificate,
    ca_der: CertificateDer<'static>,
    ca_key: KeyPair,
    pub cert_path: PathBuf,
    leaf_cache: DashMap<String, Arc<rustls::ServerConfig>>,
}

fn build_ca_params() -> CertificateParams {
    let mut params = CertificateParams::default();
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, "FigCN Local CA");
    dn.push(DnType::OrganizationName, "FigCN");
    params.distinguished_name = dn;
    params.key_usages = vec![
        KeyUsagePurpose::KeyCertSign,
        KeyUsagePurpose::CrlSign,
        KeyUsagePurpose::DigitalSignature,
    ];
    let now = OffsetDateTime::now_utc();
    params.not_before = now - Duration::days(1);
    params.not_after = now + Duration::days(3650);
    params
}

impl CaAuthority {
    pub fn load_or_create(ca_dir: &Path) -> Result<Self> {
        fs::create_dir_all(ca_dir).context("创建 CA 目录失败")?;
        let cert_path = ca_dir.join("figcn-ca.cer");
        let key_path = ca_dir.join("figcn-ca-key.pem");

        if cert_path.exists() && key_path.exists() {
            let cert_pem = fs::read_to_string(&cert_path).context("读取 CA 证书失败")?;
            let key_pem = fs::read_to_string(&key_path).context("读取 CA 私钥失败")?;
            let ca_key = KeyPair::from_pem(&key_pem).context("解析 CA 私钥失败")?;

            let mut reader = BufReader::new(cert_pem.as_bytes());
            let certs: Vec<CertificateDer<'static>> =
                rustls_pemfile::certs(&mut reader).collect::<Result<_, _>>()?;
            let ca_der = certs
                .into_iter()
                .next()
                .context("CA 证书文件为空")?;

            let ca_params = build_ca_params();
            let ca_cert = ca_params.self_signed(&ca_key).context("重建 CA 签发器失败")?;

            return Ok(Self {
                ca_cert,
                ca_der,
                ca_key,
                cert_path,
                leaf_cache: DashMap::new(),
            });
        }

        let ca_params = build_ca_params();
        let ca_key = KeyPair::generate().context("生成 CA 私钥失败")?;
        let ca_cert = ca_params.self_signed(&ca_key).context("自签名 CA 证书失败")?;
        let ca_der = CertificateDer::from(ca_cert.der().to_vec());

        fs::write(&cert_path, ca_cert.pem()).context("写入 CA 证书失败")?;
        fs::write(&key_path, ca_key.serialize_pem()).context("写入 CA 私钥失败")?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
        }

        Ok(Self {
            ca_cert,
            ca_der,
            ca_key,
            cert_path,
            leaf_cache: DashMap::new(),
        })
    }

    pub fn server_config_for(&self, host: &str) -> Result<Arc<rustls::ServerConfig>> {
        if let Some(cached) = self.leaf_cache.get(host) {
            return Ok(Arc::clone(cached.value()));
        }

        let mut params = CertificateParams::new(vec![host.to_string()])
            .context("创建叶证书参数失败")?;
        let mut dn = DistinguishedName::new();
        dn.push(DnType::CommonName, host);
        params.distinguished_name = dn;
        params.key_usages = vec![
            KeyUsagePurpose::DigitalSignature,
            KeyUsagePurpose::KeyEncipherment,
        ];
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        let now = OffsetDateTime::now_utc();
        params.not_before = now - Duration::days(1);
        params.not_after = now + Duration::days(365);

        let leaf_key = KeyPair::generate().context("生成叶证书私钥失败")?;
        let leaf_cert = params
            .signed_by(&leaf_key, &self.ca_cert, &self.ca_key)
            .context("签发叶证书失败")?;

        let cert_chain = vec![
            CertificateDer::from(leaf_cert.der().to_vec()),
            self.ca_der.clone(),
        ];
        let key_der = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(leaf_key.serialize_der()));

        let mut cfg = rustls::ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(cert_chain, key_der)
            .context("构建 TLS ServerConfig 失败")?;
        cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];

        let arc_cfg = Arc::new(cfg);
        self.leaf_cache.insert(host.to_string(), Arc::clone(&arc_cfg));
        Ok(arc_cfg)
    }
}
