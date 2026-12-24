//! The values the runtime hands to an app's compiled code are what the TypeScript server gives: a `URL`, the stores
//! and the environment of `onStart` and `init`, the context of `handleError`, a page's props, and `null` for a
//! missing key. What the compiler refuses to read is in `packages/fyrqo/test/compiler/rust-values.test.ts`.

use futures_executor::block_on;
use fyrqo::answers::caught;
use fyrqo::app::{Boundary, Fallback, error_fn, handler_fn};
use fyrqo::data::{KvCalls, KvStore, MemoryKv, scalars};
use fyrqo::jobs::job_fn;
use fyrqo::js::{add, loose_eq, passed_on, strict_eq};
use fyrqo::url::{Url, search_param_of, search_params_of};
use fyrqo::{App, Body, BoxFuture, Ctx, EndpointModule, PageModule, Platform, Request, Route, TestPlatform, Value};
use std::sync::{Arc, Mutex};

type Seen = Arc<Mutex<Vec<Value>>>;

fn empty() -> Value {
    Value::object(Vec::<(String, Value)>::new())
}

/// A host that keeps what runs after the answer.
#[derive(Default)]
struct Host {
    env: TestPlatform,
    tasks: Mutex<Vec<BoxFuture<'static, ()>>>,
}

impl Platform for Host {
    fn env(&self, name: &str) -> Option<String> {
        self.env.env(name)
    }
    fn env_value(&self) -> Value {
        self.env.env_value()
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.tasks.lock().unwrap().push(task);
    }
    fn now_ms(&self) -> f64 {
        self.env.now_ms()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.env.sleep(ms)
    }
}

fn send(app: &App, uri: &str, env: &[(&str, &str)]) -> (u16, String) {
    let builder = fyrqo::http::Request::builder().uri(uri).header("accept", "text/html");
    let request: Request = builder.body(Body::Empty).unwrap();
    let env = env.iter().map(|(name, value)| ((*name).to_string(), (*value).to_string())).collect();
    let host = Arc::new(Host { env: TestPlatform { env }, ..Host::default() });
    block_on(async {
        let response = app.fetch(request, host.clone()).await;
        let status = response.status().as_u16();
        let body = response.into_body().bytes(None).await.unwrap();
        let tasks = std::mem::take(&mut *host.tasks.lock().unwrap());
        futures_util::future::join_all(tasks).await;
        (status, String::from_utf8(body.to_vec()).unwrap())
    })
}

fn route(pattern: &str, page: PageModule) -> Route {
    Route { page: Some(page), ..Route::new(pattern) }
}

