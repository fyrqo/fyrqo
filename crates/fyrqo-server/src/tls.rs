//! HTTPS (`server.tls`): rustls on aws-lc-rs (post-quantum hybrid key exchange first), HTTP/2 or HTTP/1.1 chosen per connection (ALPN), and the same
//! certificate for HTTP/3. A renewed certificate is read from disk and used without a restart.

use crate::spec::TlsOptions;
use fyrqo::defaults as d;
use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::{CertificateDer, PrivateKeyDer};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime};

/// The certificate and key from their PEM files.
fn load(tls: &TlsOptions) -> Result<CertifiedKey, String> {
    let certs = CertificateDer::pem_file_iter(&tls.cert)
        .and_then(|it| it.collect::<Result<Vec<_>, _>>())
        .map_err(|e| format!("[fyrqo] server.tls.cert: {}", pem_error(&e, "certificate")))?;
    if certs.is_empty() {
        return Err("[fyrqo] server.tls.cert: no certificate in the file".into());
    }
    let key = PrivateKeyDer::from_pem_file(&tls.key)
        .map_err(|e| format!("[fyrqo] server.tls.key: {}", pem_error(&e, "private key")))?;
    let signer = rustls::crypto::aws_lc_rs::sign::any_supported_type(&key)
        .map_err(|_| "[fyrqo] server.tls.key: not a key type TLS can sign with (RSA, ECDSA or Ed25519)".to_string())?;
    Ok(CertifiedKey::new(certs, signer))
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

/// The certificate every handshake gets, swapped when the files change.
#[derive(Debug)]
pub struct Certs {
    current: RwLock<Arc<CertifiedKey>>,
    tls: TlsOptions,
    seen: RwLock<Option<(SystemTime, SystemTime)>>,
}

impl Certs {
    pub fn new(tls: TlsOptions) -> Result<Arc<Certs>, String> {
        let key = load(&tls)?;
        let seen = RwLock::new(Self::stamps(&tls));
        Ok(Arc::new(Certs { current: RwLock::new(Arc::new(key)), tls, seen }))
    }

    fn stamps(tls: &TlsOptions) -> Option<(SystemTime, SystemTime)> {
        let m = |p: &str| std::fs::metadata(p).and_then(|m| m.modified()).ok();
        Some((m(&tls.cert)?, m(&tls.key)?))
    }

    /// The leaf certificate in use (what a handshake gets now).
    pub fn current_der(&self) -> Option<CertificateDer<'static>> {
        self.current.read().ok().and_then(|c| c.cert.first().cloned())
    }

    /// Reads the files again if they changed; a file that fails to load keeps the certificate in use.
    pub fn refresh(&self) {
        let now = Self::stamps(&self.tls);
        if now.is_none() || self.seen.read().is_ok_and(|s| *s == now) {
            return;
        }
        match load(&self.tls) {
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
        let every = self.tls.reload.unwrap_or(d::TLS_RELOAD);
        if every == 0 {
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

/// A rustls server config on aws-lc-rs with these ALPN protocols, in order of preference.
pub fn server_config(certs: Arc<Certs>, alpn: &[&[u8]]) -> Result<rustls::ServerConfig, String> {
    let mut config =
        rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("[fyrqo] TLS: {e}"))?
            .with_no_client_auth()
            .with_cert_resolver(certs);
    config.alpn_protocols = alpn.iter().map(|p| p.to_vec()).collect();
    Ok(config)
}

/// Whether HTTP/3 runs next to TCP: on unless `server.tls.http3` is `false`.
pub fn http3(tls: &TlsOptions) -> bool {
    tls.http3.unwrap_or(d::TLS_HTTP3)
}

/// The `Alt-Svc` value that tells browsers HTTP/3 is on this port.
pub fn alt_svc(port: u16) -> http::HeaderValue {
    http::HeaderValue::from_str(&format!("h3=\":{port}\"; ma={}", d::ALT_SVC_MAX_AGE))
        .unwrap_or_else(|_| http::HeaderValue::from_static("clear"))
}
