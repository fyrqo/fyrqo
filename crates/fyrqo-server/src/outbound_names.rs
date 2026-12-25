//! How the native `fetch` client finds the addresses of a name. For `fetchPublic` (RFC 0045 §9) the check is here,
//! between the one lookup and the connection: hyper connects to the addresses this gives and asks nobody again.

use fyrqo::BoxFuture;
use hyper_util::client::legacy::connect::dns::{GaiResolver, Name};
use std::net::SocketAddr;
use std::task::{Context, Poll};

type Failure = Box<dyn std::error::Error + Send + Sync>;

/// A name has an address that is not public.
#[derive(Debug)]
pub(crate) struct NotPublic;

impl std::fmt::Display for NotPublic {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(fyrqo::fetch::REFUSED)
    }
}

impl std::error::Error for NotPublic {}

/// The system's resolver, as it is or for public addresses only.
#[derive(Clone)]
pub(crate) struct Names {
    system: GaiResolver,
    public: bool,
    /// What the tests have in place of the system's answer, and where their server is.
    #[cfg(test)]
    pub(crate) stand_in: Option<tests::StandIn>,
}

impl Names {
    pub(crate) fn new(public: bool) -> Names {
        Names {
            system: GaiResolver::new(),
            public,
            #[cfg(test)]
            stand_in: None,
        }
    }
}

