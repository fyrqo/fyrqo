//! Outbound HTTP: `fetch` in portable code (RFC 0025).
//!
//! Each host sends requests its own way ([`Platform::fetch`](crate::Platform::fetch): hyper in `fyrqo-server`,
//! `worker::Fetch` on Cloudflare). This module does the caller's side of the Fetch standard the same on every host,
//! and as the TypeScript runtime's `fetch` does it (`packages/fyrqo/src/server/outbound.ts`): the request's checks
//! and defaults, redirects (counted, each target checked against `allow`, credentials dropped on the way to another
//! origin), one deadline for the whole call, and the cap on what `text()` and `json()` read.

use crate::response::latin1;
use crate::{BoxFuture, Error, MaybeSend, Result, Value};
use bytes::Bytes;
use http::{HeaderMap, HeaderName, HeaderValue, Method};
use std::sync::{Arc, Mutex, RwLock};

mod public;
pub use public::{NO_PUBLIC_CLIENT, REFUSED, is_public, may_be_public};

/// One request for a host to send: absolute, `http` or `https`, no redirect followed, its body whole.
#[derive(Clone, Debug)]
pub struct Request {
    pub url: url::Url,
    pub method: Method,
    pub headers: HeaderMap,
    pub body: Option<Bytes>,
}

/// A host's answer: the response's head, and its body still to read.
pub struct Exchange {
    pub status: u16,
    /// The reason phrase the server sent (HTTP/1.1), empty over HTTP/2.
    pub status_text: String,
    pub headers: HeaderMap,
    pub body: Box<dyn Body>,
}

/// Why a body could not be read.
#[derive(Debug)]
pub enum BodyError {
    /// More than the limit, after decompression.
    TooLarge,
    /// The connection failed (the host's own message).
    Failed(String),
}

/// A response body a host reads when the code asks for it: whole, and no more than `limit` bytes (decoded).
pub trait Body: MaybeSend {
    fn read(self: Box<Self>, limit: usize) -> BoxFuture<'static, std::result::Result<Bytes, BodyError>>;
}

/// A body already in memory: what a host with no stream to read gives (and tests).
pub struct Full(pub Bytes);

impl Body for Full {
    fn read(self: Box<Self>, limit: usize) -> BoxFuture<'static, std::result::Result<Bytes, BodyError>> {
        let bytes = self.0;
        Box::pin(async move { if bytes.len() > limit { Err(BodyError::TooLarge) } else { Ok(bytes) } })
    }
}

/// `server.fetch`: the limits every call has, from the app's options.
#[derive(Clone, Debug, PartialEq)]
pub struct Limits {
    pub timeout_ms: u64,
    pub response_bytes: usize,
    pub redirects: u32,
    /// Hosts calls may reach; `None`: any.
    pub allow: Option<Vec<String>>,
}

impl Limits {
    /// The limits of `server.fetch`, each defaulted.
    pub fn from_options(o: Option<&crate::spec::FetchOptions>) -> Limits {
        use crate::defaults as d;
        Limits {
            timeout_ms: o.and_then(|o| o.timeout_ms).unwrap_or(d::FETCH_TIMEOUT),
            response_bytes: usize::try_from(o.and_then(|o| o.response_bytes).unwrap_or(d::FETCH_RESPONSE_BYTES))
                .unwrap_or(usize::MAX),
            redirects: o.and_then(|o| o.redirects).unwrap_or(u32::try_from(d::FETCH_REDIRECTS).unwrap_or(u32::MAX)),
            allow: o.and_then(|o| o.allow.as_ref()).map(|a| a.iter().map(|h| h.to_ascii_lowercase()).collect()),
        }
    }
}

impl Default for Limits {
    fn default() -> Limits {
        Limits::from_options(None)
    }
}

static LIMITS: RwLock<Option<Arc<Limits>>> = RwLock::new(None);

/// Sets the limits of the app this process serves (`AppBuilder::build` does, from `options.fetch`).
pub fn configure(limits: Limits) {
    if let Ok(mut l) = LIMITS.write() {
        *l = Some(Arc::new(limits));
    }
}

/// The limits [`configure`] set: the defaults before.
pub fn limits() -> Arc<Limits> {
    LIMITS.read().ok().and_then(|l| l.clone()).unwrap_or_default()
}

