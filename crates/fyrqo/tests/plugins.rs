//! Plugins on the Rust runtime (RFC 0031), matching `packages/fyrqo/test/server/plugins.test.ts`: order, `derive`,
//! rules (the route rules' levels, `null`), what answers before them, routes and the lifecycle.

use futures_executor::block_on;
use fyrqo::app::{Before as HookBefore, LayoutModule, RenderFn, after_fn, before_fn, error_fn, handler_fn, rule_set};
use fyrqo::plugin::{Before, PluginRoute, RunningApp};
use fyrqo::{App, Body, BoxFuture, Ctx, EndpointModule, Plugin, Request, Response, Route, TestPlatform, Value};
use std::sync::{Arc, Mutex};

type Seen = Arc<Mutex<Vec<String>>>;

/// A plugin that records its hooks, the rules they got, and answers when `answer` is set.
struct Recording {
    name: &'static str,
    seen: Seen,
    answer: bool,
}

impl Plugin for Recording {
    fn name(&self) -> &str {
        self.name
    }
    fn derive<'a>(&'a self, _ctx: &'a Arc<Ctx>) -> BoxFuture<'a, fyrqo::Result<Value>> {
        self.seen.lock().unwrap().push(format!("derive {}", self.name));
        let out = Value::object([(format!("from_{}", self.name), Value::str(self.name))]);
        Box::pin(async move { Ok(out) })
    }
    fn before<'a>(&'a self, _ctx: &'a Arc<Ctx>, rule: &'a Value) -> BoxFuture<'a, fyrqo::Result<Before>> {
        self.seen.lock().unwrap().push(format!("before {} {}", self.name, rule_text(rule)));
        let answer = self.answer;
        Box::pin(async move {
            if answer {
                return Ok(Before::Answer(Response::new(Body::from("answered"))));
            }
            Ok(Before::Next(Value::Undefined))
        })
    }
    fn after<'a>(
        &'a self,
        _ctx: &'a Arc<Ctx>,
        _rule: &'a Value,
        mut r: Response,
    ) -> BoxFuture<'a, fyrqo::Result<Response>> {
        self.seen.lock().unwrap().push(format!("after {}", self.name));
        r.headers_mut().append("x-after", self.name.parse().unwrap());
        Box::pin(async move { Ok(r) })
    }
    fn routes(&self) -> Vec<PluginRoute> {
        if self.name != "a" {
            return Vec::new();
        }
        let get = handler_fn(|ctx: Arc<Ctx>| async move {
            Ok(Response::new(Body::from(format!("route {}", ctx.derived("from_a").to_js_string()))))
        });
        vec![PluginRoute { pattern: "/_a".into(), handlers: vec![("GET".into(), get)] }]
    }
    fn on_start<'a>(&'a self, app: &'a RunningApp) -> BoxFuture<'a, fyrqo::Result<()>> {
        self.seen.lock().unwrap().push(format!("start {} {}", self.name, app.env.get("MODE").to_js_string()));
        let name = self.name;
        Box::pin(async move {
            assert!(name != "panics", "no file");
            if name == "fails" { Err(fyrqo::Error::Other("no database".into())) } else { Ok(()) }
        })
    }
    fn on_stop<'a>(&'a self, _app: &'a RunningApp) -> BoxFuture<'a, fyrqo::Result<()>> {
        self.seen.lock().unwrap().push(format!("stop {}", self.name));
        assert!(self.name != "panics at the end", "no disk");
        Box::pin(async { Ok(()) })
    }
}

fn rule_text(rule: &Value) -> String {
    match rule {
        Value::Undefined => "undefined".into(),
        v => serde_json::to_string(v).unwrap(),
    }
}

fn plugin(name: &'static str, seen: &Seen) -> Arc<dyn Plugin> {
    Arc::new(Recording { name, seen: seen.clone(), answer: false })
}

fn render() -> RenderFn {
    Arc::new(|_r, _props| Box::pin(async { Ok(Value::html(String::new())) }))
}

