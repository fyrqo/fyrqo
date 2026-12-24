//! HTTPS (`server.tls`): rustls on aws-lc-rs (post-quantum hybrid key exchange first), HTTP/2 or HTTP/1.1 chosen per
//! connection (ALPN), and the same certificate for HTTP/3 when asked for. A renewed certificate is read from disk and
//! used without a restart. Without files, a self-signed certificate (rcgen) kept in `.fyrqo/tls/`; with `clientCa`,
//! mutual TLS (RFC 0031 §4).

use crate::spec::{ClientCert, TlsOptions};
use fyrqo::defaults as d;
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::server::{ClientHello, ResolvesServerCert, WebPkiClientVerifier};
use rustls::sign::CertifiedKey;
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::{CertificateDer, PrivateKeyDer, UnixTime};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime};

/// PEM text as given (`-----BEGIN …`), or the file a path names.
fn is_pem(value: &str) -> bool {
    value.trim_start().starts_with("-----BEGIN")
}

/// The certificate chain and key as PEM text: `cert` and `key` (files or PEM).
fn pem_pair(cert: &str, key: &str) -> Result<(Vec<u8>, Vec<u8>), String> {
    let read = |value: &str, what: &str| {
        if is_pem(value) {
            Ok(value.as_bytes().to_vec())
        } else {
            // The reason only: never the value, which may be a key pasted without its PEM header (an Ed25519 key in
            // base64 is as short as a path), nor the file's text.
            std::fs::read(value).map_err(|e| {
                format!(
                    "[fyrqo] server.tls.{what}: can't read the file it names ({}): give a PEM file or the PEM text",
                    e.kind()
                )
            })
        }
    };
    Ok((read(cert, "cert")?, read(key, "key")?))
}

/// A certified key from the PEM text of a chain and its key.
fn certified(cert: &[u8], key: &[u8]) -> Result<CertifiedKey, String> {
    let certs = CertificateDer::pem_slice_iter(cert)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("[fyrqo] server.tls.cert: {}", pem_error(&e, "certificate")))?;
    if certs.is_empty() {
        return Err("[fyrqo] server.tls.cert: no certificate in the file".into());
    }
    let key = PrivateKeyDer::from_pem_slice(key)
        .map_err(|e| format!("[fyrqo] server.tls.key: {}", pem_error(&e, "private key")))?;
    let signer = rustls::crypto::aws_lc_rs::sign::any_supported_type(&key)
        .map_err(|_| "[fyrqo] server.tls.key: not a key type TLS can sign with (RSA, ECDSA or Ed25519)".to_string())?;
    let pair = CertifiedKey::new(certs, signer);
    // A renewal replaces two files, and one of them can come later or not at all. No client accepts what is signed with
    // the key of another certificate.
    if let Err(rustls::Error::InconsistentKeys(rustls::InconsistentKeys::KeyMismatch)) = pair.keys_match() {
        return Err("[fyrqo] server.tls: the certificate and the key do not belong together".into());
    }
    Ok(pair)
}

/// What is wrong with a PEM file, in words that quote none of it: a parse error can quote a line, and a
/// `cert` pointed at the key file by mistake would put the key in the logs.
fn pem_error(e: &rustls_pki_types::pem::Error, what: &str) -> String {
    match e {
        rustls_pki_types::pem::Error::Io(io) => format!("can't read the file ({})", io.kind()),
        rustls_pki_types::pem::Error::NoItemsFound => format!("no {what} in the file"),
        _ => format!("not a PEM {what}"),
    }
}

/// The folder self-signed certificates are kept in: `.fyrqo/tls/`, or under `FYRQO_WORK_DIR` (the server's `env`
/// first, then the process's).
pub fn self_signed_dir(env: &std::collections::HashMap<String, String>) -> PathBuf {
    let work = env
        .get(d::ENV_WORK_DIR)
        .cloned()
        .or_else(|| std::env::var(d::ENV_WORK_DIR).ok())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| d::WORK_DIR.into());
    Path::new(&work).join(d::TLS_SELF_SIGNED_DIR)
}

/// Writes `text` to `path` through a temporary file, so a reader never sees half of it; `mode` on Unix.
fn write_atomic(path: &Path, text: &str, mode: u32) -> std::io::Result<()> {
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&temp, text)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(mode))?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    std::fs::rename(&temp, path)
}

