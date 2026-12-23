//! Glue between compiled TS and Rust types: responses built from JS values, and arguments
//! for `rust:` functions.

use crate::js::Value;
use crate::{Body, Response, Result};
use http::{HeaderName, HeaderValue, StatusCode, header};

/// Converts a JS value into a typed argument for a `rust:` function.
pub fn arg<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T> {
    v.to_serde().map_err(|e| crate::error(400, format!("Invalid argument: {e}")))
}

/// Calls a `#[fyrqo::export]` wrapper with JS values; an `Err` is thrown as a 500 `Error`.
pub async fn call_export(
    f: fn(Vec<serde_json::Value>) -> crate::BoxFuture<'static, std::result::Result<serde_json::Value, String>>,
    args: &[Value],
) -> Result<Value> {
    let json = args.iter().map(Value::json_tree).collect::<Result<_>>()?;
    match f(json).await {
        Ok(v) => Ok(Value::from(v)),
        Err(e) => Err(crate::error(500, e)),
    }
}

/// `response.headers.set(name, value)`.
pub fn set_header(res: &mut Response, name: &str, value: &str) {
    if let (Ok(k), Some(v)) = (HeaderName::try_from(name), crate::response::header_value(name, value)) {
        res.headers_mut().insert(k, v);
    }
}

fn apply_init(res: &mut Response, init: &Value) {
    let status = init.get("status");
    if let Value::Number(n) = status {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        if let Ok(s) = StatusCode::from_u16(n as u16) {
            *res.status_mut() = s;
        }
    }
    for (k, v) in init.get("headers").entries() {
        set_header(res, &k, &v.to_js_string());
    }
}

/// `json(data, init)`.
pub fn json_response(data: &Value, init: &Value) -> Response {
    let mut res = crate::response::json_text(data.to_json());
    apply_init(&mut res, init);
    res
}

/// `new Response(body, init)`: a string body (or none).
pub fn response(body: &Value, init: &Value) -> Response {
    let mut res = http::Response::new(match body {
        Value::Null | Value::Undefined => Body::Empty,
        v => Body::from(v.to_js_string()),
    });
    if !body.is_nullish() {
        res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain;charset=UTF-8"));
    }
    apply_init(&mut res, init);
    res
}
