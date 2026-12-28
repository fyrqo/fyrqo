//! The native client behind `fetch` in compiled TS (RFC 0025): one per process, shared by every request.
//!
//! hyper's pooled client keeps idle connections per origin (`server.fetch.idlePerHost`, `idleMs`), so a call finds
//! a connection already open and its TLS handshake done; HTTP/2 is chosen by ALPN where the other side offers it,
//! so calls to that origin share connections. `connectionsPerHost` caps the calls to one origin waiting for an
//! answer: past it a call waits its turn, inside its deadline, so a slow upstream can't take every connection. A
//! turn ends when the answer's head arrives, not when the code reads its body: a code that waits for several calls
//! (`Promise.all`) before reading any never holds turns another request waits for, which would deadlock. Bodies are decoded (gzip, deflate, br) as `fetch` does, and the cap on what is read
//! counts decoded bytes. Everything else (redirects, the deadline, the checks) is `fyrqo::fetch`'s, the same on
//! every host.

#[cfg(feature = "fetch")]
use crate::outbound_names::Names;
use fyrqo::BoxFuture;
use fyrqo::fetch::{Exchange, Request};
use fyrqo::spec::FetchOptions;
#[cfg(feature = "fetch")]
use std::collections::HashMap;
#[cfg(feature = "fetch")]
use std::sync::{Arc, Mutex};

/// The process's HTTP client. Without the `fetch` feature it has none, and says so.
pub struct Client {
    /// Made on the first call: the roots, the TLS provider and the pool cost memory an app that never calls
    /// `fetch` at run time (or not yet) shouldn't pay.
    #[cfg(feature = "fetch")]
    inner: Arc<std::sync::OnceLock<Arc<native::Inner>>>,
    /// The connections of `fetchPublic`, apart from the others: those may lead anywhere.
    #[cfg(feature = "fetch")]
    public: Arc<std::sync::OnceLock<Arc<native::Inner>>>,
    #[cfg(feature = "fetch")]
    options: Option<FetchOptions>,
    /// A TLS configuration of the app's own; Mozilla's roots when none.
    #[cfg(feature = "fetch")]
    tls: Option<rustls::ClientConfig>,
}

impl Client {
    /// The client for `server.fetch`'s pool settings, trusting Mozilla's root certificates.
    pub fn new(options: Option<&FetchOptions>) -> Client {
        #[cfg(feature = "fetch")]
        {
            Client { inner: Arc::default(), public: Arc::default(), options: options.cloned(), tls: None }
        }
        #[cfg(not(feature = "fetch"))]
        {
            let _ = options;
            Client {}
        }
    }

    /// The same, with a TLS configuration of your own (a private CA, client certificates). ALPN is set here.
    #[cfg(feature = "fetch")]
    pub fn with_tls(options: Option<&FetchOptions>, tls: rustls::ClientConfig) -> Client {
        Client { inner: Arc::default(), public: Arc::default(), options: options.cloned(), tls: Some(tls) }
    }

    /// A client whose `fetchPublic` finds names this way.
    #[cfg(all(test, feature = "fetch"))]
    pub(crate) fn public_with(names: Names, tls: Option<rustls::ClientConfig>) -> Client {
        let client = Client::new(None);
        let _ = client.public.set(Arc::new(native::Inner::new(None, tls.unwrap_or_else(native::default_tls), names)));
        client
    }

    /// The pool, made on first use.
    #[cfg(feature = "fetch")]
    fn inner(&self) -> &Arc<native::Inner> {
        self.inner.get_or_init(|| {
            let tls = self.tls.clone().unwrap_or_else(native::default_tls);
            Arc::new(native::Inner::new(self.options.as_ref(), tls, Names::new(false)))
        })
    }

