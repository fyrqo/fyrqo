//! Idempotency keys (RFC 0018, draft-ietf-httpapi-idempotency-key-header): a request that repeats an
//! `Idempotency-Key` gets the first answer again instead of running twice. Stored in `ctx.kv` in the same shape as
//! the TypeScript runtime (`packages/fyrqo/src/server/idempotency.ts`).

use crate::cache::locked;
use crate::data::{KvStore, paced, too_soon};
use crate::defaults as d;
use crate::js::Value;
use crate::platform::{Life, Platform, background};
use crate::response::{header_value, latin1};
use crate::spec::{ApiOptions, SecurityCheckIn};
use crate::{Body, Ctx, Response, Result};
use futures_util::future::join;
use http::{HeaderValue, StatusCode, header};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::future::Future;
use std::pin::pin;
use std::sync::atomic::{AtomicU64, Ordering};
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

/// What `ctx.kv` holds for a key: the answer, under `ANSWERS`. While the request runs, a note with its fingerprint only,
/// under `NOTES`: Workers KV takes one write per second to a key, and most requests are done sooner.
const ANSWERS: &str = "fyrqo:idem:";
const NOTES: &str = "fyrqo:idem-run:";

fn conflict(ctx: &Ctx, changed: bool) -> crate::Error {
    if changed {
        return ctx.refusal(422, "Idempotency-Key reused for a different request", &[]);
    }
    let wait = d::IDEMPOTENCY_RETRY_AFTER.to_string();
    ctx.refusal(409, "A request with this Idempotency-Key is in progress", &[("retry-after", &wait)])
}

/// Whether an answer says that the write was not made. It takes no key, so the client can correct it, or try again.
fn failed(status: f64) -> bool {
    status >= 400.0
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

/// The requests with a key that this app runs, one registry per app.
#[derive(Default)]
pub(crate) struct Replay {
    claims: Mutex<HashMap<String, Claim>>,
    /// Numbers the claims, to tell one from a later one of its key.
    next: AtomicU64,
    headers: Vec<String>,
    cookies: Vec<String>,
}

/// A request with a key, from before the first look into the store until its answer is kept there.
struct Claim {
    f: String,
    number: u64,
    life: Life,
}

/// Ends a claim, without ever holding a mutex across await: the request is done, failed, or was dropped on its way.
struct Claimed<'a> {
    owner: &'a Replay,
    name: &'a str,
    number: u64,
}

impl Drop for Claimed<'_> {
    fn drop(&mut self) {
        self.owner.forget(self.name, self.number);
    }
}

fn replay(ctx: &Ctx, seen: &Value, fingerprint: &str) -> Result<Response> {
    let (changed, status) = (seen.get("f").to_js_string() != fingerprint, seen.get("s"));
    if changed || status.is_nullish() {
        return Err(conflict(ctx, changed));
    }
    if seen.get("stream").truthy() {
        return Err(ctx.refusal(409, "Event streams cannot be replayed", &[]));
    }
    let bytes = crate::session::unb64url(&seen.get("b").to_js_string()).unwrap_or_default();
    let status = StatusCode::from_u16(status.to_number() as u16).unwrap_or(StatusCode::OK);
    let mut r =
        http::Response::new(if crate::response::null_body_status(status) { Body::Empty } else { Body::from(bytes) });
    *r.status_mut() = status;
    if let Value::Array(pairs) = seen.get("h") {
        for pair in pairs.iter() {
            let Value::Array(kv) = pair else { continue };
            let (Some(k), Some(v)) = (kv.first(), kv.get(1)) else { continue };
            let (k, v) = (k.to_js_string(), v.to_js_string());
            if let (Ok(name), Some(v)) = (http::HeaderName::from_bytes(k.as_bytes()), header_value(&v)) {
                r.headers_mut().append(name, v);
            }
        }
    }
    r.headers_mut().insert("idempotency-replayed", HeaderValue::from_static("true"));
    Ok(r)
}

