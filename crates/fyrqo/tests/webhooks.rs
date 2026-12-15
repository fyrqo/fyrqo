//! Standard Webhooks vectors shared with the TS runtime (`fixtures/webhooks.json`): the same signatures, and the same
//! answer to every delivery. The first sign case is the Standard Webhooks reference libraries' own vector
//! (`libraries/go/webhook_test.go`, `TestWebhookSign`, in github.com/standard-webhooks/standard-webhooks).

use futures_executor::block_on;
use fyrqo::data::KvStore;
use fyrqo::webhooks::{Delivery, Input, Seen, Store, check, remember, sign, signature, verify_at, verify_value};
use fyrqo::{Body, Ctx, Error, TestPlatform, Url, Value, http};
use serde_json::Value as Json;
use std::sync::Arc;

const SECRET: &str = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

fn vectors() -> Json {
    serde_json::from_str(include_str!("fixtures/webhooks.json")).expect("fixtures/webhooks.json")
}

fn opt(v: &Json) -> Option<String> {
    v.as_str().map(str::to_string)
}

/// An error as the fixtures write it: `{ status, message }`.
fn outcome<T>(r: fyrqo::Result<T>, ok: impl FnOnce(T) -> Json) -> Json {
    match r {
        Ok(v) => ok(v),
        Err(Error::Http { status, message }) => serde_json::json!({ "status": status, "message": message }),
        Err(e) => panic!("not an HTTP error: {e:?}"),
    }
}

#[test]
fn signs_like_the_ts_runtime() {
    for c in vectors()["sign"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let (id, ts, secret) =
            (c["id"].as_str().unwrap(), c["timestamp"].as_i64().unwrap(), c["secret"].as_str().unwrap());
        let payload = c["payload"].as_str().unwrap().as_bytes();
        let headers = sign(payload, secret, Some(id), ts).unwrap();
        assert_eq!(headers[0], ("webhook-id", id.to_string()), "{name}");
        assert_eq!(headers[1], ("webhook-timestamp", ts.to_string()), "{name}");
        assert_eq!(headers[2], ("webhook-signature", c["signature"].as_str().unwrap().to_string()), "{name}");
        assert_eq!(signature(id, ts, payload, secret).unwrap(), c["signature"].as_str().unwrap(), "{name}");
    }
}

#[test]
fn a_new_id_by_default() {
    let a = sign(b"{}", SECRET, None, 1).unwrap();
    let b = sign(b"{}", SECRET, None, 1).unwrap();
    assert!(a[0].1.starts_with("msg_") && a[0].1.len() == 36, "{}", a[0].1);
    assert_ne!(a[0].1, b[0].1);
}

#[test]
fn refuses_malformed_secrets() {
    let input = Input { id: Some("msg_x".into()), timestamp: Some("1".into()), signature: Some("v1,x".into()) };
    // Failures name the vector by its index: test secrets or not, assertion messages print no secret.
    for (i, secret) in vectors()["badSecrets"].as_array().unwrap().iter().enumerate() {
        let secret = secret.as_str().unwrap();
        assert!(
            matches!(sign(b"{}", secret, None, 1), Err(Error::Other(m)) if m.contains("webhook secret")),
            "badSecrets[{i}]"
        );
        assert!(matches!(check(&input, b"", &[SECRET, secret], 300, 1), Err(Error::Other(_))), "badSecrets[{i}]");
    }
    assert!(matches!(check(&input, b"", &[], 300, 1), Err(Error::Other(m)) if m.contains("no secret")));
}

#[test]
fn checks_like_the_ts_runtime() {
    for c in vectors()["verify"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let h = &c["headers"];
        let input = Input { id: opt(&h["id"]), timestamp: opt(&h["timestamp"]), signature: opt(&h["signature"]) };
        let secrets: Vec<&str> = c["secrets"].as_array().unwrap().iter().map(|s| s.as_str().unwrap()).collect();
        let tolerance = c["tolerance"].as_i64().unwrap_or(300);
        let got =
            check(&input, c["body"].as_str().unwrap().as_bytes(), &secrets, tolerance, c["now"].as_i64().unwrap());
        let got = outcome(got, |d| serde_json::json!({ "ok": true, "id": d.id, "timestamp": d.timestamp }));
        assert_eq!(got, c["expect"], "{name}");
    }
}

/// `MemoryKv` keeps time by the current platform, which the app sets on every request and tests here share: each
/// test that uses one sets it first, so a value never outlives a clock that jumped from 0 to now.
fn clock() {
    fyrqo::platform::set_current(Arc::new(TestPlatform::default()));
}

