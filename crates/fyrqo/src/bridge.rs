//! Glue between compiled TS and Rust types: responses built from JS values, and arguments
//! for `rust:` functions.

use crate::error::unless_panic;
use crate::js::{Value, arguments};
use crate::response::{TEXT, null_body_status};
use crate::{Body, Response, Result};
use http::header::CONTENT_TYPE;
use http::{HeaderMap, HeaderValue, StatusCode};
use std::sync::atomic::AtomicU32;

/// Converts a JS value into a typed argument for a `rust:` function.
pub fn arg<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T> {
    v.to_serde().map_err(|e| crate::error(400, format!("Invalid argument: {e}")))
}

/// Calls the `#[fyrqo::export]` wrapper of the function `name` with JS values. One that JSON has no form for is a
/// `TypeError`. An `Err` is thrown as an `Error` with its text, which the log,
/// `handleError` and a `catch` see, and the visitor does not. So is a panic, as by the addon of the TypeScript runtime.
pub async fn call_export(
    name: &str,
    f: fn(Vec<serde_json::Value>) -> crate::BoxFuture<'static, std::result::Result<serde_json::Value, String>>,
    args: &[Value],
) -> Result<Value> {
    let json = arguments(name, args)?;
    let call = async { f(json).await.map(Value::from).map_err(crate::other) };
    unless_panic("a Rust function", call).await
}

/// Calls a function of the app without `async`, on the host's terms ([`crate::Platform::block`]): what the wrapper of
/// `#[fyrqo::export]` and `#[fyrqo::api]` does.
pub fn call_plain<T>(quick: &AtomicU32, call: impl FnOnce() -> T) -> T {
    let Some(platform) = crate::platform::current() else { return call() };
    let (mut call, mut out) = (Some(call), None);
    platform.block(quick, &mut || out = call.take().map(|call| call()));
    out.unwrap_or_else(|| unreachable!("a host runs what it is given"))
}

/// `response.headers.set(name, value)`.
///
/// # Errors
/// A `TypeError` for a header that cannot be sent.
pub fn set_header(res: &mut Response, name: &str, value: &str) -> Result<()> {
    let (name, value) = crate::response::header(name, value)?;
    res.headers_mut().insert(name, value);
    Ok(())
}

/// The `status` and the `headers` of a response's `init`. What Fetch refuses is an error here too, never an answer
/// without it.
fn apply_init(res: &mut Response, init: &Value) -> Result<()> {
    if matches!(init, Value::Undefined) {
        return Ok(());
    }
    let status = init.get("status");
    if !matches!(status, Value::Undefined) {
        *res.status_mut() = answer_status(&status)?;
    }
    let pairs = match init.get("headers") {
        // `[[name, value], …]`
        Value::Array(list) => list.iter().map(|pair| (pair.get("0").to_js_string(), pair.get("1"))).collect(),
        record => record.entries(),
    };
    let mut given = HeaderMap::new();
    for (name, value) in pairs {
        let (name, value) = crate::response::header(&name, &value.to_js_string())?;
        given.append(name, value);
    }
    // In place of what the response had by itself: its `Content-Type`.
    res.headers_mut().extend(given);
    Ok(())
}

/// The status of an answer: 200 to 599, a `RangeError` for any other.
fn answer_status(status: &Value) -> Result<StatusCode> {
    let n = status.to_number();
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let known = (200.0..600.0).contains(&n).then_some(n as u16).and_then(|n| StatusCode::from_u16(n).ok());
    known.ok_or_else(|| crate::error::no_status(&status.to_js_string()))
}

/// `json(data, init)`.
///
/// # Errors
/// As [`response`].
pub fn json_response(data: &Value, init: &Value) -> Result<Response> {
    let mut res = crate::response::json_text(data.to_json());
    apply_init(&mut res, init)?;
    Ok(res)
}

/// `Response.json(data, init)` of Fetch: what `json()` sends, with the type that the standard gives it.
///
/// # Errors
/// A value that has no JSON (`undefined`), and what Fetch throws for an `init` that cannot be sent.
pub fn standard_json(data: &Value, init: &Value) -> Result<Response> {
    let Some(text) = data.to_json() else {
        return Err(crate::error::other("TypeError: Value is not JSON serializable"));
    };
    let mut res = crate::response::empty(200);
    apply_init(&mut res, init)?;
    if null_body_status(res.status()) {
        return Err(crate::error::other("TypeError: Response with null body status cannot have body"));
    }
    *res.body_mut() = Body::from(text);
    res.headers_mut().entry(CONTENT_TYPE).or_insert(HeaderValue::from_static("application/json"));
    Ok(res)
}

/// `new Response(body, init)`: a string body (or none, also with a status that has none, such as 204).
///
/// # Errors
/// What Fetch throws for an `init` with a header or a status that cannot be sent.
pub fn response(body: &Value, init: &Value) -> Result<Response> {
    let mut res = crate::response::empty(200);
    apply_init(&mut res, init)?;
    if !matches!(body, Value::Null | Value::Undefined) && !null_body_status(res.status()) {
        *res.body_mut() = Body::from(body.to_js_string());
        res.headers_mut().entry(CONTENT_TYPE).or_insert(HeaderValue::from_static(TEXT));
    }
    Ok(res)
}