/// What a request sent: its type, and its body in one part. A form with files has a boundary in both, which a client
/// makes anew each time it sends the form: its type is without it here, and its body in the parts between.
fn sent<'a>(content_type: &str, body: &'a [u8]) -> (String, Vec<&'a [u8]>) {
    let form = content_type.split_once("boundary=").filter(|(kind, _)| kind.starts_with("multipart/form-data;"));
    let (kind, value) = form.unwrap_or_default();
    let value = value.strip_prefix('"').unwrap_or(value);
    let (boundary, rest) = value.split_at(value.find(['"', ';']).unwrap_or(value.len()));
    if boundary.is_empty() {
        return (content_type.to_string(), vec![body]);
    }
    let marker = format!("\n--{boundary}").into_bytes();
    let (mut parts, mut from) = (Vec::new(), 0);
    // (The one that begins the body has no line before it.)
    if body.starts_with(&marker[1..]) {
        parts.push(&body[..2]);
        from = marker.len() - 1;
    }
    for line in (0..body.len()).filter(|line| body[*line] == b'\n') {
        if body[line..].starts_with(&marker) {
            parts.push(&body[from..line + 3]);
            from = line + marker.len();
        }
    }
    parts.push(&body[from..]);
    (format!("{kind}{rest}"), parts)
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
        let (content_type, parts) = sent(ctx.header("content-type").unwrap_or_default(), body);
        for name in &self.headers {
            values.push(format!("h{name}"));
            values.push(match name.as_str() {
                "content-type" => content_type.clone(),
                _ => ctx.header(name).unwrap_or_default().to_string(),
            });
        }
        for name in &self.cookies {
            values.push(format!("c{name}"));
            values.push(ctx.sent_cookie(name).unwrap_or_default());
        }
        // Where the boundary stood: a line of a file that looks like the end of a part is not one.
        if parts.len() > 1 {
            values.push(parts.iter().map(|part| part.len().to_string()).collect::<Vec<_>>().join(","));
        }
        let mut hash = Sha256::new();
        hash.update(serde_json::to_vec(&values).map_err(|e| crate::Error::Other(e.to_string()))?);
        hash.update(b"\n");
        for part in parts {
            hash.update(part);
        }
        Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
    }

    fn forget(&self, name: &str, number: u64) {
        let mut claims = locked(&self.claims);
        if claims.get(name).is_some_and(|claim| claim.number == number) {
            claims.remove(name);
        }
    }

    /// Takes `name` for this request. `Err` while the request that has it is at work: whether this is another one.
    async fn claim<'a>(
        &'a self,
        platform: &dyn Platform,
        name: &'a str,
        f: &str,
        life: &Life,
    ) -> std::result::Result<Claimed<'a>, bool> {
        loop {
            let (number, changed, held) = {
                let mut claims = locked(&self.claims);
                let Some(held) = claims.get(name) else {
                    if platform.io_per_request() && claims.len() == claims.capacity() {
                        // Those whose requests the host ended, and nobody has asked for since.
                        claims.retain(|_, claim| claim.life.seen(platform, d::IDEMPOTENCY_PENDING_TTL * 1000));
                    }
                    let number = self.next.fetch_add(1, Ordering::Relaxed);
                    claims.insert(name.to_string(), Claim { f: f.to_string(), number, life: life.clone() });
                    return Ok(Claimed { owner: self, name, number });
                };
                (held.number, held.f != f, held.life.clone())
            };
            if held.goes_on(platform).await {
                return Err(changed);
            }
            // The host ended its request on the way. The note in the store still says how long to wait.
            self.forget(name, number);
        }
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
        let changes = crate::response::changes(&ctx.method);
        // As the TypeScript server reads it: a key that is no UTF-8 is a malformed one, not none.
        let header = ctx.header_value("idempotency-key").map(|key| key.to_js_string());
        let Some(header) = header.filter(|_| changes) else {
            return run().await;
        };
        let Some(key) = key_of(&header) else { return Err(ctx.refusal(400, "Malformed Idempotency-Key", &[])) };
        // The body, read for the fingerprint and put back for the handler.
        let body = ctx.bytes().await?;
        if let Ok(mut b) = ctx.body.lock() {
            *b = Some(Body::from(body.clone()));
        }
        let f = self.fingerprint(ctx, scope, &body)?;
        if ttl == 0 {
            return Err(crate::Error::Other("idempotent.ttl must be a positive integer in seconds".into()));
        }
        let name = format!("{scope}:{key}");
        let record = Record { ctx, kv, id: format!("{ANSWERS}{name}"), note: format!("{NOTES}{name}"), f, ttl };
        let life = Life::new(Some(&*ctx.platform));
        let _claimed = match self.claim(&*ctx.platform, &name, &record.f, &life).await {
            Ok(claimed) => claimed,
            Err(changed) => return Err(conflict(ctx, changed)),
        };
        // Without an answer, another request found this one silent for long, and has the key now.
        let answer = life.keep(Some(ctx.platform.clone()), pin!(record.answer(run))).await;
        answer.unwrap_or_else(|| Err(conflict(ctx, false)))
    }
}

