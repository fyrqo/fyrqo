//! Response helpers: `json()`, `html()`, `text()`, `redirect()`.

use crate::{Body, Error, Response, Result};
use http::{HeaderName, HeaderValue, StatusCode, header};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};

/// Marks a response whose whole body the handler holds, so it can tag it with an ETag.
#[derive(Clone, Copy, Debug)]
pub struct Buffered;

/// Whether anything in this process asks for [`Buffered`]: an app that tags its answers, or a server that a Rust endpoint
/// answers to. An answer is marked for them alone.
static MARKED: AtomicBool = AtomicBool::new(false);

/// From now on whole answers are marked as [`Buffered`].
pub(crate) fn mark_whole() {
    if !MARKED.load(Relaxed) {
        MARKED.store(true, Relaxed);
    }
}

fn build(status: u16, content_type: &'static str, body: String) -> Response {
    let mut r = http::Response::new(Body::from(body));
    *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    if MARKED.load(Relaxed) {
        r.extensions_mut().insert(Buffered);
    }
    r
}

/// Statuses whose response has no body (101, 204, 205, 304).
#[doc(hidden)]
pub fn null_body_status(status: StatusCode) -> bool {
    matches!(status.as_u16(), 101 | 204 | 205 | 304)
}

const JSON: &str = "application/json; charset=utf-8";
/// The type `new Response('text')` has.
pub(crate) const TEXT: &str = "text/plain;charset=UTF-8";

/// A JSON response (`application/json; charset=utf-8`), serialized like `JSON.stringify`.
pub fn json<T: serde::Serialize + ?Sized>(data: &T) -> Response {
    json_status(data, 200)
}

pub fn json_status<T: serde::Serialize + ?Sized>(data: &T, status: u16) -> Response {
    build(status, JSON, crate::js::stringify(data))
}

/// `json(data)` in compiled code. `text`: what `JSON.stringify(data)` gives, which is nothing for `undefined`.
pub(crate) fn json_text(text: Option<String>) -> Response {
    if let Some(text) = text {
        return build(200, JSON, text);
    }
    let mut none = empty(200);
    none.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(JSON));
    none
}

/// An HTML response.
pub fn html(body: impl Into<String>, status: u16) -> Response {
    build(status, "text/html; charset=utf-8", body.into())
}

/// A plain text response.
pub fn text(body: impl Into<String>, status: u16) -> Response {
    let mut r = http::Response::new(Body::from(body.into()));
    *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(TEXT));
    r
}

/// The 413 of a body over the route's `bodyLimit`, and the connection closed (the rest of the body is not read).
pub fn payload_too_large() -> Response {
    let mut r = crate::schema::error_json(413, "Payload Too Large");
    r.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
    r
}

/// An empty response with a status.
pub fn empty(status: u16) -> Response {
    let mut r = http::Response::new(Body::Empty);
    *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::NO_CONTENT);
    r
}

/// `headers.set(name, value)`, checked as Fetch checks it. The spaces and line ends around the value go. An address
/// (`Location`) has its characters outside ASCII escaped, as every URL has.
///
/// # Errors
/// A `TypeError` for a name or a value that no header can have.
pub(crate) fn header(name: &str, value: &str) -> Result<(HeaderName, HeaderValue)> {
    let refused = |message: String| Error::Thrown { name: "TypeError", message, cause: None };
    let key = HeaderName::try_from(name).map_err(|_| refused(format!("{name:?} is not a valid header name")))?;
    let trimmed = value.trim_matches([' ', '\t', '\n', '\r']);
    let value = if key == header::LOCATION { header_value(&escaped(trimmed)) } else { header_value(trimmed) };
    let value = value.ok_or_else(|| {
        let held = |c: &char| matches!(c, '\t' | ' '..='~' | '\u{80}'..='\u{ff}');
        let other = trimmed.chars().find(|c| !held(c)).unwrap_or_default();
        refused(format!("The value of the header {key} has a character that no header can hold: {other:?}"))
    })?;
    Ok((key, value))
}

/// An address with its characters outside ASCII escaped.
fn escaped(address: &str) -> String {
    use std::fmt::Write;
    address.bytes().fold(String::with_capacity(address.len()), |mut out, b| {
        if b.is_ascii() {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
        out
    })
}

/// Text as a header holds it: each character is a byte (Fetch's isomorphic encode), as [`latin1`] reads it. `None` with
/// a character that no header can hold.
pub(crate) fn header_value(value: &str) -> Option<HeaderValue> {
    if value.is_ascii() {
        return HeaderValue::from_str(value).ok();
    }
    let bytes = value.chars().map(|ch| u8::try_from(ch).ok()).collect::<Option<Vec<_>>>()?;
    HeaderValue::from_bytes(&bytes).ok()
}

/// Bytes as a JavaScript ByteString holds them, each a character (Fetch's isomorphic decode). [`header_value`] gives a
/// header's bytes back.
pub(crate) fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}