/// A new self-signed certificate for `names` (the first is also its common name), valid from now for `days`: ECDSA
/// P-256 with SHA-256, for TLS server authentication. (cert PEM, key PEM).
fn make_self_signed(names: &[String], days: u64) -> Result<(String, String), String> {
    let err = |e: rcgen::Error| format!("[fyrqo] server.tls: can't make a self-signed certificate ({e})");
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).map_err(err)?;
    let mut params = rcgen::CertificateParams::new(names.to_vec()).map_err(err)?;
    let mut name = rcgen::DistinguishedName::new();
    name.push(rcgen::DnType::CommonName, names.first().map_or("localhost", String::as_str));
    params.distinguished_name = name;
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
    let from = rcgen::date_time_ymd(1970, 1, 1) + Duration::from_secs(now.as_secs());
    params.not_before = from;
    params.not_after = from + Duration::from_secs(days * 86_400);
    params.is_ca = rcgen::IsCa::ExplicitNoCa;
    params.key_usages = vec![rcgen::KeyUsagePurpose::DigitalSignature];
    params.extended_key_usages = vec![rcgen::ExtendedKeyUsagePurpose::ServerAuth];
    let cert = params.self_signed(&key).map_err(err)?;
    Ok((cert.pem(), key.serialize_pem()))
}

/// The self-signed certificate for `names` in `dir`: the one kept there while it is valid, covers the same names and has
/// its key (two servers that start at once write both files), else a new one (written there, the key readable by this
/// user only). `fyrqo/serve` keeps it in the same files. (cert PEM, key PEM, whether it was made now).
pub fn self_signed_files(dir: &Path, names: &[String], days: u64) -> Result<(String, String, bool), String> {
    let (cert_path, key_path) = (dir.join("cert.pem"), dir.join("key.pem"));
    if let (Ok(cert), Ok(key)) = (std::fs::read_to_string(&cert_path), std::fs::read_to_string(&key_path))
        && let Ok(pair) = certified(cert.as_bytes(), key.as_bytes())
        && let Some((not_after, kept)) = pair.cert.first().and_then(|der| crate::x509::certificate_facts(der))
    {
        let now = fyrqo::js::iso_string(
            SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64),
        );
        let (mut a, mut b) = (kept.clone(), names.to_vec());
        a.sort();
        b.sort();
        // ISO dates in UTC compare as text; `now` has milliseconds, `notAfter` none: `…:00Z` > `…:00.000Z` holds.
        if not_after.as_str() > now.as_str() && a == b {
            return Ok((cert, key, false));
        }
    }
    let (cert, key) = make_self_signed(names, days)?;
    let failed = |e: std::io::Error| {
        format!("[fyrqo] server.tls: can't keep the self-signed certificate in {} ({e})", dir.display())
    };
    std::fs::create_dir_all(dir).map_err(failed)?;
    write_atomic(&key_path, &key, 0o600).map_err(failed)?;
    write_atomic(&cert_path, &cert, 0o644).map_err(failed)?;
    Ok((cert, key, true))
}

/// `server.tls` as the server applies it: the key and chain, the files to watch, and mutual TLS.
pub struct Material {
    key: CertifiedKey,
    /// The files, when the certificate and key came from files: watched every `reload` seconds.
    files: Option<(String, String)>,
    /// Mutual TLS: what checks a client certificate, and whether one is required.
    pub client: Option<(Arc<dyn ClientCertVerifier>, ClientCert)>,
    /// Made here (`tls: true`, or no `cert` and `key`): where it is kept.
    pub self_signed: Option<PathBuf>,
}

impl std::fmt::Debug for Material {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Material").field("files", &self.files).field("self_signed", &self.self_signed).finish()
    }
}

