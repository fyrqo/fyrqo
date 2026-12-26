//! A returned answer counts like a thrown one on the Rust runtime: `error()` and `redirect()` given as values
//! (`fyrqo::answers::caught`, what portable code returns) wherever the runtime takes a value back from the app. The
//! TS runtime's are in `packages/fyrqo/test/server/returned-answers.test.ts`.

use futures_executor::block_on;
use fyrqo::answers::{Exit, caught, data_of, given, raised, thrown, unless_error};
use fyrqo::app::{
    Before, BeforeFn, LayoutModule, LoadFn, RenderFn, after_fn, before_fn, error_fn, handler_fn, head_fn, load_fn,
    with_hooks,
};
use fyrqo::jobs::{self, Jobs};
use fyrqo::plugin::Plugin;
use fyrqo::realtime::{Channel, connect, handler_fn as channel_fn};
use fyrqo::{
    App, AppOptions, Body, BoxFuture, Ctx, EndpointModule, Error, PageModule, Platform, Request, Response, Route,
    TestPlatform, Value,
};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// What a function of the app gives: an `Err` when it throws, an error value when it returns one.
type Give = fn() -> fyrqo::Result<Value>;

fn text(v: &Value, key: &str) -> String {
    v.get(key).to_js_string()
}

fn denied() -> Error {
    fyrqo::error(403, "Members only")
}
fn login() -> Error {
    fyrqo::redirect("/login", 303)
}

/// Each answer, thrown and returned.
const ANSWERS: [(&str, Give, Give); 2] =
    [("error", || Err(denied()), || Ok(caught(denied()))), ("redirect", || Err(login()), || Ok(caught(login())))];

fn load(give: Give) -> LoadFn {
    load_fn(move |_ctx: Arc<Ctx>| async move { give() })
}

fn before(give: Give) -> BeforeFn {
    before_fn(move |_ctx: Arc<Ctx>| async move { Ok(Before::Next(give()?)) })
}

fn render(tag: &'static str) -> RenderFn {
    Arc::new(move |_r, props| {
        let html = format!("<{tag}>{}{}</{tag}>", text(&props, "data"), fyrqo::html::esc(&props.get("children")));
        Box::pin(async move { Ok(Value::html(html)) })
    })
}

/// A plugin whose `derive` or `before` gives an answer.
struct Refusing {
    derive: Option<Give>,
    before: Option<Give>,
}

impl Plugin for Refusing {
    fn name(&self) -> &str {
        "refusing"
    }
    fn derive<'a>(&'a self, _ctx: &'a Arc<Ctx>) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async { self.derive.map_or(Ok(Value::Undefined), |give| give()) })
    }
    fn before<'a>(&'a self, _ctx: &'a Arc<Ctx>, _rule: &'a Value) -> BoxFuture<'a, fyrqo::Result<Before>> {
        Box::pin(async { self.before.map_or(Ok(Value::Undefined), |give| give()).map(Before::Next) })
    }
}

/// The places that take a value back, on one page and one endpoint under one layout.
const PLACES: [&str; 13] = [
    "plugin derive",
    "plugin before",
    "page guard",
    "layout guard",
    "endpoint guard",
    "app before",
    "layout before",
    "route before",
    "method before",
    "loader",
    "layout loader",
    "action",
    "head",
];

fn app(place: &str, give: Give) -> App {
    let at = |here: &str| (place == here).then_some(give);
    let mut layout = LayoutModule {
        render: render("main"),
        load: at("layout loader").map(load),
        head: None,
        guard: at("layout guard").map(load),
        before: at("layout before").map(before).into_iter().collect(),
        after: vec![],
    };
    layout.head = Some(head_fn(|_v| Ok(Value::object([("title", Value::str("Site"))]))));
    let layouts = vec![Arc::new(layout)];

    let mut page = PageModule::new(render("article"));
    page.guard = at("page guard").map(load);
    page.load = at("loader").map(load);
    page.action = Some(at("action").map_or_else(|| load(|| Ok(Value::Undefined)), load));
    page.head = at("head").map(|give| head_fn(move |_v| give()));
    let mut route = Route::new("/page");
    route.page = Some(page);
    route.layouts = layouts.clone();

    let get = handler_fn(|_ctx: Arc<Ctx>| async { Ok(fyrqo::response::text("went on", 200)) });
    let own = at("method before").map(before).into_iter().collect();
    let endpoint = EndpointModule {
        handlers: [("GET".to_string(), with_hooks(get, own, vec![]))].into_iter().collect(),
        guard: at("endpoint guard").map(load),
        before: at("route before").map(before).into_iter().collect(),
        ..EndpointModule::default()
    };
    let mut api = Route::new("/api");
    api.endpoint = Some(endpoint);
    api.layouts = layouts;

    let mut b = App::builder().route(route).route(api);
    if let Some(give) = at("app before") {
        b = b.before(before(give));
    }
    let plugin = Refusing { derive: at("plugin derive"), before: at("plugin before") };
    if plugin.derive.or(plugin.before).is_some() {
        b = b.plugin(Arc::new(plugin));
    }
    b.build().unwrap()
}