    /// Sends one request ([`fyrqo::Platform::fetch`]).
    pub fn send(&self, request: Request) -> BoxFuture<'static, Result<Exchange, String>> {
        #[cfg(feature = "fetch")]
        {
            native::send(self.inner().clone(), request)
        }
        #[cfg(not(feature = "fetch"))]
        {
            let _ = request;
            Box::pin(async { Err(fyrqo::fetch::NO_CLIENT.to_string()) })
        }
    }

    /// Sends one request to a public address ([`fyrqo::Platform::fetch_public`]).
    pub fn send_public(&self, request: Request) -> BoxFuture<'static, Result<Exchange, String>> {
        #[cfg(feature = "fetch")]
        {
            // `HttpConnector` asks no resolver about an address in the URL.
            if !fyrqo::fetch::may_be_public(&request.url) {
                return Box::pin(async { Err(fyrqo::fetch::REFUSED.to_string()) });
            }
            let pool = self.public.get_or_init(|| {
                let tls = self.tls.clone().unwrap_or_else(native::default_tls);
                Arc::new(native::Inner::new(self.options.as_ref(), tls, Names::new(true)))
            });
            native::send(pool.clone(), request)
        }
        #[cfg(not(feature = "fetch"))]
        {
            let _ = request;
            Box::pin(async { Err(fyrqo::fetch::NO_CLIENT.to_string()) })
        }
    }

    /// Calls in flight or waiting, by origin: none once every body is read or dropped.
    #[cfg(feature = "fetch")]
    pub fn origins(&self) -> usize {
        self.inner.get().map_or(0, |i| i.turns.lock().map_or(0, |t| t.len()))
    }
}

#[cfg(feature = "fetch")]
mod native {
    use super::{Arc, FetchOptions, HashMap, Mutex};
    use crate::outbound_body::Decoded;
    use crate::outbound_names::{Names, NotPublic};
    use bytes::Bytes;
    use fyrqo::defaults as d;
    use fyrqo::fetch::{Exchange, Request};
    use http_body_util::Full;
    use hyper_util::client::legacy::Client as Pool;
    use hyper_util::client::legacy::connect::HttpConnector;
    use hyper_util::rt::{TokioExecutor, TokioTimer};
    use std::time::Duration;
    use tokio::sync::{OwnedSemaphorePermit, Semaphore};

    type Https = hyper_rustls::HttpsConnector<HttpConnector<Names>>;

    pub(super) struct Inner {
        pool: Pool<Https, Full<Bytes>>,
        /// `None`: no limit.
        per_host: Option<usize>,
        /// Each origin's turns: an entry only while a call to it is in flight or waiting.
        pub(super) turns: Mutex<HashMap<String, Arc<Semaphore>>>,
    }

    /// TLS 1.2 and 1.3 on aws-lc-rs (the server's own provider), trusting Mozilla's roots.
    pub(super) fn default_tls() -> rustls::ClientConfig {
        let roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
        rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .expect("aws-lc-rs supports TLS 1.2 and 1.3")
            .with_root_certificates(roots)
            .with_no_client_auth()
    }

    fn setting(v: Option<u32>, default: u64) -> usize {
        v.map_or_else(|| usize::try_from(default).unwrap_or(usize::MAX), |n| usize::try_from(n).unwrap_or(usize::MAX))
    }

    impl Inner {
        pub(super) fn new(options: Option<&FetchOptions>, tls: rustls::ClientConfig, names: Names) -> Inner {
            let mut http = HttpConnector::new_with_resolver(names);
            http.enforce_http(false);
            http.set_nodelay(true);
            let https = hyper_rustls::HttpsConnectorBuilder::new()
                .with_tls_config(tls)
                .https_or_http()
                .enable_http1()
                .enable_http2()
                .wrap_connector(http);
            let idle_ms = options.and_then(|o| o.idle_ms).unwrap_or(d::FETCH_IDLE_MS);
            let pool = Pool::builder(TokioExecutor::new())
                .pool_timer(TokioTimer::new())
                .timer(TokioTimer::new())
                .pool_idle_timeout(Duration::from_millis(idle_ms))
                .pool_max_idle_per_host(setting(options.and_then(|o| o.idle_per_host), d::FETCH_IDLE_PER_HOST))
                .build(https);
            let per_host = setting(options.and_then(|o| o.connections_per_host), d::FETCH_CONNECTIONS_PER_HOST);
            let per_host = (per_host > 0).then_some(per_host.min(Semaphore::MAX_PERMITS));
            Inner { pool, per_host, turns: Mutex::new(HashMap::new()) }
        }