/// What a host without an HTTP client answers ([`Platform::fetch`](crate::Platform::fetch)'s default).
pub const NO_CLIENT: &str =
    "this host has no HTTP client (fyrqo-server's `fetch` feature, or a `Platform::fetch` of your own)";

fn type_error(message: impl Into<String>) -> Error {
    Error::Thrown { name: "TypeError", message: message.into(), cause: None }
}

/// A failed exchange: `TypeError: fetch failed`, the host's reason as its cause (as undici and Bun give it). A host
/// with no client says so in the message, which is about the build, not the network.
fn failed(cause: String, url: &url::Url) -> Error {
    if cause == REFUSED {
        return public::refused(url);
    }
    if cause == NO_PUBLIC_CLIENT {
        return type_error(format!("fetchPublic: {NO_PUBLIC_CLIENT}"));
    }
    if cause == NO_CLIENT {
        return type_error(format!("fetch: {NO_CLIENT}"));
    }
    Error::Thrown { name: "TypeError", message: "fetch failed".into(), cause: Some(cause) }
}

/// A fetch response in portable code: `ok`, `status`, `statusText`, `headers.get(name)`, and its body, read once.
pub struct Response {
    pub status: u16,
    pub status_text: String,
    pub headers: HeaderMap,
    /// The last URL of the call (after redirects).
    pub url: String,
    pub redirected: bool,
    body: Mutex<Option<Box<dyn Body>>>,
    /// When the call's time is up (the platform's clock, ms), and what to say then.
    deadline: Deadline,
    limit: usize,
    /// The host that made the call, whose clock bounds reading the body.
    platform: Arc<dyn crate::Platform>,
}

impl std::fmt::Debug for Response {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Response({} {})", self.status, self.url)
    }
}

impl Response {
    /// `res.ok`, `res.status`, `res.statusText`.
    pub fn get(&self, key: &str) -> Value {
        match key {
            "ok" => Value::Bool((200..300).contains(&self.status)),
            "status" => Value::from(self.status),
            "statusText" => Value::str(self.status_text.as_str()),
            _ => Value::Undefined,
        }
    }
}

/// One deadline for a whole call: the call's own (`timeoutMs`), or its `signal`'s when that comes first.
#[derive(Clone, Copy, Debug)]
struct Deadline {
    at: f64,
    /// The `signal`'s (`AbortSignal.timeout(ms)`): the platform's own `TimeoutError` message, not ours.
    signal: bool,
    ms: u64,
    /// The `signal` is `ctx.request.signal`: the call also ends when the request's visitor has gone.
    visitor: bool,
}

impl Deadline {
    fn error(self) -> Error {
        let message = if self.signal {
            "The operation timed out.".to_string()
        } else {
            format!("fetch: no answer within {} ms (server.fetch.timeoutMs)", self.ms)
        };
        Error::Thrown { name: "TimeoutError", message, cause: None }
    }