#[test]
fn a_url_is_a_value_with_the_plain_fields_and_its_address_as_text() {
    let url = Url::new("https", "shop.example:8443", "/a?q=1&q=2&e=").to_value();
    let href = "https://shop.example:8443/a?q=1&q=2&e=";
    assert_eq!(url.type_of(), "object");
    assert!(url.truthy());
    assert_eq!(url.get("port").to_js_string(), "8443");
    // `String(url)`, `${url}`, `url + ''`, JSON and an island's props.
    assert_eq!(url.to_js_string(), href);
    assert_eq!(add(&Value::str("at "), &url).to_js_string(), format!("at {href}"));
    let props = Value::object([("url", url.clone())]);
    let json = format!(r#"{{"url":"{href}"}}"#);
    assert_eq!(props.to_json().unwrap(), json);
    assert_eq!(props.to_json_value().to_string(), json);
    assert_eq!(serde_json::to_string(&props).unwrap(), json);
    // As the TypeScript side serializes one, for the browser's state and in the session, and read back from there.
    let form = fyrqo::serial::stringify(&url).unwrap();
    assert_eq!(form, format!(r#"[["URL","{href}"]]"#));
    let read = |form: &str| fyrqo::serial::parse(&serde_json::from_str(form).unwrap());
    assert_eq!(read(&form).unwrap().get("port").to_js_string(), "8443");
    // An address that a request's can't be is an error, never another address.
    for other in ["https://a:b@h.dev/", "https://h.dev/#top", "mailto:a@h.dev"] {
        assert!(read(&format!(r#"[["URL","{other}"]]"#)).is_err(), "{other}");
    }
    // An element takes no object as an attribute's value.
    assert_eq!(fyrqo::html::attr("href", &url), "");
    // Compared as objects are: itself, and no other of the same address.
    assert!(strict_eq(&url, &url.clone()));
    // `ctx.url === ctx.url`: two reads of one URL. Another address is another URL, and text is only loosely equal.
    let again = Url::new("https", "shop.example:8443", "/a?q=1&q=2&e=").to_value();
    assert!(strict_eq(&url, &again));
    assert!(!strict_eq(&url, &Url::new("https", "shop.example:8443", "/a").to_value()));
    assert!(!strict_eq(&url, &url.get("href")));
    assert!(loose_eq(&url, &url.get("href")) && loose_eq(&url.get("href"), &url));

    let param = |name: &str| search_param_of(&url, &Value::str(name)).unwrap();
    assert_eq!(param("q").to_js_string(), "1");
    assert_eq!(param("e").to_js_string(), "");
    assert!(matches!(param("none"), Value::Null));
    // A wrong use throws: a check on `undefined` would pass.
    assert!(search_params_of(&url).unwrap_err().to_string().contains("url.searchParams.get(name)"));
    assert!(search_param_of(&Value::str(href), &Value::str("q")).is_err());
    let own = Value::object([("searchParams", Value::Number(1.0))]);
    assert_eq!(search_params_of(&own).unwrap().to_js_string(), "1");
}

#[test]
fn an_error_as_text_is_its_name_and_message() {
    let text = |error: fyrqo::Error| caught(error).to_js_string();
    assert_eq!(text(fyrqo::other("database down")), "Error: database down");
    assert_eq!(text(fyrqo::redirect("/", 303)), "[object Response]");
    // `error(404)` is an `Error` by name, with its status.
    assert_eq!(text(fyrqo::error(404, "no such order")), "Error: no such order");
    assert_eq!(caught(fyrqo::error(404, "no such order")).get("status").to_js_string(), "404");
}

/// A driver that gives `undefined` for a key it lacks.
struct Forgetful;

impl KvStore for Forgetful {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<Value>> {
        let found = if key == "a" { Value::Number(0.0) } else { Value::Undefined };
        Box::pin(async move { Ok(found) })
    }
    fn set<'a>(&'a self, _: &'a str, _: &'a Value, _: Option<f64>) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async { Ok(()) })
    }
    fn delete<'a>(&'a self, _: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async { Ok(()) })
    }
}

#[test]
fn a_missing_key_is_null_whatever_the_driver_gives() {
    let get = |key: &str| block_on(KvCalls(&Forgetful).get(&Value::str(key))).unwrap();
    assert!(matches!(get("none"), Value::Null));
    assert_eq!(get("a").to_js_string(), "0");
}

#[test]
fn a_value_that_is_no_json_is_refused_with_its_key() {
    let refused = block_on(MemoryKv::new().set("started", &Value::Undefined, None)).unwrap_err();
    assert_eq!(refused.to_string(), r#"ctx.kv.set("started"): the value is not JSON-serializable"#);
}

#[test]
fn a_statement_takes_no_array_object_or_url() {
    let refused = |v: Value| scalars(&[Value::Null, v]).is_err();
    for v in [Value::array(vec![]), empty(), Url::new("http", "h", "/").to_value()] {
        assert!(refused(v));
    }
    for v in [Value::Undefined, Value::Bool(true), Value::Number(1.0), Value::str("[]")] {
        assert!(!refused(v));
    }
}

#[test]
fn on_start_and_on_stop_reach_the_stores_and_the_environment() {
    let (kv, named) = (Arc::new(MemoryKv::new()), Arc::new(MemoryKv::new()));
    let hook = |key: &'static str| {
        job_fn(move |ctx: Arc<Ctx>, app: Value| async move {
            ctx.kv_set(&Value::str(key), &app.get("env").get("MODE"), &empty()).await?;
            ctx.kvs("cache")?.set(&Value::str(key), &Value::Bool(true), &empty()).await
        })
    };
    let app = App::builder()
        .kv(kv.clone())
        .named_kv("cache", named.clone())
        .on_start_ctx(hook("start"))
        .on_stop_ctx(hook("stop"))
        .build()
        .unwrap();
    let env = |mode: &str| Value::object([("MODE", Value::str(mode))]);
    let read = |kv: &MemoryKv, key: &str| block_on(kv.get(key)).unwrap().to_js_string();
    block_on(app.start(env("live"))).unwrap();
    assert_eq!([read(&kv, "start"), read(&named, "start")], ["live", "true"]);
    assert_eq!(read(&kv, "stop"), "null");
    block_on(app.stop(env("done")));
    assert_eq!([read(&kv, "stop"), read(&named, "stop")], ["done", "true"]);
}

#[test]
fn a_host_that_starts_with_the_first_request_gives_its_environment_once() {
    let seen: Seen = Arc::default();
    let (start, init) = (seen.clone(), seen.clone());
    let app = App::builder()
        .on_start(error_fn(move |app| {
            start.lock().unwrap().push(app);
            async { Ok(Value::Undefined) }
        }))
        .init(error_fn(move |input| {
            init.lock().unwrap().push(input);
            async { Ok(Value::Undefined) }
        }))
        .build()
        .unwrap();
    send(&app, "http://h.dev/", &[("KEY", "k1")]);
    send(&app, "http://h.dev/", &[("KEY", "k2")]);
    let env: Vec<_> = seen.lock().unwrap().iter().map(|v| v.to_json().unwrap()).collect();
    assert_eq!(env, [r#"{"env":{"KEY":"k1"}}"#, r#"{"env":{"KEY":"k1"}}"#]);
}

#[test]
fn handle_error_gets_the_context_of_the_request_that_failed() {
    let seen: Seen = Arc::default();
    let sink = seen.clone();
    let mut failing = Route::new("/orders/[id]");
    let mut endpoint = EndpointModule::default();
    endpoint.handlers.insert(
        "GET".into(),
        handler_fn(|ctx: Arc<Ctx>| async move {
            ctx.set_local("user", Value::str("ada"));
            Err(fyrqo::other("database down"))
        }),
    );
    failing.endpoint = Some(endpoint);
    let kv = Arc::new(MemoryKv::new());
    let app = App::builder()
        .route(failing)
        .kv(kv.clone())
        .on_error_ctx(job_fn(move |ctx: Arc<Ctx>, failure: Value| {
            let sink = sink.clone();
            async move {
                ctx.kv_set(&Value::str("last"), &failure.get("error").get("message"), &empty()).await?;
                sink.lock().unwrap().extend([ctx.to_value(), ctx.query("q").into(), failure]);
                Ok(Value::Undefined)
            }
        }))
        .build()
        .unwrap();
    assert_eq!(send(&app, "http://h.dev:81/orders/7?q=1", &[]).0, 500);
    let seen = seen.lock().unwrap();
    let [ctx, query, failure] = &seen[..] else { panic!("{}", seen.len()) };
    assert_eq!(ctx.get("params").get("id").to_js_string(), "7");
    assert_eq!(ctx.get("url").get("port").to_js_string(), "81");
    assert_eq!(ctx.get("locals").get("user").to_js_string(), "ada");
    assert_eq!(ctx.get("route").get("id").to_js_string(), "/orders/[id]");
    assert_eq!(query.to_js_string(), "1");
    assert_eq!(failure.get("ctx").get("url").to_js_string(), "http://h.dev:81/orders/7?q=1");
    assert_eq!(block_on(kv.get("last")).unwrap().to_js_string(), "database down");
}

#[test]
fn a_page_and_an_error_page_get_the_url_and_come_to_life_at_load() {
    let page = |name: &'static str| {
        PageModule::new(Arc::new(move |r: fyrqo::Render, props: Value| {
            Box::pin(async move {
                let host = props.get("url").get("host").to_js_string();
                r.island("/view.tsx", name, props, move |_| async move { Ok(Value::str(host)) }, None).await
            })
        }))
    };
    let missing = Arc::new(Boundary { page: page("Missing"), layouts: vec![] });
    let manifest = serde_json::json!({ "islands": { "/view.tsx": "/view.js" }, "loader": "" });
    let app = App::builder()
        .manifest(serde_json::from_value(manifest).unwrap())
        .route(route("/p", page("Page")))
        .fallback(Fallback { pattern: "/".into(), error: None, not_found: Some(missing) })
        .build()
        .unwrap();
    let island = |uri: &str| {
        let (_, html) = send(&app, uri, &[]);
        let start = html.find("<fyrqo-island").expect(&html);
        html[start..html.find("</fyrqo-island>").unwrap()].replace("&quot;", "'").replace("&amp;", "&")
    };
    assert_eq!(
        island("http://h.dev:81/p?a=1&b=2"),
        r#"<fyrqo-island data-c="/view.js" data-e="Page" data-p="{'params':{},'url':'http://h.dev:81/p?a=1&b=2'}" data-s="load" data-u="1">h.dev:81"#
    );
    let missing = island("http://h.dev/none");
    assert!(missing.contains(r#"data-e="Missing" data-p="{'status':404,"#), "{missing}");
    assert!(missing.contains(r#"'url':'http://h.dev/none',"#), "{missing}");
    assert!(missing.contains(r#"" data-s="load" data-u="1">"#), "{missing}");
}

#[test]
fn an_option_that_a_host_would_not_get_is_an_error() {
    let options = |entries: &[(&str, Value)]| Value::object(entries.iter().map(|(k, v)| (*k, v.clone())));
    let ttl = |value: &Value| passed_on(value, "expirationTtl").map(|v| v.to_js_string()).map_err(|e| e.to_string());
    assert_eq!(ttl(&options(&[("expirationTtl", Value::Number(60.0))])), Ok("60".into()));
    // Nothing given, and an option that is `undefined`, as in JavaScript.
    assert_eq!(ttl(&Value::Undefined), Ok("undefined".into()));
    assert_eq!(ttl(&Value::Null), Ok("undefined".into()));
    assert_eq!(ttl(&options(&[("metadata", Value::Undefined)])), Ok("undefined".into()));
    let refused = ttl(&options(&[("expirationTtl", Value::Number(60.0)), ("metadata", Value::Null)])).unwrap_err();
    assert!(refused.contains("`metadata`") && refused.contains("`expirationTtl`"), "{refused}");
}