        fn semaphore(&self, origin: &str, per_host: usize) -> Arc<Semaphore> {
            let mut turns = self.turns.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            turns.entry(origin.to_string()).or_insert_with(|| Arc::new(Semaphore::new(per_host))).clone()
        }
    }

    /// A call's turn at its origin, given back when the answer's head arrives (or the call fails).
    struct Turn {
        inner: Arc<Inner>,
        origin: String,
        permit: Option<OwnedSemaphorePermit>,
    }

    impl Drop for Turn {
        fn drop(&mut self) {
            drop(self.permit.take());
            // The map holds the last reference once no call holds or waits for a turn: the origin leaves it.
            let mut turns = self.inner.turns.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if turns.get(&self.origin).is_some_and(|s| Arc::strong_count(s) == 1) {
                turns.remove(&self.origin);
            }
        }
    }

    pub(super) fn send(inner: Arc<Inner>, request: Request) -> fyrqo::BoxFuture<'static, Result<Exchange, String>> {
        Box::pin(async move {
            let mut turn = None;
            if let Some(per_host) = inner.per_host {
                let origin = request.url.origin().ascii_serialization();
                // The turn first, then the wait for it (dropped before the turn, which counts the semaphore's
                // holders): a call that gives up while waiting still lets the origin's entry go.
                let turn = turn.insert(Turn { inner: inner.clone(), origin, permit: None });
                let waiting = inner.semaphore(&turn.origin, per_host).acquire_owned();
                turn.permit = Some(waiting.await.map_err(|e| e.to_string())?);
            }
            let body = request.body.unwrap_or_default();
            // Fetch says so for a method that means to send something: without it some servers answer 411.
            let nothing = body.is_empty()
                && matches!(request.method, http::Method::POST | http::Method::PUT | http::Method::PATCH);
            let mut req = http::Request::builder()
                .method(request.method)
                .uri(request.url.as_str())
                .body(Full::new(body))
                .map_err(|e| e.to_string())?;
            *req.headers_mut() = request.headers;
            let headers = req.headers_mut();
            if nothing {
                headers.insert(http::header::CONTENT_LENGTH, http::HeaderValue::from_static("0"));
            }
            if !headers.contains_key(http::header::ACCEPT_ENCODING) {
                headers.insert(http::header::ACCEPT_ENCODING, http::HeaderValue::from_static(d::FETCH_ACCEPT_ENCODING));
            }
            let res = inner.pool.request(req).await.map_err(|e| describe(&e))?;
            let status_text = match res.extensions().get::<hyper::ext::ReasonPhrase>() {
                Some(r) => String::from_utf8_lossy(r.as_bytes()).into_owned(),
                None if res.version() == http::Version::HTTP_2 => String::new(),
                None => res.status().canonical_reason().unwrap_or("").to_string(),
            };
            let status = res.status().as_u16();
            let (parts, body) = res.into_parts();
            drop(turn);
            let body = Decoded::new(body, &parts.headers);
            Ok(Exchange { status, status_text, headers: parts.headers, body: Box::new(body) })
        })
    }

    /// The client's error with its causes: "client error (Connect)" alone says too little.
    fn describe(e: &hyper_util::client::legacy::Error) -> String {
        let mut out = e.to_string();
        let mut source = std::error::Error::source(e);
        while let Some(s) = source {
            if s.is::<NotPublic>() {
                return fyrqo::fetch::REFUSED.to_string();
            }
            out.push_str(": ");
            out.push_str(&s.to_string());
            source = s.source();
        }
        out
    }
}