fn request(method: &str, uri: &str) -> Request {
    fyrqo::http::Request::builder()
        .method(method)
        .uri(format!("http://site.test{uri}"))
        .header("accept", "text/html,application/json")
        .body(Body::Empty)
        .unwrap()
}

/// The status, the `Location` and the body of a response.
async fn read(r: Response) -> (u16, Option<String>, String) {
    let location = r.headers().get("location").map(|v| v.to_str().unwrap().to_string());
    let status = r.status().as_u16();
    (status, location, String::from_utf8(r.into_body().bytes(None).await.unwrap().to_vec()).unwrap())
}

fn answer(place: &str, give: Give) -> (u16, Option<String>, String) {
    let (method, uri) = match place {
        "endpoint guard" | "route before" | "method before" => ("GET", "/api"),
        "action" => ("POST", "/page"),
        _ => ("GET", "/page"),
    };
    block_on(async {
        read(app(place, give).fetch(request(method, uri), Arc::new(TestPlatform::default())).await).await
    })
}

#[test]
fn an_answer_counts_the_same_returned_or_thrown_in_every_place() {
    for place in PLACES {
        for (name, throws, returns) in ANSWERS {
            let returned = answer(place, returns);
            assert_eq!(returned, answer(place, throws), "{place}, {name}");
            let (status, location) = if name == "error" { (403, None) } else { (303, Some("/login".to_string())) };
            assert_eq!((returned.0, &returned.1), (status, &location), "{place}, {name}");
            let body = returned.2;
            assert!(!body.contains("went on") && !body.contains("<article>"), "{place}, {name}: {body}");
        }
        // Nothing given: the request goes on.
        assert_eq!(answer(place, || Ok(Value::Undefined)).0, 200, "{place}");
    }
}

/// An error that answers nothing refuses where the app decides, and is data where it gives data.
#[test]
fn any_error_a_guard_or_a_hook_returns_refuses() {
    for place in PLACES.into_iter().filter(|place| !place.contains("load") && *place != "action") {
        assert_eq!(answer(place, || Ok(caught(fyrqo::other("no database")))).0, 500, "{place}");
    }
    let (status, _, body) = answer("loader", || Ok(caught(fyrqo::other("kept"))));
    assert_eq!((status, body.contains("<article>Error: kept</article>")), (200, true), "{body}");
}

/// A redirect a `before` hook returns is its answer: the `after` hooks run on it, as on any.
#[test]
fn after_hooks_run_on_a_redirect_a_before_hook_returns() {
    let mut endpoint = EndpointModule::default();
    endpoint.handlers.insert("GET".into(), handler_fn(|_ctx: Arc<Ctx>| async { Ok(fyrqo::response::text("no", 200)) }));
    endpoint.before = vec![before(|| Ok(caught(login())))];
    endpoint.after = vec![after_fn(|_ctx: Arc<Ctx>, mut r: Response| async move {
        r.headers_mut().insert("x-after", "ran".parse().unwrap());
        Ok(r)
    })];
    let mut route = Route::new("/x");
    route.endpoint = Some(endpoint);
    let app = App::builder().route(route).build().unwrap();
    let res = block_on(app.fetch(request("GET", "/x"), Arc::new(TestPlatform::default())));
    assert_eq!((res.status().as_u16(), res.headers()["location"].to_str().unwrap()), (303, "/login"));
    assert_eq!(res.headers()["x-after"], "ran");
}