/// `/x`: one layout, one endpoint whose handler reads what the plugins derived. `rules`: its rules as the build
/// resolves them (`RouteRuleSet`, JSON), the plugins' keys among them.
fn route(seen: &Seen, rules: Option<&str>) -> Route {
    let mut r = Route::new("/x");
    let layout_seen = seen.clone();
    r.layouts = vec![Arc::new(LayoutModule {
        render: render(),
        load: None,
        head: None,
        guard: None,
        before: vec![before_fn(move |_ctx: Arc<Ctx>| {
            layout_seen.lock().unwrap().push("before layout".into());
            async { Ok(HookBefore::Next(Value::Undefined)) }
        })],
        after: vec![],
    })];
    if let Some(set) = rules {
        r.rules = rule_set(set);
    }
    let mut e = EndpointModule::default();
    for method in ["GET", "POST"] {
        let handler_seen = seen.clone();
        e.handlers.insert(
            method.into(),
            handler_fn(move |ctx: Arc<Ctx>| {
                handler_seen.lock().unwrap().push(format!("handler {}", ctx.derived("from_a").to_js_string()));
                // `ctx.from_a` of compiled code reads the context's value.
                let compiled = ctx.to_value().get("from_a").to_js_string();
                async move { Ok(Response::new(Body::from(compiled))) }
            }),
        );
    }
    r.endpoint = Some(e);
    r
}

fn req(method: &str, uri: &str) -> Request {
    fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{uri}")).body(Body::Empty).unwrap()
}

fn send(app: &App, method: &str, uri: &str) -> (u16, fyrqo::http::HeaderMap, String) {
    block_on(async {
        let res = app.fetch(req(method, uri), Arc::new(TestPlatform::default())).await;
        let status = res.status().as_u16();
        let headers = res.headers().clone();
        let body = res.into_body().bytes(None).await.unwrap();
        (status, headers, String::from_utf8(body.to_vec()).unwrap())
    })
}

fn taken(seen: &Seen) -> Vec<String> {
    std::mem::take(&mut *seen.lock().unwrap())
}

/// Starts the app as a server does before it accepts connections, and forgets what that recorded.
fn started(app: App, seen: &Seen) -> App {
    block_on(app.start(Value::object(Vec::<(String, Value)>::new()))).unwrap();
    taken(seen);
    app
}

#[test]
fn derive_and_before_in_order_after_in_reverse_around_hooks_layouts_and_the_route() {
    let seen: Seen = Arc::default();
    let hooks_seen = seen.clone();
    let after_seen = seen.clone();
    let app = App::builder()
        .route(route(&seen, None))
        .plugin(plugin("a", &seen))
        .plugin(plugin("b", &seen))
        .before(before_fn(move |_ctx: Arc<Ctx>| {
            hooks_seen.lock().unwrap().push("before hooks".into());
            async { Ok(HookBefore::Next(Value::Undefined)) }
        }))
        .after(after_fn(move |_ctx: Arc<Ctx>, r: Response| {
            after_seen.lock().unwrap().push("after hooks".into());
            async move { Ok(r) }
        }))
        .build()
        .unwrap();
    let app = started(app, &seen);
    let (status, headers, body) = send(&app, "GET", "/x");
    assert_eq!((status, body.as_str()), (200, "a"));
    assert_eq!(
        taken(&seen),
        [
            "derive a",
            "before a undefined",
            "derive b",
            "before b undefined",
            "before hooks",
            "before layout",
            "handler a",
            "after hooks",
            "after b",
            "after a"
        ]
    );
    let after: Vec<&str> = headers.get_all("x-after").iter().map(|v| v.to_str().unwrap()).collect();
    assert_eq!(after, ["b", "a"]);
}

#[test]
fn a_before_that_answers_skips_the_inside_and_the_entered_afters_still_run() {
    let seen: Seen = Arc::default();
    let gate = Arc::new(Recording { name: "gate", seen: seen.clone(), answer: true });
    let app = App::builder()
        .route(route(&seen, None))
        .plugin(plugin("a", &seen))
        .plugin(gate)
        .plugin(plugin("c", &seen))
        .build()
        .unwrap();
    let app = started(app, &seen);
    let (_, _, body) = send(&app, "GET", "/x");
    assert_eq!(body, "answered");
    assert_eq!(
        taken(&seen),
        ["derive a", "before a undefined", "derive gate", "before gate undefined", "after gate", "after a"]
    );
}