fn request(body: &str, headers: &[(&str, String)]) -> Ctx {
    let mut req = http::Request::builder().method("POST").uri("/hooks");
    for (k, v) in headers {
        req = req.header(*k, v);
    }
    let (parts, ()) = req.body(()).unwrap().into_parts();
    Ctx::new(
        parts,
        Url::new("http", "localhost", "/hooks"),
        Body::from(body.to_string()),
        Arc::new(TestPlatform::default()),
    )
}

fn signed(body: &str, id: &str, ts: i64) -> Ctx {
    request(body, &sign(body.as_bytes(), SECRET, Some(id), ts).unwrap())
}

#[test]
fn verifies_a_request_and_leaves_its_body() {
    let ctx = signed(r#"{"type":"order.paid","data":{"id":7}}"#, "msg_a", 1000);
    let event = block_on(verify_at(&ctx, &[SECRET], 300, Seen::Off, 1000)).unwrap();
    assert_eq!(event.delivery, Delivery { id: "msg_a".into(), timestamp: 1000 });
    assert_eq!(event.payload["type"], "order.paid");
    assert_eq!(block_on(ctx.text()).unwrap(), r#"{"type":"order.paid","data":{"id":7}}"#);
    // Several header lines read as one, joined as `request.headers.get` joins them.
    let mut ctx = signed("{}", "msg_b", 1000);
    let sig = ctx.headers.get("webhook-signature").unwrap().clone();
    ctx.headers.insert("webhook-signature", "v1,AAAA".parse().unwrap());
    ctx.headers.append("webhook-signature", sig);
    assert!(block_on(verify_at(&ctx, &[SECRET], 300, Seen::Off, 1000)).is_ok());
}

#[test]
fn refuses_a_body_that_is_not_json_without_remembering_it() {
    clock();
    let store = fyrqo::data::MemoryKv::default();
    for _ in 0..2 {
        let r = block_on(verify_at(&signed("not json", "msg_t", 1000), &[SECRET], 300, Seen::Store(&store), 1000));
        assert_eq!(
            outcome(r, |_| Json::Null),
            serde_json::json!({ "status": 400, "message": "Webhook payload is not JSON" })
        );
    }
}

#[test]
fn refuses_replays_in_the_store_given() {
    clock();
    let store = fyrqo::data::MemoryKv::default();
    let run =
        |id: &str, ts: i64, seen: Seen<'_>| block_on(verify_at(&signed("{}", id, ts), &[SECRET], 300, seen, 1000));
    assert!(run("msg_kv", 1000, Seen::Store(&store)).is_ok());
    let again = outcome(run("msg_kv", 1000, Seen::Store(&store)), |_| Json::Null);
    assert_eq!(again, serde_json::json!({ "status": 409, "message": "Webhook already received" }));
    // A sender's retry, signed again with a later timestamp, passes; so does a copy with no replay check.
    assert!(run("msg_kv", 1001, Seen::Store(&store)).is_ok());
    assert!(run("msg_kv", 1000, Seen::Off).is_ok());
    // The key lives until the timestamp leaves the window.
    assert!(!block_on(store.get("fyrqo:webhook:msg_kv:1000")).unwrap().is_nullish());
}

#[test]
fn the_memory_store_is_bounded() {
    let now = 2_000_000;
    let first = Delivery { id: "msg_bound_first".into(), timestamp: now };
    block_on(remember(&first, Seen::Memory, 300, now)).unwrap();
    let max = fyrqo::defaults::WEBHOOK_REPLAY_MAX_ENTRIES;
    for i in 0..max {
        block_on(remember(&Delivery { id: format!("msg_bound_{i}"), timestamp: now }, Seen::Memory, 300, now)).unwrap();
    }
    // Forgotten, so seen as new; the newest is still remembered.
    block_on(remember(&first, Seen::Memory, 300, now)).unwrap();
    let last = Delivery { id: format!("msg_bound_{}", max - 1), timestamp: now };
    assert!(matches!(block_on(remember(&last, Seen::Memory, 300, now)), Err(Error::Http { status: 409, .. })));
}

#[test]
fn compiled_ts_calls() {
    // `await verifyWebhook(ctx.request, [old, secret], { tolerance })`, by the clock.
    let now = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()) as i64;
    let ctx = signed(r#"{"n":1}"#, "msg_compiled", now);
    let secrets =
        Value::array(vec![Value::str("whsec_YW4gb2xkIGtleSBvZiB0aGlydHktdHdvIGJ5dGVzISE="), Value::str(SECRET)]);
    let event = block_on(verify_value(&ctx, &secrets, &Value::Undefined, Store::Memory)).unwrap();
    assert_eq!(event.get("id").to_js_string(), "msg_compiled");
    assert_eq!(event.get("payload").get("n").to_js_string(), "1");
    // The same delivery again: a replay.
    let ctx = signed(r#"{"n":1}"#, "msg_compiled", now);
    assert!(matches!(
        block_on(verify_value(&ctx, &Value::str(SECRET), &Value::Undefined, Store::Memory)),
        Err(Error::Http { status: 409, .. })
    ));
    // `await sign(body, secret, { id, timestamp })`.
    let options = Value::object([
        ("id", Value::str("msg_p5jXN8AQM9LWM0D4loKWxJek")),
        ("timestamp", Value::Number(1_614_265_330.0)),
    ]);
    let headers =
        fyrqo::webhooks::sign_value(&Value::str(r#"{"test": 2432232314}"#), &Value::str(SECRET), &options).unwrap();
    assert_eq!(headers.get("webhook-signature").to_js_string(), "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    assert_eq!(headers.get("webhook-timestamp").to_js_string(), "1614265330");
}

/// What the TS→Rust compiler emits for an endpoint that verifies a delivery and signs one (its test,
/// `packages/fyrqo/test/compiler/rust-webhooks.test.ts`, checks the same calls): it compiles and runs.
#[allow(clippy::redundant_clone)]
async fn f_post(ctx: Arc<Ctx>) -> fyrqo::Result<fyrqo::Response> {
    let v_event: fyrqo::Value = fyrqo::webhooks::verify_value(
        &ctx,
        &fyrqo::Value::array(vec![fyrqo::Value::from(ctx.env("OLD")), fyrqo::Value::from(ctx.env("SECRET"))]),
        &fyrqo::Value::Number(60.0),
        fyrqo::webhooks::Store::Kv,
    )
    .await?;
    let v_headers: fyrqo::Value = fyrqo::webhooks::sign_value(
        &v_event.clone().get("body"),
        &fyrqo::Value::from(ctx.env("SECRET")),
        &fyrqo::Value::object(vec![("id".to_string(), v_event.clone().get("id"))]),
    )?;
    Ok(fyrqo::bridge::json_response(
        &fyrqo::Value::object(vec![
            ("id".to_string(), v_event.clone().get("id")),
            ("h".to_string(), v_headers.clone()),
        ]),
        &fyrqo::Value::Undefined,
    ))
}

#[test]
fn the_compiled_endpoint_runs() {
    let now = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()) as i64;
    let platform = TestPlatform {
        env: [("OLD", "whsec_YW4gb2xkIGtleSBvZiB0aGlydHktdHdvIGJ5dGVzISE="), ("SECRET", SECRET)]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
    };
    let headers = sign(b"{}", SECRET, Some("msg_endpoint"), now).unwrap();
    let mut req = http::Request::builder().method("POST").uri("/hooks");
    for (k, v) in &headers {
        req = req.header(*k, v);
    }
    let (parts, ()) = req.body(()).unwrap().into_parts();
    let mut ctx = Ctx::new(parts, Url::new("http", "localhost", "/hooks"), Body::from("{}"), Arc::new(platform));
    ctx.kv = Some(Arc::new(fyrqo::data::MemoryKv::default()));
    let ctx = Arc::new(ctx);
    // As the app does on every request: `sign`'s default timestamp is the platform's clock.
    fyrqo::platform::set_current(ctx.platform.clone());
    let r = block_on(f_post(ctx.clone())).unwrap();
    let body: Json = serde_json::from_slice(&block_on(r.into_body().bytes(None)).unwrap()).unwrap();
    assert_eq!(body["id"], "msg_endpoint");
    assert_eq!(body["h"]["webhook-id"], "msg_endpoint");
    let signed_at = body["h"]["webhook-timestamp"].as_str().unwrap().parse::<i64>().unwrap();
    assert!((signed_at - now).abs() <= 1, "{signed_at} {now}");
    assert_eq!(body["h"]["webhook-signature"], signature("msg_endpoint", signed_at, b"{}", SECRET).unwrap());
    // The same request again: a replay, found in ctx.kv.
    let (parts, ()) = {
        let mut req = http::Request::builder().method("POST").uri("/hooks");
        for (k, v) in &headers {
            req = req.header(*k, v);
        }
        req.body(()).unwrap().into_parts()
    };
    let mut again = Ctx::new(parts, Url::new("http", "localhost", "/hooks"), Body::from("{}"), ctx.platform.clone());
    again.kv = ctx.kv.clone();
    assert!(matches!(block_on(f_post(Arc::new(again))), Err(Error::Http { status: 409, .. })));
}