/// A method's own `after` hooks see what its handler returned. An error goes to the route's, and those outside it.
#[test]
fn a_methods_after_hooks_run_for_a_returned_answer_only() {
    let mark = |name: &'static str| {
        after_fn(move |_ctx: Arc<Ctx>, mut r: Response| async move {
            r.headers_mut().append("x-after", name.parse().unwrap());
            Ok(r)
        })
    };
    for (fails, want) in [(false, "method,route"), (true, "route")] {
        let get = handler_fn(move |_ctx: Arc<Ctx>| async move {
            if fails { Err(denied()) } else { Ok(fyrqo::response::text("ok", 200)) }
        });
        let mut endpoint = EndpointModule::default();
        endpoint.handlers.insert("GET".into(), with_hooks(get, vec![], vec![mark("method")]));
        endpoint.after = vec![mark("route")];
        let mut route = Route::new("/x");
        route.endpoint = Some(endpoint);
        let app = App::builder().route(route).build().unwrap();
        let res = block_on(app.fetch(request("GET", "/x"), Arc::new(TestPlatform::default())));
        let seen: Vec<_> = res.headers().get_all("x-after").iter().map(|v| v.to_str().unwrap()).collect();
        assert_eq!(seen.join(","), want);
    }
}

/// `return defer(…)` from a guard is what it settles to, never a value that lets the request through.
#[test]
fn a_deferred_answer_is_waited_for() {
    let deny: Give = || Ok(fyrqo::js::defer_value(async { Ok(Value::Bool(false)) }));
    assert_eq!(answer("page guard", deny).0, 403);
    for place in ["page guard", "app before", "loader"] {
        let refuse: Give = || Ok(fyrqo::js::defer_value(async { Ok(caught(denied())) }));
        assert_eq!(answer(place, refuse).0, 500, "{place}");
    }
    let (_, _, body) = answer("loader", || Ok(fyrqo::js::defer_value(async { Ok(Value::str("late")) })));
    assert!(body.contains("<article>late</article>"), "{body}");
}

#[test]
fn a_refusing_guard_is_audited_returned_or_thrown() {
    let gives: [(Give, u16); 5] = [
        (|| Ok(Value::Bool(false)), 403),
        (|| Err(denied()), 403),
        (|| Ok(caught(denied())), 403),
        (|| Err(login()), 303),
        (|| Ok(caught(login())), 303),
    ];
    for (give, status) in gives {
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = seen.clone();
        let mut route = Route::new("/admin");
        let mut page = PageModule::new(render("p"));
        page.guard = Some(load(give));
        route.page = Some(page);
        let app = App::builder()
            .route(route)
            .audit(error_fn(move |entry| {
                let details = entry.get("details");
                let line = [text(&entry, "event"), text(&details, "route"), text(&details, "status")].join(" ");
                sink.lock().unwrap().push(line);
                async { Ok(Value::Undefined) }
            }))
            .build()
            .unwrap();
        let res = block_on(app.fetch(request("GET", "/admin"), Arc::new(TestPlatform::default())));
        assert_eq!(res.status(), status);
        assert_eq!(*seen.lock().unwrap(), [format!("guard.denied /admin {status}")]);
    }
}

fn channel(join: Give, call: Give) -> Arc<Channel> {
    Arc::new(
        Channel::new("chat")
            .handler("join", channel_fn(move |_c, _v| async move { join() }))
            .handler("ask", channel_fn(move |_c, _v| async move { call() })),
    )
}