/// A redirect response. An address with a line break is a 500 and a line in the log; [`try_redirect`] gives the error.
pub fn redirect(location: &str, status: u16) -> Response {
    try_redirect(location, status).unwrap_or_else(|e| {
        eprintln!("[fyrqo] redirect: {e}");
        text("Something went wrong", 500)
    })
}

/// A redirect response, as `redirect(location, status)` in TypeScript makes it.
///
/// # Errors
/// A `TypeError` for an address that no header can hold: one with a line break.
pub fn try_redirect(location: &str, status: u16) -> Result<Response> {
    let mut r = empty(status);
    let (name, value) = header("location", location)?;
    r.headers_mut().insert(name, value);
    Ok(r)
}

/// An opaque-cursor page. Only the query changes. A client may treat the cursor as untrusted data.
pub fn paginate(ctx: &crate::Ctx, options: &crate::Value) -> Result<Response> {
    use crate::{Value, url};
    let cursor = options.get("cursor");
    let items = options.get("items");
    let limit = options.get("limit").to_number();
    if !matches!(&items,Value::Array(values) if (values.len() as f64)<=limit)
        || limit.fract() != 0.
        || !(1.0..=9_007_199_254_740_991.0).contains(&limit)
    {
        return Err(Error::Other("Provide a positive page limit and at most that many items".into()));
    }
    let mut response = json(&Value::object([("items", items), ("next", cursor.clone())]));
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    if let Some(next) = cursor.as_str() {
        let mut fields = ctx.url.pairs();
        url::set_param(&mut fields, "cursor", next);
        url::set_param(&mut fields, "limit", &options.get("limit").to_js_string());
        let path = ctx.url.pathname.trim_start_matches('/');
        if let Ok(link) = HeaderValue::from_str(&format!("</{path}?{}>; rel=\"next\"", url::search_params(&fields))) {
            response.headers_mut().insert(header::LINK, link);
        }
    }
    Ok(response)
}

/// A JSON event stream over a portable iterable. Each event is encoded only when the host polls its body.
pub fn stream(events: &crate::Value) -> Result<Response> {
    let crate::Value::Array(values) = crate::js::iterable(events)? else {
        return Err(Error::Other("Expected events".into()));
    };
    let stream = futures_util::stream::iter((0..values.len()).map(move |i| {
        values[i]
            .to_json()
            .map(|v| bytes::Bytes::from(format!("data: {v}\n\n")))
            .ok_or_else(|| "SSE events must be JSON values".into())
    }));
    let mut response = http::Response::new(Body::stream(stream));
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/event-stream; charset=utf-8"));
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache, no-transform"));
    Ok(response)
}

/// Whether a request with this method may change something (all but the safe ones, RFC 9110 §9.2.1).
pub(crate) fn changes(method: &http::Method) -> bool {
    use http::Method;
    matches!(*method, Method::POST | Method::PUT | Method::PATCH | Method::DELETE)
}

/// The answer to a change lets go of the pages the browser made ahead: they show what was there before it. An app's
/// own `Clear-Site-Data` stays.
pub(crate) fn clear_pages_ahead(method: &http::Method, response: &mut Response) {
    if changes(method) && response.status().as_u16() < 400 {
        let value = HeaderValue::from_static(crate::defaults::CLEAR_PAGES_AHEAD);
        response.headers_mut().append("clear-site-data", value);
    }
}

/// Whether the client router sent a form with this request, or a form's answer led here: a redirect after a post is
/// asked for with `GET`, and with the key that only forms have.
fn of_form(method: &http::Method, headers: &http::HeaderMap) -> bool {
    method == http::Method::POST || headers.contains_key("idempotency-key")
}