/// The addresses, unless one of them is not public: a name that leads to both kinds is no name to trust.
fn checked(found: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, Failure> {
    if found.is_empty() || !found.iter().all(|a| fyrqo::fetch::is_public(a.ip())) {
        return Err(NotPublic.into());
    }
    Ok(found)
}

impl tower_service::Service<Name> for Names {
    type Response = std::vec::IntoIter<SocketAddr>;
    type Error = Failure;
    type Future = BoxFuture<'static, Result<Self::Response, Failure>>;

    fn poll_ready(&mut self, _cx: &mut Context<'_>) -> Poll<Result<(), Failure>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, name: Name) -> Self::Future {
        let (mut system, public) = (self.system.clone(), self.public);
        #[cfg(test)]
        if let Some((answer, server)) = self.stand_in.clone() {
            return Box::pin(async move {
                let found = answer(name.as_str()).into_iter().map(|ip| SocketAddr::new(ip, 0)).collect();
                let found = if public { checked(found)? } else { found };
                Ok(found.into_iter().map(|_| server).collect::<Vec<_>>().into_iter())
            });
        }
        Box::pin(async move {
            let found = tower_service::Service::call(&mut system, name).await?.collect();
            Ok(if public { checked(found)? } else { found }.into_iter())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::Names;
    use crate::ServerPlatform;
    use crate::outbound::Client;
    use fyrqo::fetch::{Limits, fetch_public_on};
    use fyrqo::{Platform, Value};
    use std::collections::HashMap;
    use std::net::{IpAddr, SocketAddr};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    pub(crate) type StandIn = (Arc<dyn Fn(&str) -> Vec<IpAddr> + Send + Sync>, SocketAddr);
    type Lines = Arc<Mutex<Vec<String>>>;

    /// A server that answers each connection once, and keeps the first line and `Host` of what it was sent.
    async fn server(seen: Lines) -> SocketAddr {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let seen = seen.clone();
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    while !head.ends_with(b"\r\n\r\n") {
                        let Ok(byte) = stream.read_u8().await else { return };
                        head.push(byte);
                    }
                    let head = String::from_utf8(head).unwrap();
                    let path = head.split(' ').nth(1).unwrap().to_string();
                    let host = head.lines().find_map(|l| l.strip_prefix("host: ")).unwrap_or("none").to_string();
                    let secret = if head.contains("authorization: ") { " with a secret" } else { "" };
                    seen.lock().unwrap().push(format!("{host}{path}{secret}"));
                    if path.starts_with("/switch") {
                        let headers = if path == "/switch" { "connection: upgrade\r\nupgrade: x\r\n" } else { "" };
                        let head = format!("HTTP/1.1 101 Switching Protocols\r\n{headers}\r\n");
                        stream.write_all(head.as_bytes()).await.unwrap();
                        // Open until the client ends it.
                        let _ = stream.read_u8().await;
                        seen.lock().unwrap().push("closed".into());
                        return;
                    }
                    let answer = path.strip_prefix("/to?").map_or_else(
                        || "HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok".to_string(),
                        |to| {
                            format!(
                                "HTTP/1.1 302 Found\r\nlocation: {to}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                            )
                        },
                    );
                    stream.write_all(answer.as_bytes()).await.unwrap();
                });
            }
        });
        at
    }

    struct Net {
        platform: Arc<dyn Platform>,
        at: SocketAddr,
        /// The requests the server got, and the names that were looked up.
        seen: Lines,
        asked: Lines,
    }

    /// A platform whose names are these, and whose public addresses are all the one server on this machine.
    async fn net() -> Net {
        let (seen, asked) = (Lines::default(), Lines::default());
        let at = server(seen.clone()).await;
        let mut names = Names::new(true);
        let list = asked.clone();
        names.stand_in = Some((
            Arc::new(move |name| {
                let mut asked = list.lock().unwrap();
                asked.push(name.to_string());
                let turned = asked.iter().filter(|n| *n == name).count() > 1;
                let found: &[&str] = match name {
                    "example.test" | "other.test" => &["93.184.216.34"],
                    "mixed.test" => &["93.184.216.34", "10.0.0.1"],
                    "private.test" => &["192.168.1.1"],
                    "mapped.test" => &["::ffff:127.0.0.1"],
                    // Public when it is asked for the first time, and this machine from then on.
                    "turns.test" if turned => &["127.0.0.1"],
                    "turns.test" => &["93.184.216.34"],
                    _ => &[],
                };
                found.iter().map(|ip| ip.parse().unwrap()).collect()
            }),
            at,
        ));
        let client = Arc::new(Client::public_with(names, None));
        let tasks = tokio_util::task::TaskTracker::new();
        let platform = ServerPlatform::background(Arc::new(HashMap::new()), tasks, client);
        Net { platform: Arc::new(platform), at, seen, asked }
    }

    impl Net {
        async fn get(&self, url: &str) -> Result<String, String> {
            self.seen.lock().unwrap().clear();
            self.asked.lock().unwrap().clear();
            let headers = Value::object(vec![("authorization", Value::str("Bearer t")), ("host", Value::str("inner"))]);
            let init = Value::object(vec![("headers", headers)]);
            let (limits, url) = (Limits::default(), Value::str(url));
            let sent = fetch_public_on(self.platform.clone(), &limits, &url, &init, &Value::Undefined);
            let res = sent.await.map_err(|e| e.to_string())?;
            Ok(fyrqo::fetch::text(&res).await.map_err(|e| e.to_string())?.to_js_string())
        }
        fn seen(&self) -> Vec<String> {
            self.seen.lock().unwrap().clone()
        }
        fn asked(&self) -> Vec<String> {
            self.asked.lock().unwrap().clone()
        }
    }

    fn refused(host: &str) -> Result<String, String> {
        Err(format!("TypeError: fetchPublic: {host} does not lead to a public address"))
    }

    // The TypeScript server's cases: `packages/fyrqo/test/server/fetch-public.test.ts`.
    #[tokio::test]
    async fn a_public_name_is_looked_up_once_and_told_to_the_server() {
        let net = net().await;
        // A port in the URL is where hyper connects, so it is the server's here.
        let at = format!("example.test:{}/a", net.at.port());
        assert_eq!(net.get(&format!("http://{at}")).await, Ok("ok".into()));
        assert_eq!(net.seen(), [format!("{at} with a secret")]);
        assert_eq!(net.asked(), ["example.test"]);
        assert_eq!(net.get("http://turns.test/").await, Ok("ok".into()));
        assert_eq!(net.asked(), ["turns.test"]);
    }

    #[tokio::test]
    async fn one_address_that_is_not_public_spoils_the_name() {
        let net = net().await;
        for name in ["mixed.test", "private.test", "mapped.test", "none.test"] {
            assert_eq!(net.get(&format!("http://{name}/")).await, refused(name));
            assert_eq!(net.asked(), [name]);
            assert!(net.seen().is_empty());
        }
        for (url, host) in [
            ("http://127.1/", "127.0.0.1"),
            ("https://[::1]:8443/", "[::1]"),
            ("http://localhost/", "localhost"),
            ("http://169.254.169.254/latest/", "169.254.169.254"),
        ] {
            assert_eq!(net.get(url).await, refused(host));
            assert!(net.asked().is_empty());
        }
    }

    #[tokio::test]
    async fn each_redirect_is_checked_and_credentials_stay_with_their_origin() {
        let net = net().await;
        assert_eq!(net.get("http://example.test/to?http://other.test/").await, Ok("ok".into()));
        assert_eq!(
            net.seen(),
            ["example.test/to?http://other.test/ with a secret".to_string(), "other.test/".to_string()]
        );
        assert_eq!(net.get("http://example.test/to?http://10.0.0.1/").await, refused("10.0.0.1"));
        assert_eq!(net.get("http://example.test/to?http://private.test/").await, refused("private.test"));
        assert_eq!(net.get("http://turns.test/to?http://turns.test/").await, refused("turns.test"));
        assert_eq!(net.asked(), ["turns.test", "turns.test"]);
        assert_eq!(net.seen().len(), 1);
        let endless = net.get("http://example.test/to?/to?/to?/to?/to?/to?/to?/to?/to?/to").await;
        assert_eq!(endless, Err("TypeError: fetch: more than 5 redirects (server.fetch.redirects)".into()));
    }

    #[tokio::test]
    async fn a_switch_of_protocols_is_no_answer() {
        // With the headers of a switch, and without.
        for path in ["/switch", "/switch-bare"] {
            let net = net().await;
            assert_eq!(net.get(&format!("http://example.test{path}")).await, Err("TypeError: fetch failed".into()));
            for _ in 0..100 {
                if net.seen().len() > 1 {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            assert_eq!(net.seen(), [format!("example.test{path} with a secret"), "closed".into()]);
        }
    }

    #[tokio::test]
    async fn nobody_is_asked_for_port_0() {
        let net = net().await;
        for url in ["http://example.test:0/", "https://example.test:0/"] {
            assert_eq!(net.get(url).await, Err("TypeError: fetch failed".into()));
            assert!(net.asked().is_empty() && net.seen().is_empty());
        }
        assert_eq!(
            net.get("http://example.test/to?http://example.test:0/").await,
            Err("TypeError: fetch failed".into())
        );
        assert_eq!(net.asked(), ["example.test"]);
    }

    #[tokio::test]
    async fn a_client_refuses_an_address_that_nobody_checked_before() {
        let url = "http://127.0.0.1:1/".parse().unwrap();
        let request =
            fyrqo::fetch::Request { url, method: http::Method::GET, headers: http::HeaderMap::new(), body: None };
        assert_eq!(Client::new(None).send_public(request).await.err(), Some(fyrqo::fetch::REFUSED.to_string()));
    }

    /// The certificate has to be for the name in the URL, whatever address that led to.
    #[cfg(feature = "tls")]
    #[tokio::test]
    async fn tls_is_for_the_name_of_the_url() {
        let made = rcgen::generate_simple_self_signed(vec!["example.test".to_string()]).unwrap();
        let der = made.cert.der().clone();
        let key = rustls::pki_types::PrivateKeyDer::try_from(made.signing_key.serialize_der()).unwrap();
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let config = rustls::ServerConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![der.clone()], key)
            .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = listener.local_addr().unwrap();
        let told = Lines::default();
        let list = told.clone();
        tokio::spawn(async move {
            let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
            while let Ok((stream, _)) = listener.accept().await {
                let Ok(mut stream) = acceptor.accept(stream).await else { continue };
                list.lock().unwrap().push(stream.get_ref().1.server_name().unwrap_or("none").to_string());
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    head.push(stream.read_u8().await.unwrap());
                }
                stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok").await.unwrap();
            }
        });
        let mut roots = rustls::RootCertStore::empty();
        roots.add(der).unwrap();
        let tls = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let mut names = Names::new(true);
        names.stand_in = Some((Arc::new(|_| vec!["93.184.216.34".parse().unwrap()]), at));
        let client = Arc::new(Client::public_with(names, Some(tls)));
        let tasks = tokio_util::task::TaskTracker::new();
        let platform = Arc::new(ServerPlatform::background(Arc::new(HashMap::new()), tasks, client));
        let net = Net { platform, at, seen: Lines::default(), asked: Lines::default() };
        assert_eq!(net.get("https://example.test/").await, Ok("ok".into()));
        assert_eq!(*told.lock().unwrap(), ["example.test"]);
        // The dot at the end of a full name is no part of it for TLS.
        assert_eq!(net.get("https://example.test./").await, Ok("ok".into()));
        assert_eq!(told.lock().unwrap().last().map(String::as_str), Some("example.test"));
        let other = net.get("https://other.test/").await.unwrap_err();
        assert!(other.starts_with("TypeError: fetch failed"), "{other}");
    }
}