/// What is kept of a request with a key.
struct Record<'a> {
    ctx: &'a Ctx,
    kv: &'a dyn KvStore,
    id: String,
    note: String,
    f: String,
    ttl: u64,
}

impl Record<'_> {
    /// The answer kept for the key, or the one `run` gives.
    async fn answer<F, Fut>(&self, run: F) -> Result<Response>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<Response>>,
    {
        let (answered, begun) = join(self.kv.get(&self.id), self.kv.get(&self.note)).await;
        let (answered, begun) = (answered?, begun?);
        // (Up to 0.23 a store got refusals too.)
        let seen = if answered.is_nullish() || failed(answered.get("s").to_number()) { begun } else { answered };
        if !seen.is_nullish() {
            return replay(self.ctx, &seen, &self.f);
        }
        let begun = Value::object([("f", Value::str(self.f.as_str()))]);
        let pending = Some(self.ttl.min(d::IDEMPOTENCY_PENDING_TTL) as f64);
        paced(too_soon, || self.kv.set(&self.note, &begun, pending)).await?;
        let response = match run().await {
            // A redirect ends a completed write, also when it is thrown.
            Ok(r) | Err(crate::Error::Response(r)) => r,
            Err(e) => {
                self.release().await;
                return Err(e);
            }
        };
        let status = response.status().as_u16();
        if failed(f64::from(status)) {
            self.release().await;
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
            self.keep(status, [("stream", Value::Bool(true))]).await;
            return Ok(response);
        }
        let (parts, body) = response.into_parts();
        let bytes = body.bytes(None).await.map_err(|e| crate::Error::Other(e.to_string()))?;
        // A session cookie is the first caller's, never replayed.
        let headers: Vec<Value> = parts
            .headers
            .iter()
            .filter(|(k, _)| *k != header::SET_COOKIE)
            .map(|(k, v)| Value::array(vec![Value::str(k.as_str()), Value::str(latin1(v.as_bytes()))]))
            .collect();
        let headers = Value::array(headers);
        self.keep(status, [("h", headers), ("b", Value::str(crate::session::b64url(&bytes)))]).await;
        let empty = crate::response::null_body_status(parts.status);
        Ok(http::Response::from_parts(parts, if empty { Body::Empty } else { Body::from(bytes) }))
    }

    /// Keeps the answer for a repeat. The request has run, so its client gets the answer whatever the store does.
    async fn keep<const N: usize>(&self, status: u16, answer: [(&str, Value); N]) {
        let known = [("f", Value::str(self.f.as_str())), ("s", Value::Number(f64::from(status)))];
        let kept = self.kv.set(&self.id, &Value::object(known.into_iter().chain(answer)), Some(self.ttl as f64)).await;
        if let Err(e) = kept {
            eprintln!(
                "[fyrqo] the answer to an Idempotency-Key was not kept, so a repeat gets a 409 and later runs again: {e}"
            );
        }
    }

    /// Frees the key: the client can try again. Workers KV may take that a second later only, and then the answer does
    /// not wait for it.
    async fn release(&self) {
        if self.kv.delete(&self.note).await.is_ok() {
            return;
        }
        let own = self.ctx.kv.clone().filter(|own| std::ptr::addr_eq(Arc::as_ptr(own), self.kv));
        let Some(kv) = own else { return free(self.kv, &self.note).await };
        let note = self.note.clone();
        background(&self.ctx.platform, Box::pin(async move { free(&*kv, &note).await }));
    }
}

