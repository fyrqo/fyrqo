//! Body codecs (RFC 0031 §6) where they meet the other features, as `packages/fyrqo/test/server/codecs-together.test.ts`
//! checks them on the TS runtime: `bodyLimit` counts the bytes received before a codec decodes any; a missing
//! credential (401) and a cross-site form (403) are refused before an undecodable body is a 400; with `app.etag` the tag is over the encoded body; the
//! plugins run before the body is decoded and their `after` sees the encoded answer; a version picked by
//! `Api-Version` reads and writes with the app's codecs.

use futures_executor::block_on;
use fyrqo::app::{EndpointModule, handler_fn, rule_set};
use fyrqo::codec::{Codec, data};
use fyrqo::plugin::Before;
use fyrqo::schema::Operation;
use fyrqo::spec::ApiOptions;
use fyrqo::{App, AppOptions, Body, BoxFuture, Ctx, Plugin, Request, Response, Route, TestPlatform, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

const NDJSON: &str = "application/x-ndjson";

/// One JSON value per line, counting its decodes.
#[derive(Default)]
struct Ndjson {
    decoded: Arc<AtomicUsize>,
}

impl Codec for Ndjson {
    fn media_type(&self) -> &str {
        NDJSON
    }
    fn decode(&self, body: &[u8]) -> Result<Value, String> {
        self.decoded.fetch_add(1, Ordering::SeqCst);
        let text = String::from_utf8_lossy(body);
        let mut out = Vec::new();
        for (i, line) in text.split('\n').filter(|l| !l.is_empty()).enumerate() {
            let v: serde_json::Value = serde_json::from_str(line).map_err(|_| format!("line {} is not JSON", i + 1))?;
            out.push(Value::from(v));
        }
        Ok(Value::array(out))
    }
    fn encode(&self, data: &Value) -> Result<Vec<u8>, String> {
        let items = match data {
            Value::Array(a) => a.iter().cloned().collect(),
            v => vec![v.clone()],
        };
        Ok(items.iter().map(|v| format!("{}\n", v.to_json().unwrap_or_default())).collect::<String>().into_bytes())
    }
}

/// `POST <pattern>` declaring a body and returning it as data; `GET <pattern>` returning two lines.
fn lines(pattern: &str, rules: Option<serde_json::Value>) -> Route {
    let mut e = EndpointModule::default();
    e.handlers.insert("POST".into(), handler_fn(|ctx: Arc<Ctx>| async move { Ok(data(ctx.input().get("body"))) }));
    e.handlers.insert(
        "GET".into(),
        handler_fn(|_ctx| async { Ok(data(Value::from(serde_json::json!([{ "n": 1 }, { "n": 2 }])))) }),
    );
    let mut r = Route::new(pattern);
    r.endpoint = Some(e);
    if let Some(rules) = rules {
        r.rules = rule_set(&rules.to_string());
    }
    r
}

fn body_op(security: Option<Vec<String>>) -> Operation {
    Operation { body: Some(serde_json::json!({ "type": "array" })), security, ..Operation::default() }
}

fn req(method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> Request {
    let mut b = http::Request::builder().method(method).uri(format!("http://site.test{path}"));
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::from(body.to_string())).unwrap()
}

/// A body sent in chunks with no `Content-Length`: measured only as it is read.
fn streamed(path: &str, body: &'static str) -> Request {
    let chunks = body
        .as_bytes()
        .chunks(4)
        .map(|c| Ok::<_, fyrqo::body::BoxError>(bytes::Bytes::copy_from_slice(c)))
        .collect::<Vec<_>>();
    let stream = futures_util::stream::iter(chunks);
    http::Request::builder()
        .method("POST")
        .uri(format!("http://site.test{path}"))
        .header("content-type", NDJSON)
        .body(Body::stream(stream))
        .unwrap()
}

fn send(app: &App, r: Request) -> (u16, http::HeaderMap, String) {
    block_on(async {
        let res: Response = app.fetch(r, Arc::new(TestPlatform::default())).await;
        let status = res.status().as_u16();
        let headers = res.headers().clone();
        let body = res.into_body().bytes(None).await.unwrap();
        (status, headers, String::from_utf8_lossy(&body).into_owned())
    })
}

#[test]
fn body_limit_counts_the_bytes_received_and_no_codec_decodes_past_it() {
    let codec = Ndjson::default();
    let decoded = codec.decoded.clone();
    let rules =
        serde_json::json!({ "methods": { "POST": { "bodyLimit": 16, "from": { "bodyLimit": "items POST" } } } });
    let app = App::builder()
        .route(lines("/items", Some(rules)))
        .operations(HashMap::from([("POST /items".to_string(), body_op(None))]))
        .codec(Arc::new(codec))
        .build()
        .unwrap();
    let long = "{\"n\":1}\n{\"n\":2}\n{\"n\":3}\n";
    // A `Content-Length` over the limit: refused on the header.
    let (status, _, body) =
        send(&app, req("POST", "/items", &[("content-type", NDJSON), ("content-length", "24")], long));
    assert_eq!((status, body.contains("Payload Too Large")), (413, true));
    // None: cut at the limit while read, before the codec gets the bytes.
    let (status, h, body) = send(&app, streamed("/items", "{\"n\":1}\n{\"n\":2}\n{\"n\":3}\n"));
    assert_eq!((status, body.contains("Payload Too Large")), (413, true));
    assert_eq!(h.get("connection").and_then(|v| v.to_str().ok()), Some("close"));
    // A JSON body past the limit is a 413 too, not a missing body.
    let (status, _, _) = send(&app, req("POST", "/items", &[("content-type", "application/json")], &"[1]".repeat(9)));
    assert_eq!(status, 413);
    assert_eq!(decoded.load(Ordering::SeqCst), 0);
    // Within it: decoded once and answered.
    let (status, _, body) =
        send(&app, req("POST", "/items", &[("content-type", NDJSON), ("accept", NDJSON)], "{\"n\":1}\n"));
    assert_eq!((status, body.as_str()), (200, "{\"n\":1}\n"));
    assert_eq!(decoded.load(Ordering::SeqCst), 1);
}

#[test]
fn a_missing_credential_is_a_401_before_an_undecodable_body_is_a_400() {
    let api: ApiOptions = serde_json::from_value(serde_json::json!({
        "security": { "bearer": { "type": "http", "scheme": "bearer" } },
        "securityCheck": "enforce"
    }))
    .unwrap();
    let codec = Ndjson::default();
    let decoded = codec.decoded.clone();
    let app = App::builder()
        .options(AppOptions { api: Some(api), ..AppOptions::default() })
        .route(lines("/items", None))
        .operations(HashMap::from([("POST /items".to_string(), body_op(Some(vec!["bearer".into()])))]))
        .codec(Arc::new(codec))
        .build()
        .unwrap();
    let (status, _, _) = send(&app, req("POST", "/items", &[("content-type", NDJSON)], "nope\n"));
    assert_eq!(status, 401);
    assert_eq!(decoded.load(Ordering::SeqCst), 0);
    let (status, _, body) =
        send(&app, req("POST", "/items", &[("content-type", NDJSON), ("authorization", "Bearer t")], "nope\n"));
    assert_eq!(status, 400);
    assert!(body.contains("Invalid application/x-ndjson: line 1 is not JSON"), "{body}");
}

/// A codec for a type of its own name: for a form type, its body is one the CSRF check refuses cross-site.
struct Named(&'static str, Arc<AtomicUsize>);

impl Codec for Named {
    fn media_type(&self) -> &str {
        self.0
    }
    fn decode(&self, _body: &[u8]) -> Result<Value, String> {
        self.1.fetch_add(1, Ordering::SeqCst);
        Err("never".into())
    }
    fn encode(&self, _data: &Value) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }
}

#[test]
fn a_cross_site_form_is_the_csrf_403_before_a_codec_of_its_type_decodes_it() {
    let decoded = Arc::new(AtomicUsize::new(0));
    let app = App::builder()
        .route(lines("/items", None))
        .operations(HashMap::from([("POST /items".to_string(), body_op(None))]))
        .codec(Arc::new(Named("application/x-www-form-urlencoded", decoded.clone())))
        .build()
        .unwrap();
    let headers = [("content-type", "application/x-www-form-urlencoded"), ("origin", "https://elsewhere.test")];
    let (status, _, _) = send(&app, req("POST", "/items", &headers, "nope"));
    assert_eq!((status, decoded.load(Ordering::SeqCst)), (403, 0));
}

#[test]
fn with_etag_the_tag_is_over_the_encoded_body() {
    let options: AppOptions = serde_json::from_value(serde_json::json!({ "etag": true })).unwrap();
    let app = App::builder()
        .options(options)
        .route(lines("/items", None))
        .codec(Arc::new(Ndjson::default()))
        .build()
        .unwrap();
    let (status, h, body) = send(&app, req("GET", "/items", &[("accept", NDJSON)], ""));
    assert_eq!((status, body.as_str()), (200, "{\"n\":1}\n{\"n\":2}\n"));
    // The tag the TS runtime gives the same bytes (codecs-together.test.ts).
    assert_eq!(&h["etag"], &fyrqo::html::etag_bytes(body.as_bytes()));
    assert_eq!(&h["etag"], "W/\"g-1cd7ea8\"");
    let (status, _, _) =
        send(&app, req("GET", "/items", &[("accept", NDJSON), ("if-none-match", "W/\"g-1cd7ea8\"")], ""));
    assert_eq!(status, 304);
    // JSON's tag is JSON's: the answer differs by `Accept`.
    let (_, h, _) = send(&app, req("GET", "/items", &[], ""));
    assert_ne!(&h["etag"], "W/\"g-1cd7ea8\"");
    // Without `app.etag`, none.
    let plain = App::builder().route(lines("/items", None)).codec(Arc::new(Ndjson::default())).build().unwrap();
    assert!(!send(&plain, req("GET", "/items", &[("accept", NDJSON)], "")).1.contains_key("etag"));
}

/// Records what it saw: the body's state when it entered, and the answer's type in its `after`.
struct Watch {
    seen: Arc<Mutex<Vec<String>>>,
    refuse: bool,
}

impl Plugin for Watch {
    fn name(&self) -> &str {
        "watch"
    }
    fn before<'a>(&'a self, ctx: &'a Arc<Ctx>, _rule: &'a Value) -> BoxFuture<'a, fyrqo::Result<Before>> {
        // The body is not decoded yet: `route()`'s input is not set.
        self.seen.lock().unwrap().push(format!("before input={}", ctx.input().get("body").to_js_string()));
        let refuse = self.refuse;
        Box::pin(async move {
            Ok(if refuse {
                Before::Answer(fyrqo::json_status(&"refused", 403))
            } else {
                Before::Next(Value::Undefined)
            })
        })
    }
    fn after<'a>(
        &'a self,
        _ctx: &'a Arc<Ctx>,
        _rule: &'a Value,
        r: Response,
    ) -> BoxFuture<'a, fyrqo::Result<Response>> {
        let ty = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        self.seen.lock().unwrap().push(format!("after {ty}"));
        Box::pin(async move { Ok(r) })
    }
}