/// The verifier of client certificates signed by `client_ca` (a PEM file, or the PEM).
fn client_verifier(client_ca: &str) -> Result<Arc<dyn ClientCertVerifier>, String> {
    let pem = if is_pem(client_ca) {
        client_ca.as_bytes().to_vec()
    } else {
        std::fs::read(client_ca)
            .map_err(|e| format!("[fyrqo] server.tls.clientCa: can't read {client_ca} ({})", e.kind()))?
    };
    let mut roots = rustls::RootCertStore::empty();
    for cert in CertificateDer::pem_slice_iter(&pem) {
        let cert = cert.map_err(|e| format!("[fyrqo] server.tls.clientCa: {}", pem_error(&e, "certificate")))?;
        roots.add(cert).map_err(|e| format!("[fyrqo] server.tls.clientCa: {e}"))?;
    }
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider)
        .build()
        .map_err(|e| format!("[fyrqo] server.tls.clientCa: {e}"))
}

/// Reads (or makes) what `tls` names. `names`: what a self-signed certificate covers; `dir`: where it is kept.
pub fn material(tls: &TlsOptions, names: &[String], dir: &Path) -> Result<Material, String> {
    if tls.client_cert.is_some() && tls.client_ca.is_none() {
        eprintln!("[fyrqo] server.tls.clientCert has no effect without clientCa");
    }
    let client = match &tls.client_ca {
        Some(ca) => Some((client_verifier(ca)?, tls.client_cert.unwrap_or(ClientCert::Require))),
        None => None,
    };
    match (&tls.cert, &tls.key) {
        (Some(cert), Some(key)) => {
            let (c, k) = pem_pair(cert, key)?;
            let files = (!is_pem(cert) && !is_pem(key)).then(|| (cert.clone(), key.clone()));
            Ok(Material { key: certified(&c, &k)?, files, client, self_signed: None })
        }
        (None, None) => {
            let days = tls.self_signed_days.map_or(d::TLS_SELF_SIGNED_DAYS, u64::from);
            let (cert, key, _) = self_signed_files(dir, names, days)?;
            let key = certified(cert.as_bytes(), key.as_bytes())?;
            Ok(Material { key, files: None, client, self_signed: Some(dir.join("cert.pem")) })
        }
        _ => {
            Err("[fyrqo] server.tls: `cert` and `key` go together (with neither, a self-signed certificate is made)"
                .into())
        }
    }
}

/// Asks every client for a certificate and lets the handshake through without one (`clientCert: 'request'`): the
/// certificate is checked after the handshake (`peer`), and one that doesn't verify counts as none.
#[derive(Debug)]
struct Requested(Arc<dyn ClientCertVerifier>);

