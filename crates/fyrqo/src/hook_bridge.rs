//! Hooks written in a Rust crate (`#[fyrqo::before]`, `#[fyrqo::after]`) called from the TS runtime: the request
//! context and the response cross as JSON, through the same addon and Wasm calls as `#[fyrqo::export]` functions.
//! On the Rust runtime the hooks are called directly, and none of this runs.

use crate::app::Before;
use crate::js::Value;
use crate::response::{header_value, latin1};
use crate::{Body, Ctx, Error, Response, Url};
use http::{HeaderMap, HeaderName, Method, StatusCode};
use serde_json::{Value as Json, json};
use std::sync::Arc;

/// The text of a JSON string field, `""` without it.
fn text<'a>(v: &'a Json, key: &str) -> &'a str {
    v.get(key).and_then(Json::as_str).unwrap_or_default()
}

/// `[[name, value], …]` as headers, whose values have a character for each byte; a pair that is no valid header is left
/// out.
fn headers_of(v: Option<&Json>) -> HeaderMap {
    let mut out = HeaderMap::new();
    for pair in v.and_then(Json::as_array).into_iter().flatten() {
        let (Some(k), Some(v)) = (pair.get(0).and_then(Json::as_str), pair.get(1).and_then(Json::as_str)) else {
            continue;
        };
        if let (Ok(k), Some(v)) = (HeaderName::try_from(k), header_value(v)) {
            out.append(k, v);
        }
    }
    out
}

/// Headers as `[[name, value], …]`, the same way.
pub(crate) fn header_pairs(h: &HeaderMap) -> Json {
    Json::Array(h.iter().map(|(k, v)| json!([k.as_str(), latin1(v.as_bytes())])).collect())
}

/// The context a crate's hook gets from the TS runtime: `{ method, url, path, headers, params, locals, route,
/// locale, requestId }`, as its bridge sends it. It has no body: a hook reads the request's head.
pub fn ctx_from_json(v: &Json) -> Ctx {
    let mut ctx = Ctx::detached();
    ctx.method = Method::from_bytes(text(v, "method").as_bytes()).unwrap_or(Method::GET);
    if let Some(url) = Url::parse(text(v, "url")) {
        ctx.url = url;
    }
    if let Some(path) = v.get("path").and_then(Json::as_str) {
        ctx.resolution = Some(Arc::new(crate::i18n::Resolution { path: path.to_string(), ..Default::default() }));
    }
    ctx.headers = headers_of(v.get("headers"));
    if let Some(params) = v.get("params").and_then(Json::as_object) {
        ctx.params = params.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect();
    }
    if let Value::Object(locals) = Value::from(v.get("locals").cloned().unwrap_or(Json::Null))
        && let Ok(mut l) = ctx.locals.lock()
    {
        l.extend(locals.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
    ctx.route_id = v.get("route").and_then(Json::as_str).map(Arc::from);
    if let Some(locale) = v.get("locale").and_then(Json::as_str) {
        ctx.locale = locale.to_string();
    }
    if let Some(id) = v.get("requestId").and_then(Json::as_str) {
        let _ = ctx.shared.request_id.set(id.into());
    }
    ctx
}

/// A response as JSON: `{ status, headers, body }`, `body` `null` when it has none (an `after` hook that only set
/// headers or a status keeps the original body).
async fn response_json(r: Response) -> Result<Json, String> {
    let status = r.status().as_u16();
    let headers = header_pairs(r.headers());
    let body = r.into_body();
    let body = if body.is_empty() {
        Json::Null
    } else {
        let bytes = body.bytes(None).await.map_err(|e| e.to_string())?;
        Json::String(crate::body::utf8(&bytes))
    };
    Ok(json!({ "status": status, "headers": headers, "body": body }))
}

/// The `Err` of a hook, which the bridge throws again: an HTTP error as `{ status, message }`, a response as
/// `{ response }`, any other as `{ message }`.
pub(crate) async fn thrown_json(e: Error) -> Result<Json, String> {
    Ok(match e {
        Error::Http { status, message } => json!({ "status": status, "message": message }),
        Error::Timeout => json!({ "status": 504, "message": e.to_string() }),
        Error::Response(r) => json!({ "response": response_json(r).await? }),
        Error::Other(_) | Error::Thrown { .. } | Error::Own(_) => json!({ "message": e.to_string() }),
    })
}

/// What a crate's `before` hook gave, as its TS bridge reads it: `{ locals }`, `{ response }` or `{ thrown }`, with the
/// headers it set (`ctx.set_header`).
pub async fn before_json(out: crate::Result<Before>, ctx: &Ctx) -> Result<Json, String> {
    let headers = header_pairs(&ctx.shared.out_headers.lock().map(|h| h.clone()).unwrap_or_default());
    match out {
        Err(e) => Ok(json!({ "thrown": thrown_json(e).await?, "headers": headers })),
        Ok(Before::Answer(r)) => Ok(json!({ "response": response_json(r).await?, "headers": headers })),
        Ok(Before::Next(v)) => {
            let locals = v.get("locals").json_tree().map_err(|e| e.to_string())?;
            Ok(json!({ "locals": locals, "headers": headers }))
        }
    }
}

/// The response an `after` hook of a crate gets from the TS runtime: its status and headers (`{ status, headers }`),
/// without the body, which stays on the TS side.
pub fn response_from_json(v: &Json) -> Response {
    let mut r = Response::new(Body::Empty);
    let status = v.get("status").and_then(Json::as_u64).and_then(|s| u16::try_from(s).ok());
    *r.status_mut() = status.and_then(|s| StatusCode::from_u16(s).ok()).unwrap_or(StatusCode::OK);
    *r.headers_mut() = headers_of(v.get("headers"));
    r
}

/// What a crate's `after` hook gave, as its TS bridge reads it: `{ status, headers, body }` or `{ thrown }`.
pub async fn after_json(out: crate::Result<Response>) -> Result<Json, String> {
    match out {
        Ok(r) => response_json(r).await,
        Err(e) => Ok(json!({ "thrown": thrown_json(e).await? })),
    }
}
