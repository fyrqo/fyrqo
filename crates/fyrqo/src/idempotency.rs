//! Idempotency keys (RFC 0018, draft-ietf-httpapi-idempotency-key-header): a request that repeats an
//! `Idempotency-Key` gets the first answer again instead of running twice. Stored in `ctx.kv` in the same shape as
//! the TypeScript runtime (`packages/fyrqo/src/server/idempotency.ts`).

use crate::data::KvStore;
use crate::js::Value;
use crate::spec::{ApiOptions, SecurityCheckIn};
use crate::{Body, Ctx, Response, Result};
use http::{HeaderValue, Method, StatusCode, header};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::sync::{Arc, Mutex, OnceLock};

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
    static DIRECT: OnceLock<Replay> = OnceLock::new();
    DIRECT.get_or_init(|| Replay::new(None)).once(ctx, kv, scope, ttl, run).await
}

/// One registry per app. A claim covers the asynchronous get and set, even with a slow driver.
/// It is released on cancellation too, without ever holding a mutex across await.
#[derive(Default)]
pub(crate) struct Replay {
    active: Mutex<BTreeMap<String, String>>,
    headers: Vec<String>,
    cookies: Vec<String>,
}

struct Claim<'a> {
    owner: &'a Replay,
    id: &'a str,
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        self.owner.active.lock().unwrap_or_else(|e| e.into_inner()).remove(self.id);
    }
}

fn replay(seen: &Value, fingerprint: &str) -> Result<Response> {
    if seen.get("f").to_js_string() != fingerprint {
        return Ok(plain(422, "Idempotency-Key reused for a different request"));
    }
    let status = seen.get("s");
    if status.is_nullish() {
        return Ok(plain(409, "A request with this Idempotency-Key is in progress"));
    }
    if seen.get("stream").truthy() {
        return Ok(plain(409, "Event streams cannot be replayed"));
    }
    let code = status.to_number() as u16;
    let message = seen.get("error");
    if !message.is_nullish() {
        return Err(crate::Error::Http { status: code, message: message.to_js_string() });
    }
    let bytes = crate::session::unb64url(&seen.get("b").to_js_string()).unwrap_or_default();
    let status = StatusCode::from_u16(code).unwrap_or(StatusCode::OK);
    let mut r =
        http::Response::new(if crate::response::null_body_status(status) { Body::Empty } else { Body::from(bytes) });
    *r.status_mut() = status;
    if let Value::Array(pairs) = seen.get("h") {
        for pair in pairs.iter() {
            let Value::Array(kv) = pair else { continue };
            let (Some(k), Some(v)) = (kv.first(), kv.get(1)) else { continue };
            if let (Ok(k), Ok(v)) =
                (http::HeaderName::from_bytes(k.to_js_string().as_bytes()), HeaderValue::from_str(&v.to_js_string()))
            {
                r.headers_mut().append(k, v);
            }
        }
    }
    r.headers_mut().insert("idempotency-replayed", HeaderValue::from_static("true"));
    Ok(r)
}

impl Replay {
    pub(crate) fn new(api: Option<&ApiOptions>) -> Self {
        if !cfg!(feature = "idempotency") {
            return Self::default();
        }
        let mut headers =
            BTreeSet::from(["authorization".to_string(), "content-type".to_string(), "accept".to_string()]);
        let mut cookies = BTreeSet::new();
        if let Some(rule) = api.and_then(|a| a.version.as_ref()) {
            headers.insert(rule.header.to_ascii_lowercase());
        }
        for scheme in api.and_then(|a| a.security.as_ref()).into_iter().flat_map(|schemes| schemes.values()) {
            let Some(name) = scheme.name.as_ref().filter(|s| !s.is_empty()) else { continue };
            match scheme.r#in {
                Some(SecurityCheckIn::Header) => {
                    headers.insert(name.to_ascii_lowercase());
                }
                Some(SecurityCheckIn::Cookie) => {
                    cookies.insert(name.clone());
                }
                _ => {}
            }
        }
        Self { headers: headers.into_iter().collect(), cookies: cookies.into_iter().collect(), ..Self::default() }
    }

    // JSON frames the fields unambiguously. Neither the credentials nor the body go into the KV key.
    fn fingerprint(&self, ctx: &Ctx, scope: &str, body: &[u8]) -> Result<String> {
        let mut values = vec![
            scope.to_string(),
            ctx.method.to_string(),
            ctx.url.host.clone(),
            format!("{}{}", ctx.url.pathname, ctx.url.search),
            ctx.tls_peer().map(|p| p.fingerprint256.clone()).unwrap_or_default(),
        ];
        for name in &self.headers {
            values.push(format!("h{name}"));
            values.push(ctx.header(name).unwrap_or_default().to_string());
        }
        for name in &self.cookies {
            values.push(format!("c{name}"));
            values.push(ctx.cookie(name).unwrap_or_default());
        }
        let mut hash = Sha256::new();
        hash.update(serde_json::to_vec(&values).map_err(|e| crate::Error::Other(e.to_string()))?);
        hash.update(b"\n");
        hash.update(body);
        Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
    }

    fn claim<'a>(&'a self, id: &'a str, f: &str) -> std::result::Result<Claim<'a>, bool> {
        let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(old) = active.get(id) {
            return Err(old != f);
        }
        active.insert(id.to_string(), f.to_string());
        Ok(Claim { owner: self, id })
    }

    pub(crate) async fn once<F, Fut>(
        &self,
        ctx: &Arc<Ctx>,
        kv: &dyn KvStore,
        scope: &str,
        ttl: u64,
        run: F,
    ) -> Result<Response>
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
        let f = self.fingerprint(ctx, scope, &body)?;
        let id = format!("fyrqo:idem:{scope}:{key}");
        if ttl == 0 {
            return Err(crate::Error::Other("idempotent.ttl must be a positive integer in seconds".into()));
        }
        let _claim = match self.claim(&id, &f) {
            Ok(claim) => claim,
            Err(true) => return Ok(plain(422, "Idempotency-Key reused for a different request")),
            Err(false) => return Ok(plain(409, "A request with this Idempotency-Key is in progress")),
        };
        let seen = kv.get(&id).await?;
        if !seen.is_nullish() {
            return replay(&seen, &f);
        }
        kv.set(
            &id,
            &Value::object([("f", Value::str(f.as_str()))]),
            Some(ttl.min(crate::defaults::IDEMPOTENCY_PENDING_TTL) as f64),
        )
        .await?;
        let response = match run().await {
            Ok(r) | Err(crate::Error::Response(r)) => r,
            Err(crate::Error::Http { status, message }) if (400..500).contains(&status) => {
                let stored = Value::object([
                    ("f", Value::str(f.as_str())),
                    ("s", Value::Number(f64::from(status))),
                    ("error", Value::str(message.as_str())),
                ]);
                kv.set(&id, &stored, Some(ttl as f64)).await?;
                return Err(crate::Error::Http { status, message });
            }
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
        if matches!(response.body(), Body::Trailers(_))
            || response
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|h| h.to_str().ok())
                .and_then(|v| v.split(';').next())
                .is_some_and(|v| v.trim().eq_ignore_ascii_case("text/event-stream"))
        {
            let stored = Value::object([
                ("f", Value::str(f.as_str())),
                ("s", Value::Number(f64::from(response.status().as_u16()))),
                ("stream", Value::Bool(true)),
            ]);
            kv.set(&id, &stored, Some(ttl as f64)).await?;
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
        let empty = crate::response::null_body_status(parts.status);
        Ok(http::Response::from_parts(parts, if empty { Body::Empty } else { Body::from(bytes) }))
    }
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

