//! Response helpers: `json()`, `html()`, `text()`, `redirect()`.

use crate::{Body, Response};
use http::{HeaderValue, StatusCode, header};

/// Marks a response whose whole body the handler holds, so it can tag it with an ETag.
#[derive(Clone, Copy, Debug)]
pub struct Buffered;

fn build(status: u16, content_type: &str, body: String) -> Response {
    let mut r = http::Response::new(Body::from(body));
    *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    if let Ok(v) = HeaderValue::from_str(content_type) {
        r.headers_mut().insert(header::CONTENT_TYPE, v);
    }
    r.extensions_mut().insert(Buffered);
    r
}

/// Statuses whose response has no body (101, 204, 205, 304): hosts like Workers refuse one with a body.
#[doc(hidden)]
pub fn null_body_status(status: StatusCode) -> bool {
    matches!(status.as_u16(), 101 | 204 | 205 | 304)
}

/// A JSON response (`application/json; charset=utf-8`), serialized like `JSON.stringify`.
pub fn json<T: serde::Serialize + ?Sized>(data: &T) -> Response {
    json_status(data, 200)
}

pub fn json_status<T: serde::Serialize + ?Sized>(data: &T, status: u16) -> Response {
    build(status, "application/json; charset=utf-8", crate::js::stringify(data))
}

/// An HTML response.
pub fn html(body: impl Into<String>, status: u16) -> Response {
    build(status, "text/html; charset=utf-8", body.into())
}

/// A plain text response.
pub fn text(body: impl Into<String>, status: u16) -> Response {
    let mut r = http::Response::new(Body::from(body.into()));
    *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    r
}

/// The 413 of a body over the route's `bodyLimit`, whether its `Content-Length` says so or its bytes do once read:
/// plain text, and the connection closed (the rest of the body is not read).
pub fn payload_too_large() -> Response {
    let mut r = text("Payload Too Large", 413);
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    h.insert(header::CONNECTION, HeaderValue::from_static("close"));
    r
}

/// An empty response with a status.
pub fn empty(status: u16) -> Response {
    let mut r = http::Response::new(Body::Empty);
    *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::NO_CONTENT);
    r
}

/// A redirect response.
pub fn redirect(location: &str, status: u16) -> Response {
    let mut r = empty(status);
    if let Ok(v) = HeaderValue::from_str(location) {
        r.headers_mut().insert(header::LOCATION, v);
    }
    r
}

/// An opaque-cursor page. Only the query changes. A client may treat the cursor as untrusted data.
pub fn paginate(ctx: &crate::Ctx, options: &crate::Value) -> crate::Result<Response> {
    use crate::{Value, url};
    let cursor = options.get("cursor");
    let items = options.get("items");
    let limit = options.get("limit").to_number();
    if !matches!(&items,Value::Array(values) if (values.len() as f64)<=limit)
        || limit.fract() != 0.
        || !(1.0..=9_007_199_254_740_991.0).contains(&limit)
    {
        return Err(crate::Error::Other("Provide a positive page limit and at most that many items".into()));
    }
    let mut response = json(&Value::object([("items", items), ("next", cursor.clone())]));
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    if let Some(next) = cursor.as_str() {
        let mut fields = url::query_pairs(ctx.url.search.trim_start_matches('?'));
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
pub fn stream(events: &crate::Value) -> crate::Result<Response> {
    let crate::Value::Array(values) = crate::js::iterable(events)? else {
        return Err(crate::Error::Other("Expected events".into()));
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