impl ClientCertVerifier for Requested {
    fn offer_client_auth(&self) -> bool {
        true
    }
    fn client_auth_mandatory(&self) -> bool {
        false
    }
    fn root_hint_subjects(&self) -> &[rustls::DistinguishedName] {
        self.0.root_hint_subjects()
    }
    fn verify_client_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> Result<ClientCertVerified, rustls::Error> {
        Ok(ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        self.0.verify_tls12_signature(message, cert, dss)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        self.0.verify_tls13_signature(message, cert, dss)
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.supported_verify_schemes()
    }
}

/// `ctx.tls.peer` for a finished handshake: its client certificate, when it verifies against `clientCa`.
pub fn peer(conn: &rustls::ServerConnection, verifier: &Arc<dyn ClientCertVerifier>) -> Option<fyrqo::spec::TlsPeer> {
    peer_of_chain(conn.peer_certificates()?, verifier)
}

/// `ctx.tls.peer` for the chain a client sent (its certificate first), when it verifies against `clientCa`.
pub fn peer_of_chain(
    certs: &[CertificateDer<'_>],
    verifier: &Arc<dyn ClientCertVerifier>,
) -> Option<fyrqo::spec::TlsPeer> {
    let (leaf, chain) = certs.split_first()?;
    verifier.verify_client_cert(leaf, chain, UnixTime::now()).ok()?;
    crate::x509::peer_of(leaf)
}

/// The certificate every handshake gets, swapped when the files change.
#[derive(Debug)]
pub struct Certs {
    current: RwLock<Arc<CertifiedKey>>,
    /// The files, when the certificate came from files; nothing to watch otherwise.
    files: Option<(String, String)>,
    reload: u64,
    seen: RwLock<Option<(SystemTime, SystemTime)>>,
}

impl Certs {
    /// The certificate and key `tls` names (files, or PEM text).
    pub fn new(tls: TlsOptions) -> Result<Arc<Certs>, String> {
        let dir = self_signed_dir(&std::collections::HashMap::new());
        Self::from_material(material(&tls, &crate::listen::certificate_names(&[]), &dir)?, tls.reload)
    }

    /// The certificate of `material`, checked every `reload` seconds when it came from files.
    pub fn from_material(material: Material, reload: Option<u64>) -> Result<Arc<Certs>, String> {
        let seen = RwLock::new(material.files.as_ref().and_then(Self::stamps));
        Ok(Arc::new(Certs {
            current: RwLock::new(Arc::new(material.key)),
            files: material.files,
            reload: reload.unwrap_or(d::TLS_RELOAD),
            seen,
        }))
    }

    fn stamps((cert, key): &(String, String)) -> Option<(SystemTime, SystemTime)> {
        let m = |p: &str| std::fs::metadata(p).and_then(|m| m.modified()).ok();
        Some((m(cert)?, m(key)?))
    }

    /// The leaf certificate in use (what a handshake gets now).
    pub fn current_der(&self) -> Option<CertificateDer<'static>> {
        self.current.read().ok().and_then(|c| c.cert.first().cloned())
    }

    /// Reads the files again if they changed; a file that fails to load keeps the certificate in use.
    pub fn refresh(&self) {
        let Some(files) = &self.files else { return };
        let now = Self::stamps(files);
        if now.is_none() || self.seen.read().is_ok_and(|s| *s == now) {
            return;
        }
        match pem_pair(&files.0, &files.1).and_then(|(c, k)| certified(&c, &k)) {
            Ok(key) => {
                if let Ok(mut c) = self.current.write() {
                    *c = Arc::new(key);
                }
                if let Ok(mut s) = self.seen.write() {
                    *s = now;
                }
            }
            Err(e) => eprintln!("{e} (the certificate in use stays)"),
        }
    }

    /// Checks the files every `server.tls.reload` seconds (off at `0`), on a blocking thread: file reads.
    pub fn watch(self: &Arc<Self>) {
        let every = self.reload;
        if every == 0 || self.files.is_none() {
            return;
        }
        let certs = self.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(every));
            tick.tick().await;
            loop {
                tick.tick().await;
                let c = certs.clone();
                let _ = tokio::task::spawn_blocking(move || c.refresh()).await;
            }
        });
    }
}

impl ResolvesServerCert for Certs {
    fn resolve(&self, _hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        self.current.read().ok().map(|c| c.clone())
    }
}

/// A rustls server config on aws-lc-rs with these ALPN protocols, in order of preference. With `client`, every
/// client is asked for a certificate: `require` refuses the handshake without one `clientCa` signed.
pub fn server_config(
    certs: Arc<Certs>,
    alpn: &[&[u8]],
    client: Option<&(Arc<dyn ClientCertVerifier>, ClientCert)>,
) -> Result<rustls::ServerConfig, String> {
    let builder = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("[fyrqo] TLS: {e}"))?;
    let builder = match client {
        Some((verifier, ClientCert::Require)) => builder.with_client_cert_verifier(verifier.clone()),
        Some((verifier, ClientCert::Request)) => {
            builder.with_client_cert_verifier(Arc::new(Requested(verifier.clone())))
        }
        None => builder.with_no_client_auth(),
    };
    let mut config = builder.with_cert_resolver(certs);
    config.alpn_protocols = alpn.iter().map(|p| p.to_vec()).collect();
    Ok(config)
}

/// Whether HTTP/3 runs next to TCP: only when `server.tls.http3` is `true` (RFC 0031: opt-in).
pub fn http3(tls: &TlsOptions) -> bool {
    tls.http3.unwrap_or(d::TLS_HTTP3)
}

/// The `Alt-Svc` value that tells browsers HTTP/3 is on this port, for `server.tls.altSvcMaxAge` seconds.
pub fn alt_svc(port: u16, tls: &TlsOptions) -> http::HeaderValue {
    let max_age = tls.alt_svc_max_age.unwrap_or(d::ALT_SVC_MAX_AGE);
    http::HeaderValue::from_str(&format!("h3=\":{port}\"; ma={max_age}"))
        .unwrap_or_else(|_| http::HeaderValue::from_static("clear"))
}