#[test]
fn plugins_run_before_the_body_is_decoded_and_their_after_sees_the_encoded_answer() {
    for refuse in [false, true] {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let codec = Ndjson::default();
        let decoded = codec.decoded.clone();
        let app = App::builder()
            .route(lines("/items", None))
            .operations(HashMap::from([("POST /items".to_string(), body_op(None))]))
            .codec(Arc::new(codec))
            .plugin(Arc::new(Watch { seen: seen.clone(), refuse }))
            .build()
            .unwrap();
        block_on(app.start(Value::object(Vec::<(String, Value)>::new()))).unwrap();
        let (status, _, _) =
            send(&app, req("POST", "/items", &[("content-type", NDJSON), ("accept", NDJSON)], "{\"n\":1}\n"));
        let seen = seen.lock().unwrap().clone();
        if refuse {
            // Refused before the body is read: the codec never ran.
            assert_eq!((status, decoded.load(Ordering::SeqCst)), (403, 0));
            assert_eq!(seen, ["before input=undefined", "after application/json; charset=utf-8"]);
        } else {
            assert_eq!((status, decoded.load(Ordering::SeqCst)), (200, 1));
            assert_eq!(seen, ["before input=undefined", format!("after {NDJSON}").as_str()]);
        }
    }
}

#[test]
fn a_version_picked_by_its_header_reads_and_writes_with_the_codecs() {
    let api: ApiOptions = serde_json::from_value(serde_json::json!({
        "version": { "header": "Api-Version", "prefix": "", "segment": "v{version}" }
    }))
    .unwrap();
    let app = App::builder()
        .options(AppOptions { api: Some(api), ..AppOptions::default() })
        .route(lines("/v1/items", None))
        .route(lines("/v2/items", None))
        .operations(HashMap::from([
            (
                "POST /v1/items".to_string(),
                Operation { body: Some(serde_json::json!({ "type": "string" })), ..Operation::default() },
            ),
            ("POST /v2/items".to_string(), body_op(None)),
        ]))
        .codec(Arc::new(Ndjson::default()))
        .build()
        .unwrap();
    let post = |version: &str| {
        send(
            &app,
            req(
                "POST",
                "/items",
                &[("content-type", NDJSON), ("accept", NDJSON), ("api-version", version)],
                "{\"n\":1}\n",
            ),
        )
    };
    // v2 takes a list: the decoded lines pass its schema, and the answer is NDJSON.
    let (status, h, body) = post("2");
    assert_eq!((status, body.as_str(), h["content-type"].to_str().unwrap()), (200, "{\"n\":1}\n", NDJSON));
    let vary: Vec<&str> = h.get_all("vary").iter().map(|v| v.to_str().unwrap()).collect();
    assert!(vary.iter().any(|v| v.contains("Accept")) && vary.iter().any(|v| v.contains("Api-Version")), "{vary:?}");
    // v1 takes a string: the same decoded body fails its own schema.
    let (status, _, _) = post("1");
    assert_eq!(status, 400);
}