/// What the client router has to be told, as its `fetch` follows a redirect without a word: a form that leads to another
/// origin, which only a document can follow without CORS, and (`session`) that the visitor's session ended or another
/// one began. The router then lets the document go to where the answer leads. (Not after a `307` or `308` to a form:
/// that one is sent again there.) `origin`: the request's. Gives whether the answer is for the router alone now.
pub(crate) fn navigation_redirect(
    method: &http::Method,
    headers: &http::HeaderMap,
    origin: &str,
    session: bool,
    response: &mut Response,
) -> bool {
    let name = crate::defaults::NAV_HEADER;
    // The service worker of `pwa` listens for it as well, whoever asks.
    if session {
        response.headers_mut().insert(name, HeaderValue::from_static("session"));
    }
    if !headers.get(name).is_some_and(|v| v == "1") {
        return false;
    }
    let status = response.status().as_u16();
    if !(matches!(status, 301..=303) || matches!(status, 307 | 308) && !changes(method)) {
        return false;
    }
    let Some(raw) = response.headers().get(header::LOCATION).and_then(|v| v.to_str().ok()) else { return false };
    let target = if raw.starts_with("//") {
        format!("{}:{raw}", origin.split(':').next().unwrap_or("https"))
    } else {
        raw.to_string()
    };
    let leaves = match crate::Url::parse(&target) {
        Some(to) => {
            matches!(to.protocol.as_str(), "http:" | "https:")
                && (session || (of_form(method, headers) && to.origin() != origin))
        }
        // A path of the app.
        None => session,
    };
    let Some(location) = HeaderValue::from_str(&target).ok().filter(|_| leaves) else { return false };
    *response.status_mut() = StatusCode::NO_CONTENT;
    *response.body_mut() = Body::Empty;
    let h = response.headers_mut();
    h.remove(header::CONTENT_LENGTH);
    h.insert(header::LOCATION, location);
    if !session {
        h.insert(name, HeaderValue::from_static("redirect"));
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    true
}

#[cfg(test)]
mod navigation {
    use super::*;
    fn router() -> http::HeaderMap {
        let mut h = http::HeaderMap::new();
        h.insert(crate::defaults::NAV_HEADER, HeaderValue::from_static("1"));
        h
    }
    #[test]
    fn only_external_navigation_posts_are_handed_to_the_document() {
        for (url, code) in [("/ok", 303), ("https://one.test/done", 303), ("https://two.test/checkout", 204)] {
            let mut response = redirect(url, 303);
            navigation_redirect(&http::Method::POST, &router(), "https://one.test", false, &mut response);
            assert_eq!(response.status().as_u16(), code);
            assert_eq!(response.headers()["location"], url);
        }
        // A form's answer that led to a `GET` of the app, which leaves it: with the form's key. A link has none.
        let mut h = router();
        for (key, code) in [(None, 303), (Some("\"one\""), 204)] {
            if let Some(key) = key {
                h.insert("idempotency-key", HeaderValue::from_static(key));
            }
            let mut response = redirect("https://two.test/checkout", 303);
            navigation_redirect(&http::Method::GET, &h, "https://one.test", false, &mut response);
            assert_eq!(response.status().as_u16(), code);
        }
        // One that repeats the request: a `GET` can go on as a visit, a post would lose its fields.
        for (method, code) in [(http::Method::GET, 204), (http::Method::POST, 307)] {
            let mut response = redirect("https://two.test/checkout", 307);
            navigation_redirect(&method, &h, "https://one.test", false, &mut response);
            assert_eq!(response.status().as_u16(), code, "{method}");
        }
    }
    #[test]
    fn a_session_that_ended_or_began_is_told_and_its_redirect_is_the_documents() {
        let told = |headers: &http::HeaderMap, mut response: Response| {
            navigation_redirect(&http::Method::GET, headers, "https://one.test", true, &mut response);
            let h = response.headers();
            let word = h.get(crate::defaults::NAV_HEADER).map(|v| v.to_str().unwrap().to_owned());
            (response.status().as_u16(), word)
        };
        for url in ["/", "https://one.test/done", "https://two.test/checkout"] {
            assert_eq!(told(&router(), redirect(url, 303)), (204, Some("session".into())));
        }
        assert_eq!(told(&router(), Response::default()), (200, Some("session".into())));
        // One that keeps the method: a form is sent again to where it leads, by the router.
        assert_eq!(told(&router(), redirect("/", 307)), (204, Some("session".into())));
        let mut again = redirect("/", 308);
        navigation_redirect(&http::Method::POST, &router(), "https://one.test", true, &mut again);
        assert_eq!(again.status().as_u16(), 308);
        // Without the router the browser follows the redirect itself.
        assert_eq!(told(&http::HeaderMap::new(), redirect("/", 303)), (303, Some("session".into())));
    }
}