#[cfg(all(test, feature = "idempotency"))]
mod replay_tests {
    use super::*;
    use crate::{TestPlatform, Url, data::MemoryKv};
    use futures_executor::block_on;

    fn request(key: &str) -> Arc<Ctx> {
        let (parts, ()) = http::Request::builder()
            .uri("/save?item=1")
            .method("POST")
            .header("idempotency-key", key)
            .header("Content-Type", "text/plain")
            .header("Authorization", "Bearer a")
            .header("X-Tenant", "one")
            .header("cookie", "ticket=1")
            .body(())
            .unwrap()
            .into_parts();
        Arc::new(Ctx::new(
            parts,
            Url::new("https", "a.test", "/save?item=1"),
            Body::from("quantity=1"),
            Arc::new(TestPlatform::default()),
        ))
    }

    #[test]
    fn a_claim_is_exclusive_and_cancellation_releases_it() {
        let replay = Replay::new(None);
        let guard = replay.claim("one", "a").unwrap();
        assert!(matches!(replay.claim("one", "a"), Err(false)));
        assert!(matches!(replay.claim("one", "b"), Err(true)));
        assert!(replay.claim("other", "a").is_ok());
        drop(guard);
        assert!(replay.claim("one", "b").is_ok());
    }

    #[test]
    fn credentials_have_the_same_fingerprint_as_typescript_and_reset_content_is_empty() {
        let api: ApiOptions = serde_json::from_value(serde_json::json!({"security":{
            "key":{"type":"apiKey","in":"header","name":"X-Tenant"},
            "ticket":{"type":"apiKey","in":"cookie","name":"ticket"}
        }}))
        .unwrap();
        let replay = Replay::new(Some(&api));
        let kv = MemoryKv::new();
        block_on(async {
            let first = replay
                .once(&request("scope"), &kv, "/save:", 60, || async {
                    Ok(http::Response::builder().status(205).body(Body::Empty).unwrap())
                })
                .await
                .unwrap();
            assert!(first.body().is_empty());
            let stored = kv.get("fyrqo:idem:/save::scope").await.unwrap();
            assert_eq!(
                stored.get("f").to_js_string(),
                "bc92432d38885e80ce5eb53d553d37cf3c617eb60736017625d83c0481388900"
            );
            let again =
                replay.once(&request("scope"), &kv, "/save:", 60, || async { panic!("a retry ran") }).await.unwrap();
            assert_eq!(again.status(), 205);
            assert!(again.body().is_empty());
        });
    }

    #[test]
    fn event_streams_stay_live_and_cannot_run_twice() {
        let replay = Replay::new(None);
        let kv = MemoryKv::new();
        block_on(async {
            let first = replay
                .once(&request("events"), &kv, "s", 60, || async {
                    Ok(http::Response::builder()
                        .header("content-type", "text/event-stream; charset=utf-8")
                        .body(Body::from("data: 1\n\n"))
                        .unwrap())
                })
                .await
                .unwrap();
            assert_eq!(first.status(), 200);
            assert!(kv.get("fyrqo:idem:s:events").await.unwrap().get("b").is_nullish());
            let again =
                replay.once(&request("events"), &kv, "s", 60, || async { panic!("a retry ran") }).await.unwrap();
            assert_eq!(again.status(), 409);
        });
    }
}