    /// `work`, unless the deadline comes first, or the visitor's leaving.
    async fn within<T>(self, platform: &dyn crate::Platform, work: BoxFuture<'_, T>) -> Result<T> {
        use futures_util::future::{Either, pending, select};
        let left = self.at - platform.now_ms();
        if left <= 0.0 {
            return Err(self.error());
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let sleep = platform.sleep(left.ceil() as u64);
        let gone: BoxFuture<'static, ()> = if self.visitor { platform.gone() } else { Box::pin(pending()) };
        // `work` last: a visitor who has gone already gets no call at all.
        match select(select(gone, sleep), work).await {
            Either::Right((t, _)) => Ok(t),
            Either::Left((Either::Right(_), _)) => Err(self.error()),
            Either::Left((Either::Left(_), _)) => {
                Err(Error::Thrown { name: "AbortError", message: "The operation was aborted.".into(), cause: None })
            }
        }
    }
}

/// Which of the host's clients a call goes through.
#[derive(Clone, Copy, PartialEq)]
enum To {
    Anywhere,
    /// Public addresses only (`fetchPublic`).
    Public,
}

fn platform() -> Result<Arc<dyn crate::Platform>> {
    crate::platform::current().ok_or_else(|| type_error(format!("fetch: {NO_CLIENT}")))
}

/// `await fetch(url, { method, headers, body })` in portable code; `signal_ms`: the `ms` of an
/// `AbortSignal.timeout(ms)` given as its `signal` (`undefined` for none).
pub async fn fetch(url: &Value, init: &Value, signal_ms: &Value) -> Result<Value> {
    fetch_on(platform()?, &limits(), url, init, signal_ms).await
}

/// [`fetch`] with `signal: ctx.request.signal`: the call ends with an `AbortError` when the request's visitor has
/// gone, and with the request where the host drops that.
pub async fn fetch_for(ctx: &crate::Ctx, url: &Value, init: &Value) -> Result<Value> {
    let (platform, limits) = (ctx.platform.clone(), limits());
    let deadline = Deadline { visitor: true, ..deadline(&*platform, &limits, &Value::Undefined) };
    call(platform, &limits, url, init, deadline, To::Anywhere).await
}

/// `await fetchPublic(url, { method, headers, body })` (RFC 0045 §9): [`fetch`] for an address that a visitor typed. It
/// goes to public addresses only. A name is looked up once, refused when any of its addresses is private, loopback,
/// link-local, shared or reserved, and the connection goes to an address that was checked. Each redirect is checked the
/// same way. A refusal is a `TypeError`.
pub async fn fetch_public(url: &Value, init: &Value, signal_ms: &Value) -> Result<Value> {
    fetch_public_on(platform()?, &limits(), url, init, signal_ms).await
}

/// [`fetch_public`] with `signal: ctx.request.signal`, as [`fetch_for`].
pub async fn fetch_public_for(ctx: &crate::Ctx, url: &Value, init: &Value) -> Result<Value> {
    let (platform, limits) = (ctx.platform.clone(), limits());
    let deadline = Deadline { visitor: true, ..deadline(&*platform, &limits, &Value::Undefined) };
    call(platform, &limits, url, init, deadline, To::Public).await
}

/// [`fetch_public`] through this platform, with these limits: what a host's tests call.
pub async fn fetch_public_on(
    platform: Arc<dyn crate::Platform>,
    limits: &Limits,
    url: &Value,
    init: &Value,
    signal_ms: &Value,
) -> Result<Value> {
    let deadline = deadline(&*platform, limits, signal_ms);
    call(platform, limits, url, init, deadline, To::Public).await
}

/// [`fetch`] through this platform, with these limits: what a host's tests call.
pub async fn fetch_on(
    platform: Arc<dyn crate::Platform>,
    limits: &Limits,
    url: &Value,
    init: &Value,
    signal_ms: &Value,
) -> Result<Value> {
    let deadline = deadline(&*platform, limits, signal_ms);
    call(platform, limits, url, init, deadline, To::Anywhere).await
}

async fn call(
    platform: Arc<dyn crate::Platform>,
    limits: &Limits,
    url: &Value,
    init: &Value,
    deadline: Deadline,
    to: To,
) -> Result<Value> {
    let mut request = request(url, init)?;
    if to == To::Public {
        // The server is told the name that was checked.
        request.headers.remove(http::header::HOST);
    }
    check_target(&request.url, limits)?;
    for hops in 0.. {
        let sent = request.clone();
        let exchange = match to {
            To::Anywhere => platform.fetch(sent),
            To::Public => {
                public::check(&request.url)?;
                // A bad port of the Fetch standard.
                if request.url.port() == Some(0) {
                    return Err(failed("no server listens on port 0".into(), &request.url));
                }
                platform.fetch_public(sent)
            }
        };
        let exchange = deadline.within(&*platform, exchange).await?.map_err(|cause| failed(cause, &request.url))?;
        // Nobody asked for one: it is no answer, and the connection speaks no HTTP any more.
        if exchange.status == 101 {
            return Err(failed("the server switched to another protocol (101)".into(), &request.url));
        }
        let location = exchange.headers.get(http::header::LOCATION).map(|l| address(l.as_bytes()));
        let Some(location) = location.filter(|_| matches!(exchange.status, 301 | 302 | 303 | 307 | 308)) else {
            return Ok(Value::Response(Arc::new(Response {
                status: exchange.status,
                status_text: exchange.status_text,
                headers: exchange.headers,
                url: request.url.to_string(),
                redirected: hops > 0,
                body: Mutex::new(Some(exchange.body)),
                deadline,
                limit: limits.response_bytes,
                platform: platform.clone(),
            })));
        };
        drop(exchange.body);
        if hops >= limits.redirects {
            return Err(type_error(format!(
                "fetch: more than {} redirects (server.fetch.redirects)",
                limits.redirects
            )));
        }
        request = follow(request, exchange.status, &location)?;
        check_target(&request.url, limits)?;
    }
    unreachable!("the loop returns")
}

fn deadline(platform: &dyn crate::Platform, limits: &Limits, signal_ms: &Value) -> Deadline {
    let start = platform.now_ms();
    let own = Deadline { at: start + limits.timeout_ms as f64, signal: false, ms: limits.timeout_ms, visitor: false };
    let n = signal_ms.to_number();
    if matches!(signal_ms, Value::Undefined) || !n.is_finite() || n < 0.0 || n >= limits.timeout_ms as f64 {
        return own;
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    Deadline { at: start + n, signal: true, ms: n as u64, visitor: false }
}

/// The address a redirect names: its bytes past ASCII are UTF-8.
fn address(bytes: &[u8]) -> String {
    std::str::from_utf8(bytes).map_or_else(|_| latin1(bytes), str::to_string)
}

/// The connection's own headers: the client sets them, never the call.
const CONNECTION_HEADERS: [&str; 5] = ["connection", "keep-alive", "transfer-encoding", "upgrade", "content-length"];
/// Not carried to another origin: credentials (Fetch) and what undici drops with them.
const CROSS_ORIGIN_DROPPED: [&str; 4] = ["authorization", "proxy-authorization", "cookie", "host"];
/// Dropped with a body a redirect doesn't send again (Fetch's request-body-header names).
const BODY_HEADERS: [&str; 4] = ["content-encoding", "content-language", "content-location", "content-type"];

/// The request of `fetch(url, init)`, checked as the Fetch standard checks it.
fn request(url: &Value, init: &Value) -> Result<Request> {
    let href = url.to_js_string();
    let mut url = url::Url::parse(&href).map_err(|_| type_error(format!("fetch: {href} is not a valid URL")))?;
    // Never sent, and not part of the response's URL (Fetch serializes it without).
    url.set_fragment(None);
    let method = method(&init.get("method"))?;
    let mut headers = HeaderMap::new();
    if let Value::Object(o) = init.get("headers") {
        for (name, value) in o.iter() {
            let (name, value) = crate::response::header(name, &value.to_js_string())?;
            headers.append(name, value);
        }
    }
    for h in CONNECTION_HEADERS {
        headers.remove(h);
    }
    let body = match init.get("body") {
        Value::Undefined | Value::Null => None,
        v => Some(Bytes::from(v.to_js_string())),
    };
    if body.is_some() && (method == Method::GET || method == Method::HEAD) {
        return Err(type_error(format!("fetch: a {method} request cannot have a body")));
    }
    // Fetch's type for a text body, which some platforms leave out.
    if body.is_some() && !headers.contains_key(http::header::CONTENT_TYPE) {
        headers.insert(http::header::CONTENT_TYPE, HeaderValue::from_static("text/plain;charset=UTF-8"));
    }
    if !headers.contains_key(http::header::ACCEPT) {
        headers.insert(http::header::ACCEPT, HeaderValue::from_static("*/*"));
    }
    // One `User-Agent` on every host (the TS runtime's too), unless the call sets its own.
    if !headers.contains_key(http::header::USER_AGENT) {
        headers.insert(http::header::USER_AGENT, HeaderValue::from_static(crate::defaults::FETCH_USER_AGENT));
    }
    Ok(Request { url, method, headers, body })
}

/// The method as Fetch normalizes it (the six standard ones in upper case), refusing the ones it forbids.
fn method(v: &Value) -> Result<Method> {
    if matches!(v, Value::Undefined) {
        return Ok(Method::GET);
    }
    let m = v.to_js_string();
    let upper = m.to_ascii_uppercase();
    if matches!(upper.as_str(), "CONNECT" | "TRACE" | "TRACK") {
        return Err(type_error(format!("fetch: {m} is not allowed")));
    }
    let name = if matches!(upper.as_str(), "DELETE" | "GET" | "HEAD" | "OPTIONS" | "POST" | "PUT") { upper } else { m };
    Method::from_bytes(name.as_bytes()).map_err(|_| type_error(format!("fetch: {name} is not a valid method")))
}

/// Whether `allow` lets a call reach `url`: a host, a host and port, or `*.domain` for its subdomains.
pub fn allowed_host(url: &url::Url, allow: Option<&[String]>) -> bool {
    let Some(allow) = allow else { return true };
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let with_port = url.port().map_or_else(|| host.clone(), |p| format!("{host}:{p}"));
    allow.iter().any(|a| *a == host || *a == with_port || (a.starts_with("*.") && host.ends_with(&a[1..])))
}

/// One exchange's target: http or https, a host `allow` lets through, and (Fetch) no user name or password in it.
fn check_target(url: &url::Url, limits: &Limits) -> Result<()> {
    if !url.username().is_empty() || url.password().is_some_and(|p| !p.is_empty()) {
        return Err(type_error(
            "fetch: an address cannot have a user name or a password in it: send an `authorization` header",
        ));
    }
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(type_error(format!("fetch: {}: URLs are not supported in server code", url.scheme())));
    }
    if !allowed_host(url, limits.allow.as_deref()) {
        let host = url.host_str().unwrap_or("");
        let host = url.port().map_or_else(|| host.to_string(), |p| format!("{host}:{p}"));
        return Err(type_error(format!("fetch: {host} is not in server.fetch.allow")));
    }
    Ok(())
}

/// The next request of a redirect (Fetch, HTTP-redirect fetch).
fn follow(mut request: Request, status: u16, location: &str) -> Result<Request> {
    let mut url = request
        .url
        .join(location)
        .map_err(|_| type_error(format!("fetch: the redirect to {location} is not a valid URL")))?;
    url.set_fragment(None);
    let post_to_get = matches!(status, 301 | 302) && request.method == Method::POST;
    let see_other = status == 303 && request.method != Method::GET && request.method != Method::HEAD;
    if post_to_get || see_other {
        request.method = Method::GET;
        request.body = None;
        for h in BODY_HEADERS {
            request.headers.remove(h);
        }
    }
    if url.origin() != request.url.origin() {
        for h in CROSS_ORIGIN_DROPPED {
            request.headers.remove(h);
        }
    }
    request.url = url;
    Ok(request)
}

fn response(v: &Value) -> Result<&Arc<Response>> {
    match v {
        Value::Response(r) => Ok(r),
        other => Err(type_error(format!("{} is not a fetch response", other.type_of()))),
    }
}

/// The body of a response, read once, within the call's deadline and `responseBytes`.
async fn read(res: &Value) -> Result<Bytes> {
    let res = response(res)?;
    let body = res.body.lock().ok().and_then(|mut b| b.take());
    let body = body.ok_or_else(|| type_error("fetch: the body has already been read"))?;
    match res.deadline.within(&*res.platform, body.read(res.limit)).await? {
        Ok(bytes) => Ok(bytes),
        Err(BodyError::TooLarge) => {
            Err(type_error(format!("fetch: the response is over {} bytes (server.fetch.responseBytes)", res.limit)))
        }
        Err(BodyError::Failed(cause)) => {
            Err(Error::Thrown { name: "TypeError", message: "fetch failed".into(), cause: Some(cause) })
        }
    }
}

/// `await res.text()`: the body as UTF-8 (a byte-order mark dropped, bad bytes replaced), as `Response.text()`.
pub async fn text(res: &Value) -> Result<Value> {
    Ok(Value::str(crate::body::utf8(&read(res).await?)))
}

/// `await res.json()`: the body parsed as JSON; a `SyntaxError` when it isn't.
pub async fn json(res: &Value) -> Result<Value> {
    let text = crate::body::utf8(&read(res).await?);
    crate::js::json_parse(&text)
}

/// `res.headers.get(name)`: every value of the header, joined with `, `, or `null`.
pub fn header(res: &Value, name: &Value) -> Result<Value> {
    let res = response(res)?;
    let name = name.to_js_string();
    let key = HeaderName::from_bytes(name.as_bytes())
        .map_err(|_| type_error(format!("fetch: {name} is not a valid header name")))?;
    let values: Vec<String> = res.headers.get_all(key).iter().map(|v| latin1(v.as_bytes())).collect();
    Ok(if values.is_empty() { Value::Null } else { Value::str(values.join(", ")) })
}