async fn free(kv: &dyn KvStore, note: &str) {
    if let Err(e) = paced(too_soon, || kv.delete(note)).await {
        eprintln!("[fyrqo] an Idempotency-Key stays in use for a while after an error: {e}");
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
        let (replay, host) = (Replay::new(None), TestPlatform::default());
        let claim = |name: &'static str, f: &'static str| block_on(replay.claim(&host, name, f, &Life::new(None)));
        let guard = claim("one", "a");
        assert!(guard.is_ok());
        assert_eq!(claim("one", "a").err(), Some(false));
        assert_eq!(claim("one", "b").err(), Some(true));
        assert!(claim("other", "a").is_ok());
        drop(guard);
        assert!(claim("one", "b").is_ok());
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
    fn a_key_that_cannot_be_read_is_a_malformed_one() {
        let (mut parts, ()) = http::Request::builder().uri("/save").method("POST").body(()).unwrap().into_parts();
        parts.headers.insert("idempotency-key", http::HeaderValue::from_bytes(b"k\xe9").unwrap());
        let url = Url::new("https", "a.test", "/save");
        let ctx = Arc::new(Ctx::new(parts, url, Body::Empty, Arc::new(TestPlatform::default())));
        let kv = MemoryKv::new();
        let once = Replay::new(None);
        let answer = block_on(once.once(&ctx, &kv, "s", 60, || async { Ok(crate::response::text("ran", 200)) }));
        assert_eq!(answer.err().and_then(|e| e.status()), Some(400));
    }

    #[test]
    fn a_form_with_files_is_the_same_request_whatever_its_boundary() {
        let send = |parts: &[&str], boundary: &str, kind: &str| {
            let body = format!("--{boundary}\r\n{}--{boundary}--\r\n", parts.join(&format!("--{boundary}\r\n")));
            let (head, ()) = http::Request::builder()
                .uri("/save")
                .method("POST")
                .header("idempotency-key", "k")
                .header("content-type", format!("multipart/form-data; {kind}"))
                .body(())
                .unwrap()
                .into_parts();
            let url = Url::new("https", "a.test", "/save");
            let ctx = Ctx::new(head, url, Body::Empty, Arc::new(TestPlatform::default()));
            Replay::new(None).fingerprint(&ctx, "/save:", body.as_bytes()).unwrap()
        };
        let item = "Content-Disposition: form-data; name=\"item\"\r\n\r\nlamp\r\n";
        let file = |content: &str| {
            let head = "Content-Disposition: form-data; name=\"file\"; filename=\"a.bin\"\r\nContent-Type: image/png";
            format!("{head}\r\n\r\n{content}\r\n")
        };
        let picture = file("\0PNG\n\r\n--\r\n");
        let first = send(&[item, &picture], "----WebKitFormBoundaryAAAA", "boundary=----WebKitFormBoundaryAAAA");
        // (Browsers make boundaries of different lengths.)
        assert_eq!(send(&[item, &picture], "----geckoformboundary7", "boundary=----geckoformboundary7"), first);
        // The TypeScript runtime hashes this same request.
        assert_eq!(first, "cae1e665b61a6a1eca919c90522338c543fe1e1481055df39d2f393a74fdc42e");
        // Another file, a part more, and a file with a line that only looks like the end of a part.
        let joined = format!("{item}--\r\n{picture}");
        for other in [vec![item, &file("\0PNG")], vec![item, &picture, item], vec![&joined]] {
            assert_ne!(send(&other, "x", "boundary=x"), first);
        }
        let quoted = send(&[item, &picture], "x", "charset=utf-8; boundary=\"x\"");
        assert_ne!(quoted, first);
        assert_eq!(send(&[item, &picture], "yy", "charset=utf-8; boundary=\"yy\""), quoted);
    }

    #[test]
    fn a_request_that_is_refused_takes_no_key() {
        let (replay, kv) = (Replay::new(None), MemoryKv::new());
        let refusals: [fn() -> Result<Response>; 3] = [
            || Err(crate::error(429, "Busy")),
            || Ok(crate::response::text("No stock", 422)),
            || Err(crate::Error::Response(crate::response::text("Later", 409))),
        ];
        for id in [ANSWERS, NOTES] {
            assert!(id.starts_with(d::IDEMPOTENCY_KV_PREFIX));
        }
        for (n, refuse) in refusals.into_iter().enumerate() {
            let key = format!("k{n}");
            let send = |answer: fn() -> Result<Response>| {
                let request = request(&key);
                block_on(replay.once(&request, &kv, "s", 60, || async move { answer() }))
            };
            let status = |answer: Result<Response>| match answer {
                Ok(r) => r.status().as_u16(),
                Err(e) => e.status().unwrap_or(500),
            };
            let refused = status(refuse());
            assert_eq!(status(send(refuse)), refused);
            assert!(block_on(kv.get(&format!("{NOTES}s:{key}"))).unwrap().is_nullish());
            assert_eq!(status(send(refuse)), refused);
            assert_eq!(status(send(|| Ok(crate::response::text("made", 201)))), 201);
            let again = send(|| panic!("a retry ran")).unwrap();
            assert_eq!((again.status().as_u16(), again.headers().contains_key("idempotency-replayed")), (201, true));
        }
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
            let again = replay.once(&request("events"), &kv, "s", 60, || async { panic!("a retry ran") }).await;
            assert_eq!(again.err().and_then(|e| e.status()), Some(409));
        });
    }
}