#[test]
fn rules_layout_route_method_the_most_specific_wins_and_null_turns_hooks_off() {
    let seen: Seen = Arc::default();
    let app = App::builder()
        // As the build resolves `rules: { a: { n: 1 }, b: { n: 1 } }` on the layout, `{ a: { n: 2 } }` on the endpoint
        // and `{ a: null }` on its POST (packages/fyrqo/test/compiler/rust.test.ts checks that resolution).
        .route(route(
            &seen,
            Some(
                r#"{"methods":{
                  "GET":{"plugins":{"a":{"n":2},"b":{"n":1}},"from":{"a":"x/+server","b":"+layout"}},
                  "POST":{"plugins":{"a":null,"b":{"n":1}},"from":{"a":"x/+server POST","b":"+layout"}}}}"#,
            ),
        ))
        .plugin(plugin("a", &seen))
        .plugin(plugin("b", &seen))
        .build()
        .unwrap();
    let app = started(app, &seen);
    send(&app, "GET", "/x");
    let got = taken(&seen);
    assert!(got.contains(&r#"before a {"n":2}"#.to_string()), "{got:?}");
    assert!(got.contains(&r#"before b {"n":1}"#.to_string()), "{got:?}");
    // POST: `null` on the method turns `a`'s hooks off; its derive still runs (the handler sees its value).
    let (_, headers, body) = send(&app, "POST", "/x");
    assert_eq!(body, "a");
    let got = taken(&seen);
    assert!(got.contains(&"derive a".to_string()));
    assert!(!got.iter().any(|s| s.starts_with("before a") || s == "after a"), "{got:?}");
    let after: Vec<&str> = headers.get_all("x-after").iter().map(|v| v.to_str().unwrap()).collect();
    assert_eq!(after, ["b"]);
}

#[test]
fn plugin_routes_are_served_and_a_taken_url_or_a_name_twice_is_an_error() {
    let seen: Seen = Arc::default();
    let app = App::builder().route(route(&seen, None)).plugin(plugin("a", &seen)).build().unwrap();
    assert_eq!(send(&app, "GET", "/_a").2, "route a");
    let mut clash = Route::new("/_a");
    clash.id = "/_a".into();
    let err = App::builder().route(clash).plugin(plugin("a", &seen)).build().err().unwrap();
    assert!(err.contains("route /_a is /_a's already"), "{err}");
    let err = App::builder().plugin(plugin("b", &seen)).plugin(plugin("b", &seen)).build().err().unwrap();
    assert!(err.contains("listed twice"), "{err}");
    let err = App::builder().made_plugin(Err("the options of plugin x: missing field".into())).build().err().unwrap();
    assert!(err.contains("missing field"));
}

#[test]
fn derive_may_not_take_a_key_ctx_has() {
    struct Bad;
    impl Plugin for Bad {
        fn name(&self) -> &str {
            "bad"
        }
        fn derive<'a>(&'a self, _ctx: &'a Arc<Ctx>) -> BoxFuture<'a, fyrqo::Result<Value>> {
            Box::pin(async { Ok(Value::object([("params", Value::Number(1.0))])) })
        }
    }
    let seen: Seen = Arc::default();
    let app = App::builder().route(route(&seen, None)).plugin(Arc::new(Bad)).build().unwrap();
    assert_eq!(send(&app, "GET", "/x").0, 500);
}

#[test]
fn on_start_in_order_then_hooks_on_stop_in_reverse_once_and_a_failed_start_stops_what_started() {
    let seen: Seen = Arc::default();
    let (start_seen, stop_seen) = (seen.clone(), seen.clone());
    let app = App::builder()
        .plugin(plugin("a", &seen))
        .plugin(plugin("b", &seen))
        .on_start(error_fn(move |_v: Value| {
            start_seen.lock().unwrap().push("start hooks".into());
            async { Ok(Value::Undefined) }
        }))
        .on_stop(error_fn(move |_v: Value| {
            stop_seen.lock().unwrap().push("stop hooks".into());
            async { Ok(Value::Undefined) }
        }))
        .build()
        .unwrap();
    assert!(app.has_lifecycle());
    let env = Value::object([("MODE", Value::str("test"))]);
    block_on(async {
        app.start(env.clone()).await.unwrap();
        app.start(env.clone()).await.unwrap();
        app.stop(env.clone()).await;
        app.stop(env.clone()).await;
    });
    assert_eq!(taken(&seen), ["start a test", "start b test", "start hooks", "stop hooks", "stop b", "stop a"]);

    let app = App::builder().plugin(plugin("a", &seen)).plugin(plugin("fails", &seen)).build().unwrap();
    let err = block_on(app.start(Value::object(Vec::<(String, Value)>::new()))).unwrap_err();
    assert!(err.contains("onStart of plugin fails failed: no database"), "{err}");
    assert_eq!(taken(&seen), ["start a undefined", "start fails undefined", "stop a"]);
    // A host that never called `start`: the request does, and a failed start answers 503.
    let (status, headers, _) = send(&app, "GET", "/x");
    assert_eq!(status, 503);
    assert_eq!(headers.get("retry-after").unwrap(), "5");

    let plain = App::builder().build().unwrap();
    assert!(!plain.has_lifecycle());
}

#[test]
fn a_plugin_that_panics_at_the_start_or_the_end_leaves_the_others_theirs() {
    let seen: Seen = Arc::default();
    let env = Value::object([("MODE", Value::str("test"))]);
    let app = App::builder().plugin(plugin("a", &seen)).plugin(plugin("panics", &seen)).build().unwrap();
    let err = block_on(app.start(env.clone())).unwrap_err();
    assert!(err.contains("onStart of plugin panics failed: it panicked: no file"), "{err}");
    assert_eq!(taken(&seen), ["start a test", "start panics test", "stop a"]);

    let app = App::builder().plugin(plugin("a", &seen)).plugin(plugin("panics at the end", &seen)).build().unwrap();
    block_on(async {
        app.start(env.clone()).await.unwrap();
        app.stop(env).await;
    });
    let stops = taken(&seen).split_off(2);
    assert_eq!(stops, ["stop panics at the end", "stop a"]);
}

#[test]
fn a_failed_on_start_or_init_runs_again_with_the_next_request() {
    // Fails the first time by an error, the second by a panic, as a native hook can.
    let flaky = |runs: Arc<Mutex<u32>>| {
        error_fn(move |_v: Value| {
            let run = {
                let mut n = runs.lock().unwrap();
                *n += 1;
                *n
            };
            async move {
                match run {
                    1 => Err(fyrqo::Error::Other("no database".into())),
                    2 => panic!("no database, and a native hook that panics"),
                    _ => Ok(Value::Undefined),
                }
            }
        })
    };
    for name in ["onStart", "init"] {
        let runs: Arc<Mutex<u32>> = Arc::default();
        let b = App::builder().route(route(&Seen::default(), None));
        let b = if name == "init" { b.init(flaky(runs.clone())) } else { b.on_start(flaky(runs.clone())) };
        let app = b.build().unwrap();
        let answers: Vec<(u16, u32)> = (0..4).map(|_| (send(&app, "GET", "/x").0, *runs.lock().unwrap())).collect();
        assert_eq!(answers, [(503, 1), (503, 2), (200, 3), (200, 3)], "{name}");
    }
}

#[test]
fn the_configs_path_rules_are_the_outermost_level() {
    let seen: Seen = Arc::default();
    let options: fyrqo::AppOptions = serde_json::from_value(serde_json::json!({ "rules": [
        { "path": "/x", "rules": { "plugins": { "a": { "n": 0 }, "b": { "n": 0 } }, "from": { "a": "/x", "b": "/x" } } }
    ] }))
    .unwrap();
    let app = App::builder()
        .options(options)
        .route(route(&seen, Some(r#"{"methods":{"GET":{"plugins":{"b":{"n":3}},"from":{"b":"x/+server"}}}}"#)))
        .plugin(plugin("a", &seen))
        .plugin(plugin("b", &seen))
        .build()
        .unwrap();
    let app = started(app, &seen);
    send(&app, "GET", "/x");
    let got = taken(&seen);
    assert!(got.contains(&r#"before a {"n":0}"#.to_string()), "{got:?}");
    assert!(got.contains(&r#"before b {"n":3}"#.to_string()), "{got:?}");
}

#[test]
fn a_refused_request_runs_nothing_of_the_plugins() {
    let seen: Seen = Arc::default();
    let app = App::builder()
        .route(route(
            &seen,
            Some(
                r#"{"methods":{"POST":{"bodyLimit":2,"from":{"bodyLimit":"x/+server"}},
                     "GET":{"rateLimit":{"name":"x","rule":{"limit":1,"window":60}},"from":{"rateLimit":"x"}}}}"#,
            ),
        ))
        .plugin(plugin("a", &seen))
        .build()
        .unwrap();
    let app = started(app, &seen);
    let big = fyrqo::http::Request::builder()
        .method("POST")
        .uri("http://site.test/x")
        .header("content-length", "7")
        .body(Body::from("too big"))
        .unwrap();
    let status = block_on(app.fetch(big, Arc::new(TestPlatform::default()))).status().as_u16();
    assert_eq!(status, 413);
    assert!(taken(&seen).is_empty());
    assert_eq!(send(&app, "GET", "/x").0, 200);
    assert_eq!(send(&app, "GET", "/x").0, 429);
    let got = taken(&seen);
    assert_eq!(got.iter().filter(|s| s.starts_with("derive a")).count(), 1, "{got:?}");
}

#[test]
fn a_plugin_may_not_take_a_built_in_rule_key_as_its_name() {
    let seen: Seen = Arc::default();
    let err = App::builder().plugin(plugin("cache", &seen)).build().err().unwrap();
    assert!(err.contains("built-in key of `rules`"), "{err}");
}

/// An endpoint at `pattern` whose GET answers `body`, with these resolved rules.
fn answering(pattern: &str, rules: &str, body: &'static str) -> Route {
    let mut r = Route::new(pattern);
    r.rules = rule_set(rules);
    let mut e = EndpointModule::default();
    e.handlers
        .insert("GET".into(), handler_fn(move |_ctx: Arc<Ctx>| async move { Ok(Response::new(Body::from(body))) }));
    r.endpoint = Some(e);
    r
}

#[test]
fn with_security_and_versions_a_401_runs_no_plugin_and_a_picked_version_has_its_rules() {
    let seen: Seen = Arc::default();
    let options: fyrqo::AppOptions = serde_json::from_value(serde_json::json!({ "api": {
        "version": { "header": "Api-Version", "prefix": "", "segment": "v{version}", "default": "1" },
        "security": { "bearer": { "type": "http", "scheme": "bearer" } },
        "securityCheck": "enforce"
    } }))
    .unwrap();
    let secured = fyrqo::schema::Operation { security: Some(vec!["bearer".into()]), ..Default::default() };
    let ops = [("GET /secret".to_string(), secured)].into_iter().collect::<std::collections::HashMap<_, _>>();
    let app = App::builder()
        .options(options)
        .route(answering("/secret", "{}", "secret"))
        .route(answering("/v1/items", r#"{"methods":{"GET":{"plugins":{"a":"v1"},"from":{"a":"v1"}}}}"#, "1"))
        .route(answering("/v2/items", r#"{"methods":{"GET":{"plugins":{"a":"v2"},"from":{"a":"v2"}}}}"#, "2"))
        .operations(ops)
        .plugin(plugin("a", &seen))
        .build()
        .unwrap();
    let app = started(app, &seen);
    assert_eq!(send(&app, "GET", "/secret").0, 401);
    assert!(taken(&seen).is_empty());
    let mut v2 = req("GET", "/items");
    v2.headers_mut().insert("api-version", "2".parse().unwrap());
    let body = block_on(async {
        app.fetch(v2, Arc::new(TestPlatform::default())).await.into_body().bytes(None).await.unwrap()
    });
    assert_eq!(&body[..], b"2");
    assert_eq!(send(&app, "GET", "/items").2, "1");
    let got = taken(&seen);
    assert!(got.contains(&r#"before a "v2""#.to_string()), "{got:?}");
    assert!(got.contains(&r#"before a "v1""#.to_string()), "{got:?}");
}