/// `GET /cached` with `revalidate`: data, counted, so a copy shows which render it is.
fn cached_app() -> App {
    let renders = Arc::new(AtomicUsize::new(0));
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "GET".into(),
        handler_fn(move |_ctx| {
            let n = renders.fetch_add(1, Ordering::SeqCst) + 1;
            async move { Ok(data(Value::from(serde_json::json!([{ "n": n }])))) }
        }),
    );
    let mut r = Route::new("/cached");
    r.endpoint = Some(e);
    let rules = serde_json::json!({ "methods": { "GET": { "revalidate": { "after": 60 }, "from": { "revalidate": "cached GET" } } } });
    r.rules = rule_set(&rules.to_string());
    App::builder().route(r).codec(Arc::new(Ndjson::default())).build().unwrap()
}

fn seen(app: &App, accept: Option<&str>) -> (String, String, String) {
    let headers: Vec<(&str, &str)> = accept.map(|a| vec![("accept", a)]).unwrap_or_default();
    let (_, h, body) = send(app, req("GET", "/cached", &headers, ""));
    let text = |n: &str| h.get(n).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    (text("content-type"), text("vary"), body)
}

fn as_json(n: u32) -> (String, String, String) {
    ("application/json; charset=utf-8".into(), "Accept".into(), format!("[{{\"n\":{n}}}]"))
}

