//! Idempotency keys (RFC 0018, draft-ietf-httpapi-idempotency-key-header): a request that repeats an
//! `Idempotency-Key` gets the first answer again instead of running twice. Stored in `ctx.kv` in the same shape as
//! the TypeScript runtime (`packages/fyrqo/src/server/idempotency.ts`).

use crate::data::KvStore;
use crate::js::Value;
use crate::{Body, Ctx, Response, Result};
use http::{HeaderValue, Method, StatusCode, header};
use sha2::{Digest, Sha256};
use std::future::Future;
use std::sync::Arc;

/// The key of an `Idempotency-Key` header (a structured-field string, or bare), or `None` if malformed.
pub fn key_of(header: &str) -> Option<&str> {
    let h = header.trim();
    let key = h.strip_prefix('"').and_then(|k| k.strip_suffix('"')).unwrap_or(h);
    let ok = !key.is_empty()
        && key.len() <= 255
        && key.bytes().all(|b| (0x21..=0x7e).contains(&b) && b != b'"' && b != b'\\');
    ok.then_some(key)
}

fn plain(status: u16, text: &'static str) -> Response {
    let mut r = http::Response::new(Body::from(text));
    *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST);
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

/// Runs `run` once per key in `scope`: a repeat of the same request gets the stored answer, one while the first
/// still runs a 409, a key reused for another request a 422. Without a key, or for a safe method, just `run`.
pub async fn once<F, Fut>(ctx: &Arc<Ctx>, kv: &dyn KvStore, scope: &str, ttl: u64, run: F) -> Result<Response>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<Response>>,
{
    if !cfg!(feature = "idempotency") {
        return Err(crate::Error::Other("idempotency() requires the idempotency Cargo feature".into()));
    }
    let unsafe_method = matches!(ctx.method, Method::POST | Method::PUT | Method::PATCH | Method::DELETE);
    let Some(header) = ctx.header("idempotency-key").map(str::to_string).filter(|_| unsafe_method) else {
        return run().await;
    };
    let Some(key) = key_of(&header) else { return Ok(plain(400, "Malformed Idempotency-Key")) };
    // The body, read for the fingerprint and put back for the handler.
    let body = ctx.bytes().await?;
    if let Ok(mut b) = ctx.body.lock() {
        *b = Some(Body::from(body.clone()));
    }
    let mut hash = Sha256::new();
    hash.update(format!("{} {}\n", ctx.method, ctx.url.pathname).as_bytes());
    hash.update(&body);
    let f: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    let id = format!("fyrqo:idem:{scope}:{key}");
    let seen = kv.get(&id).await?;
    if !seen.is_nullish() {
        if seen.get("f").to_js_string() != f {
            return Ok(plain(422, "Idempotency-Key reused for a different request"));
        }
        let status = seen.get("s");
        if status.is_nullish() {
            return Ok(plain(409, "A request with this Idempotency-Key is in progress"));
        }
        let code = status.to_number() as u16;
        let bytes = crate::session::unb64url(&seen.get("b").to_js_string()).unwrap_or_default();
        let mut r = http::Response::new(if code == 204 || code == 304 { Body::Empty } else { Body::from(bytes) });
        *r.status_mut() = StatusCode::from_u16(code).unwrap_or(StatusCode::OK);
        if let Value::Array(pairs) = seen.get("h") {
            for pair in pairs.iter() {
                let Value::Array(kv) = pair else { continue };
                let (Some(k), Some(v)) = (kv.first(), kv.get(1)) else { continue };
                if let (Ok(k), Ok(v)) = (
                    http::HeaderName::from_bytes(k.to_js_string().as_bytes()),
                    HeaderValue::from_str(&v.to_js_string()),
                ) {
                    r.headers_mut().append(k, v);
                }
            }
        }
        return Ok(r);
    }
    kv.set(&id, &Value::object([("f", Value::str(f.as_str()))]), Some(ttl as f64)).await?;
    let response = match run().await {
        Ok(r) => r,
        Err(e) => {
            kv.delete(&id).await?;
            return Err(e);
        }
    };
    // A server error may pass: the client can try again with the same key.
    if response.status().is_server_error() {
        kv.delete(&id).await?;
        return Ok(response);
    }
    let (parts, body) = response.into_parts();
    let bytes = body.bytes(None).await.map_err(|e| crate::Error::Other(e.to_string()))?;
    // A session cookie is the first caller's, never replayed.
    let headers: Vec<Value> = parts
        .headers
        .iter()
        .filter(|(k, _)| *k != header::SET_COOKIE)
        .map(|(k, v)| Value::Array(Arc::new(vec![Value::str(k.as_str()), Value::str(v.to_str().unwrap_or(""))])))
        .collect();
    let stored = Value::object([
        ("f", Value::str(f.as_str())),
        ("s", Value::Number(f64::from(parts.status.as_u16()))),
        ("h", Value::Array(Arc::new(headers))),
        ("b", Value::str(crate::session::b64url(&bytes))),
    ]);
    kv.set(&id, &stored, Some(ttl as f64)).await?;
    Ok(http::Response::from_parts(parts, Body::from(bytes)))
}

#[cfg(test)]
mod tests {
    use super::key_of;

    #[test]
    fn keys_are_structured_field_strings_or_bare() {
        assert_eq!(key_of("\"8e03978e-40d5\""), Some("8e03978e-40d5"));
        assert_eq!(key_of("abc"), Some("abc"));
        assert_eq!(key_of("\"\""), None);
        assert_eq!(key_of("a b"), None);
        assert_eq!(key_of(&"x".repeat(256)), None);
    }
}