#[test]
fn a_channel_refuses_the_connection_and_fails_the_call() {
    let url = || fyrqo::Url::parse("http://site.test/").unwrap();
    let go: Give = || Ok(Value::Undefined);
    block_on(async {
        for (name, throws, returns) in ANSWERS {
            for join in [throws, returns] {
                let Err(refused) = connect(&channel(join, go), url(), Value::Undefined, 0.0).await else {
                    panic!("{name}: joined");
                };
                let (status, location, _) = read(refused).await;
                let wanted = if name == "error" { (403, None) } else { (303, Some("/login".to_string())) };
                assert_eq!((status, location), wanted, "{name}");
            }
        }
        // A call is refused with either answer. An event has no result, so it is refused with an error only.
        let sent = [
            (ANSWERS[0], r#"{"t":"rpc","m":"ask","id":1,"d":null}"#),
            (ANSWERS[1], r#"{"t":"rpc","m":"ask","id":1,"d":null}"#),
            (ANSWERS[0], r#"{"t":"emit","e":"ask","d":null}"#),
        ];
        for ((_, throws, returns), frame) in sent {
            let mut frames = Vec::new();
            for call in [throws, returns] {
                let Ok((session, mut out)) = connect(&channel(go, call), url(), Value::Undefined, 0.0).await else {
                    panic!("refused");
                };
                session.receive(frame, 1024).await;
                session.close().await;
                let mut got = Vec::new();
                while let Ok(frame) = out.try_recv() {
                    got.push(frame);
                }
                // The first frame greets the client with an id of its own.
                frames.push(got.split_off(1));
            }
            assert_eq!(frames[0], frames[1], "{frame}");
            assert!(frames[0][0].contains(r#""t":"error""#), "{:?}", frames[0]);
        }
    });
}

#[test]
fn a_job_a_start_hook_and_deferred_work_fail() {
    let returns: Give = || Ok(caught(fyrqo::other("no database")));
    block_on(async {
        let hook = move || error_fn(move |_v: Value| async move { returns() });
        let env = || Value::object(Vec::<(String, Value)>::new());
        let app = App::builder().init(hook()).build().unwrap();
        assert_eq!(app.init(env()).await.unwrap_err(), "no database");
        let app = App::builder().on_start(hook()).build().unwrap();
        assert!(app.start(env()).await.unwrap_err().ends_with("no database"));

        // `ctx.defer`: reported to `handleError`. With room for no task, it runs before the answer.
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let reports = seen.clone();
        let app = App::builder()
            .options(AppOptions { defer_max_tasks: Some(0), ..AppOptions::default() })
            .api(fyrqo::Method::GET, "/x", move |ctx| async move {
                ctx.defer(Box::pin(async move { returns() })).await;
                Ok(fyrqo::response::text("ok", 200))
            })
            .on_error(error_fn(move |v| {
                reports.lock().unwrap().push(format!("{} {}", text(&v, "where"), text(&v.get("error"), "message")));
                async { Ok(Value::Undefined) }
            }))
            .build()
            .unwrap();
        let res = app.fetch(request("GET", "/x"), Arc::new(TestPlatform::default())).await;
        assert_eq!(res.status(), 200);
        assert_eq!(*seen.lock().unwrap(), ["background no database"]);

        let mut handlers = HashMap::new();
        handlers.insert("send".to_string(), jobs::job_fn(move |_ctx, _payload| async move { returns() }));
        let manifest = serde_json::from_value(serde_json::json!({
            "jobs": { "send": {
                "attempts": 1, "backoff": "fixed", "minDelay": 0, "maxDelay": 0, "timeout": 1000, "concurrency": 1
            } },
            "zones": {}
        }))
        .unwrap();
        let jobs = Arc::new(Jobs::new(manifest, handlers, None, jobs::Stores::default(), None));
        let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        jobs.send(&platform, None, "send", &Value::Undefined, &Value::Undefined).await.unwrap();
        jobs.drain(&platform).await;
        let failed = jobs.failed(10).await.unwrap();
        assert_eq!(text(&failed.items()[0], "error"), "no database");
    });
}

/// The values themselves read as the TypeScript runtime's `HttpError`, `Response` and `Error` do.
#[test]
fn an_error_value_reads_as_in_javascript() {
    let http = caught(denied());
    assert_eq!([text(&http, "name"), text(&http, "message")], ["Error", "Members only"]);
    assert_eq!(http.get("status").to_number(), 403.0);
    assert_eq!(http.to_js_string(), "Error: Members only");
    assert_eq!(http.to_json().unwrap(), r#"{"status":403}"#);
    assert_eq!(serde_json::to_string(&http).unwrap(), r#"{"status":403}"#);
    assert_eq!(fyrqo::js::merge(vec![http.clone()]).to_json().unwrap(), r#"{"status":403}"#);
    assert_eq!(http.type_of(), "object");
    assert!(http.truthy());

    let response = caught(login());
    assert_eq!(response.get("status").to_number(), 303.0);
    assert!(response.get("message").is_nullish() && response.get("name").is_nullish());
    assert_eq!(response.to_js_string(), "[object Response]");
    assert_eq!(response.to_json().unwrap(), "{}");

    let plain = caught(fyrqo::other(""));
    assert!(plain.get("status").is_nullish());
    assert_eq!(plain.to_js_string(), "Error");
    let named = Error::Thrown { name: "TypeError", message: "Invalid URL".into(), cause: Some("logged".into()) };
    assert_eq!(caught(named).to_js_string(), "TypeError: Invalid URL");
    assert!(fyrqo::serial::stringify(&http).is_err());
}

#[test]
fn the_error_of_a_duoryn_function_says_whether_it_stopped() {
    let error = |cause: Option<String>| Error::Thrown { name: "DuorynError", message: "no price".into(), cause };
    assert_eq!(error(None).failed(), Some(false));
    assert_eq!(error(Some("exit status: 1".into())).failed(), Some(true));
    for other in [denied(), fyrqo::other("x"), Error::Thrown { name: "Error", message: "x".into(), cause: None }] {
        assert_eq!(other.failed(), None);
        assert!(caught(other).get("failed").is_nullish());
    }
    let stopped = caught(error(Some("exit status: 1".into())));
    assert_eq!(stopped.to_json().unwrap(), r#"{"failed":true,"name":"DuorynError"}"#);
    // Also after it was thrown again.
    assert_eq!(thrown(&stopped).failed(), Some(true));
    assert_eq!(thrown(&stopped).failed(), Some(true));
}

#[test]
fn an_error_value_is_thrown_again_as_it_was() {
    let v = caught(login());
    for _ in 0..2 {
        let Error::Response(r) = thrown(&v) else { panic!("a response") };
        assert_eq!((r.status().as_u16(), r.headers()["location"].to_str().unwrap()), (303, "/login"));
    }
    assert!(matches!(thrown(&caught(denied())), Error::Http { status: 403, .. }));
    assert!(matches!(thrown(&Value::str("text")), Error::Other(m) if m == "text"));
    // A body that streams is sent once.
    let mut streamed = Response::new(Body::stream(futures_util::stream::empty()));
    *streamed.status_mut() = fyrqo::http::StatusCode::ACCEPTED;
    let v = caught(Error::Response(streamed));
    assert!(matches!(thrown(&v), Error::Response(r) if r.status() == 202));
    assert!(matches!(thrown(&v), Error::Other(_)));
    assert_eq!(v.get("status").to_number(), 202.0);
}

#[test]
fn what_counts_as_an_answer() {
    let plain = || caught(fyrqo::other("x"));
    assert!(unless_error(caught(denied())).is_err() && unless_error(plain()).is_err());
    assert!(unless_error(caught(login())).is_ok() && unless_error(Value::Bool(false)).is_ok());
    assert!(data_of(caught(denied())).is_err() && data_of(caught(login())).is_err());
    assert!(data_of(plain()).is_ok() && data_of(Value::object([("status", Value::from(403u16))])).is_ok());
    assert!(given(plain()).is_ok() && given(Value::Bool(false)).is_ok());
    // What an endpoint returns to be written by `Accept` (`codecs` in src/hooks.ts).
    let returned = fyrqo::codec::returned;
    assert!(matches!(returned(caught(denied())), Err(Error::Http { status: 403, .. })));
    assert!(matches!(returned(caught(login())), Err(Error::Response(_))) && returned(plain()).is_err());
    assert_eq!(returned(Value::str("data")).unwrap().status(), 200);
}

/// Functions of the app that call each other, as the compiler writes them: an answer one returns ends its callers,
/// and a `catch` on the way gets only what is thrown.
#[test]
fn an_answer_a_function_returns_ends_its_callers() {
    fn check(give: Give) -> fyrqo::Result<Value, Exit> {
        given(give()?)
    }
    /// `try { call() } catch { return 'caught' }; return 'went on'`
    fn caller(call: impl Fn() -> fyrqo::Result<Value, Exit>) -> fyrqo::Result<Value, Exit> {
        match call() {
            Err(Exit::Thrown(_)) => given(Value::str("caught")),
            Err(exit) => Err(exit),
            Ok(_) => given(Value::str("went on")),
        }
    }
    let outcome = |call: &dyn Fn() -> fyrqo::Result<Value, Exit>| match caller(call).map_err(Error::from) {
        Ok(v) => v.to_js_string(),
        Err(error) => format!("{error:?}"),
    };
    for (name, throws, returns) in ANSWERS {
        let answered = format!("{:?}", throws().unwrap_err());
        assert_eq!(outcome(&|| check(throws)), "caught", "{name}");
        assert_eq!(outcome(&|| check(returns)), answered, "{name}");
        // Through another function, one of the calls of a `Promise.all`, and `throw check()`, which throws it.
        assert_eq!(outcome(&|| caller(|| check(returns))), answered, "{name}");
        let all = || fyrqo::js::all(vec![Box::pin(async { check(returns) }) as fyrqo::BoxFuture<'_, _>]);
        assert_eq!(outcome(&|| block_on(all())), answered, "{name}");
        assert_eq!(outcome(&|| Err(raised(check(returns)).into())), "caught", "{name}");
        assert_eq!(format!("{:?}", raised(check(returns))), answered, "{name}");
    }
    assert_eq!(outcome(&|| check(|| Ok(Value::Null))), "went on");
    // An error of a library, such as `JSON.parse`'s, is thrown.
    assert_eq!(outcome(&|| Ok(Value::Number("x".parse()?))), "caught");
    assert!(matches!(raised(check(|| Ok(Value::str("text")))), Error::Other(m) if m == "text"));
}