fn as_lines(n: u32) -> (String, String, String) {
    (NDJSON.into(), "Accept".into(), format!("{{\"n\":{n}}}\n"))
}

#[test]
fn the_response_cache_keeps_a_copy_per_type_accept_picks_json_first() {
    let app = cached_app();
    assert_eq!(seen(&app, None), as_json(1));
    assert_eq!(seen(&app, Some(NDJSON)), as_lines(2));
    // Each from its own copy now.
    assert_eq!(seen(&app, Some("application/json")), as_json(1));
    assert_eq!(seen(&app, Some(NDJSON)), as_lines(2));
}

#[test]
fn the_response_cache_keeps_a_copy_per_type_accept_picks_the_codec_type_first() {
    let app = cached_app();
    assert_eq!(seen(&app, Some(NDJSON)), as_lines(1));
    assert_eq!(seen(&app, None), as_json(2));
    assert_eq!(seen(&app, Some(NDJSON)), as_lines(1));
    // Accept that names no type: the 406, answered alone (render 3), never a copy.
    let (status, _, _) = send(&app, req("GET", "/cached", &[("accept", "text/html")], ""));
    assert_eq!(status, 406);
    assert_eq!(seen(&app, Some(NDJSON)), as_lines(1));
}

/// The contract `codecs-together.test.ts` checks too: a `route()`'s own `after` sees the encoded answer.
#[test]
fn a_routes_own_after_sees_the_encoded_answer() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = seen.clone();
    let after = fyrqo::app::after_fn(move |_ctx: Arc<Ctx>, r: Response| {
        let length = match r.body() {
            Body::Full(b) => b.len(),
            _ => 0,
        };
        let ty = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        s.lock().unwrap().push(format!("{} {ty} {length}", r.status().as_u16()));
        async move { Ok(r) }
    });
    let handler = handler_fn(|_ctx| async { Ok(data(Value::from(serde_json::json!([{ "n": 1 }, { "n": 2 }])))) });
    let mut e = EndpointModule::default();
    e.handlers.insert("GET".into(), fyrqo::app::with_hooks(handler, vec![], vec![after]));
    let mut r = Route::new("/after");
    r.endpoint = Some(e);
    let app = App::builder().route(r).codec(Arc::new(Ndjson::default())).build().unwrap();
    for accept in [NDJSON, "application/json"] {
        send(&app, req("GET", "/after", &[("accept", accept)], ""));
    }
    assert_eq!(*seen.lock().unwrap(), ["200 application/x-ndjson 16", "200 application/json; charset=utf-8 17"]);
}
