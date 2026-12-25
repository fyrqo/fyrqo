//! What the server answers by itself: an API gets every error as one shape of JSON, with the text of `error()`, and a
//! visitor gets the app's error page. The same cases on the TS runtime: `packages/fyrqo/test/server/own-answers.test.ts`.

use futures_executor::block_on;
use fyrqo::app::{EndpointModule, HandlerFn, LayoutModule, LoadFn, handler_fn, load_fn, rule_set};
use fyrqo::http::HeaderMap;
use fyrqo::{
    App, Body, Boundary, BoxFuture, Fallback, PageModule, Platform, Request, Route, TestPlatform, Value, error, json,
    other,
};
use std::sync::Arc;

const HTML: (&str, &str) = ("accept", "text/html,*/*;q=0.8");
const FORM: (&str, &str) = ("content-type", "application/x-www-form-urlencoded");
const ELSEWHERE: (&str, &str) = ("origin", "https://elsewhere.test");
const PAGE: &str = "text/html; charset=utf-8";
const PROBLEM: &str = "application/problem+json";

/// A host whose timers are over at once.
struct Host;
impl Platform for Host {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, _task: BoxFuture<'static, ()>) {}
    fn now_ms(&self) -> f64 {
        TestPlatform::default().now_ms()
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
}

fn boundary() -> Arc<Boundary> {
    let render = |_r, props: Value| -> BoxFuture<'static, fyrqo::Result<Value>> {
        let text = format!("{}: {}", props.get("status").to_js_string(), props.get("message").to_js_string());
        Box::pin(async move { Ok(Value::html(text)) })
    };
    Arc::new(Boundary { page: PageModule::new(Arc::new(render)), layouts: vec![] })
}

fn page() -> PageModule {
    PageModule::new(Arc::new(|_r, _p| Box::pin(async { Ok(Value::html("the page")) })))
}

fn posts() -> PageModule {
    let action: LoadFn = load_fn(|_ctx| async { Ok(Value::Bool(true)) });
    PageModule { action: Some(action), ..page() }
}

fn endpoint(handlers: Vec<(&str, HandlerFn)>) -> EndpointModule {
    let handlers = handlers.into_iter().map(|(method, f)| (method.to_string(), f)).collect();
    EndpointModule { handlers, ..Default::default() }
}

/// Reads what it is sent, as one that needs its body does.
fn takes() -> HandlerFn {
    handler_fn(|ctx| async move { ctx.text().await.map(|_| json(&true)) })
}

fn orders() -> EndpointModule {
    endpoint(vec![("GET", handler_fn(|_| async { Err(error(404, "No such order")) })), ("POST", takes())])
}

fn at(pattern: &str, page: Option<PageModule>, endpoint: Option<EndpointModule>, rules: &str) -> Route {
    let mut route = Route::new(pattern);
    (route.page, route.endpoint, route.error) = (page, endpoint, Some(boundary()));
    if !rules.is_empty() {
        route.rules = rule_set(rules);
    }
    route
}

fn app(routes: Vec<Route>, options: &str) -> App {
    let mut b = App::builder().options(serde_json::from_str(options).unwrap());
    for route in routes {
        b = b.route(route);
    }
    b.fallback(Fallback { pattern: "/".into(), error: Some(boundary()), not_found: None }).build().unwrap()
}

type Seen = (u16, HeaderMap, String);
/// Headers an answer has.
type Fields = &'static [(&'static str, &'static str)];

fn ask(app: &App, method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> Seen {
    let mut r: Request =
        fyrqo::http::Request::builder().method(method).uri(path).body(Body::from(body.to_string())).unwrap();
    for (name, value) in headers {
        r.headers_mut().insert(fyrqo::http::HeaderName::from_bytes(name.as_bytes()).unwrap(), value.parse().unwrap());
    }
    block_on(async {
        let answer = app.fetch(r, Arc::new(Host)).await;
        let (status, headers) = (answer.status().as_u16(), answer.headers().clone());
        let body = answer.into_body().bytes(None).await.unwrap();
        (status, headers, String::from_utf8(body.to_vec()).unwrap())
    })
}

/// The JSON of an error, whoever gave it, byte for byte as the TS runtime writes it.
fn problem(status: u16, title: &str, detail: &str) -> String {
    format!(r#"{{"type":"about:blank","title":"{title}","status":{status},"detail":"{detail}","message":"{detail}"}}"#)
}

fn header<'a>(seen: &'a Seen, name: &str) -> &'a str {
    seen.1.get(name).map_or("", |v| v.to_str().unwrap())
}

#[test]
fn an_error_of_an_api_is_json_in_one_shape_whether_the_app_gave_it_or_the_server() {
    let small = r#"{"methods":{"POST":{"bodyLimit":4,"from":{"bodyLimit":"x"}}}}"#;
    let slow = r#"{"methods":{"GET":{"timeout":5,"from":{"timeout":"x"}}}}"#;
    let never = endpoint(vec![("GET", handler_fn(|_| std::future::pending()))]);
    let broken = endpoint(vec![("GET", handler_fn(|_| async { Err(other("the password is wrong")) }))]);
    let numbers = endpoint(vec![("GET", handler_fn(|_| async { Ok(json(&1)) }))]);
    let app = app(
        vec![
            at("/api/orders", None, Some(orders()), ""),
            at("/api/orders/[id]", None, Some(numbers), ""),
            at("/api/busy", None, Some(orders()), ""),
            at("/api/small", None, Some(orders()), small),
            at("/api/slow", None, Some(never), slow),
            at("/api/pay", None, Some(EndpointModule { idempotent: Some(60), ..orders() }), ""),
            at("/api/broken", None, Some(broken), ""),
            at("/", Some(page()), None, ""),
        ],
        r#"{"rateLimit":{"/api/busy":{"limit":1,"window":60}}}"#,
    );
    let key = |value: &'static str| [("idempotency-key", value), ("content-type", "text/plain")];
    ask(&app, "POST", "/api/busy", &[], "");
    ask(&app, "POST", "/api/pay", &key("k1"), "one");
    let form = [FORM, ELSEWHERE];
    let cases: [(Seen, String, Fields); 12] = [
        (ask(&app, "GET", "/api/orders", &[], ""), problem(404, "Not Found", "No such order"), &[]),
        (ask(&app, "GET", "/api/nothing", &[], ""), problem(404, "Not Found", "Not found"), &[]),
        (ask(&app, "GET", "/api/orders/%E0", &[], ""), problem(400, "Bad Request", "Malformed URL"), &[]),
        (ask(&app, "GET", "/api/broken", &[], ""), problem(500, "Internal Server Error", "Something went wrong"), &[]),
        (ask(&app, "GET", "/api/slow", &[], ""), problem(504, "Gateway Timeout", "Gateway Timeout"), &[]),
        (
            ask(&app, "PUT", "/api/orders", &[], ""),
            problem(405, "Method Not Allowed", "Method Not Allowed"),
            &[("allow", "GET, POST")],
        ),
        (ask(&app, "POST", "/api/orders", &form, "a=1"), problem(403, "Forbidden", "Cross-site form submission"), &[]),
        (
            ask(&app, "POST", "/api/busy", &[], ""),
            problem(429, "Too Many Requests", "Too Many Requests"),
            &[("ratelimit-policy", r#""/api/busy";q=1;w=60"#)],
        ),
        (
            ask(&app, "POST", "/api/small", &[("content-length", "5")], "12345"),
            problem(413, "Content Too Large", "Payload Too Large"),
            &[("connection", "close")],
        ),
        // Without a length the body is measured as it is read.
        (
            ask(&app, "POST", "/api/small", &[], "longer than four"),
            problem(413, "Content Too Large", "Payload Too Large"),
            &[("connection", "close")],
        ),
        (
            ask(&app, "POST", "/api/pay", &key("two words"), "one"),
            problem(400, "Bad Request", "Malformed Idempotency-Key"),
            &[],
        ),
        (
            ask(&app, "POST", "/api/pay", &key("k1"), "two"),
            problem(422, "Unprocessable Content", "Idempotency-Key reused for a different request"),
            &[],
        ),
    ];
    for (i, (seen, body, headers)) in cases.iter().enumerate() {
        assert_eq!((header(seen, "content-type"), &seen.2), (PROBLEM, body));
        assert!(body.contains(&format!("\"status\":{},", seen.0)), "{body}");
        for (name, value) in *headers {
            assert_eq!(header(seen, name), *value, "{body}");
        }
        // What the server refuses a request with is about that request alone.
        assert!(i < 5 || header(seen, "cache-control") == "no-store", "{body}");
    }
    assert!(header(&cases[7].0, "retry-after").parse::<u64>().unwrap() > 0);
    // The visitor who opens the address sees the error page, as long as the app has pages.
    let shown = ask(&app, "GET", "/api/orders", &[HTML], "");
    assert_eq!((shown.0, header(&shown, "content-type")), (404, PAGE));
    assert!(shown.2.contains("404: No such order"), "{}", shown.2);
    // A cache that keeps the JSON of a 404 has to know that a browser gets something else.
    for path in ["/api/orders", "/api/nothing", "/nowhere"] {
        assert_eq!(header(&ask(&app, "GET", path, &[], ""), "vary"), "Accept", "{path}");
    }
    let alone = self::app(
        vec![at("/api/orders", None, Some(orders()), ""), at("/", Some(page()), None, "")],
        r#"{"routes":{"include":[{"path":"/api"}]}}"#,
    );
    for headers in [&[HTML][..], &[]] {
        let same = ask(&alone, "GET", "/api/orders", headers, "");
        assert_eq!((header(&same, "content-type"), header(&same, "vary")), (PROBLEM, ""));
    }
}

#[test]
fn an_error_with_a_status_that_has_no_body_is_an_answer_without_one() {
    for status in [204, 205, 304] {
        let get = handler_fn(move |_| async move { Err(error(status, "words")) });
        let fails: LoadFn = load_fn(move |_ctx| async move { Err::<Value, _>(error(status, "words")) });
        let app = App::builder()
            .route(at("/api", None, Some(endpoint(vec![("GET", get)])), ""))
            .route(at("/", Some(PageModule { load: Some(fails), ..page() }), None, ""))
            .fallback(Fallback { pattern: "/".into(), error: Some(boundary()), not_found: None })
            .build()
            .unwrap();
        for seen in
            [ask(&app, "GET", "/api", &[], ""), ask(&app, "GET", "/", &[], ""), ask(&app, "GET", "/", &[HTML], "")]
        {
            assert_eq!((seen.0, seen.1.get("content-type"), seen.2.as_str()), (status, None, ""));
        }
    }
}

#[test]
fn an_error_of_compiled_code_names_the_status_it_was_given() {
    let of = |n: f64| fyrqo::js::error(&Value::Number(n), "words").to_string();
    for (given, said) in [(-5.0, "-5"), (99_999.0, "99999"), (f64::NAN, "NaN"), (99.5, "99.5"), (600.5, "600.5")] {
        assert_eq!(of(given), format!("RangeError: The status of a response is 200 to 599, not {said}"));
    }
    for held in [99.0, 404.0, 404.5, 1000.0] {
        assert_eq!(of(held), "words");
    }
}

#[test]
fn an_error_with_a_status_that_no_answer_can_have_is_a_mistake_of_the_code() {
    for status in [99, 150, 600, 1000] {
        let told: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
        let hears = told.clone();
        let get = handler_fn(move |_| async move { Err(error(status, "words")) });
        let fails: LoadFn = load_fn(move |_ctx| async move { Err::<Value, _>(error(status, "words")) });
        let app = App::builder()
            .route(at("/api", None, Some(endpoint(vec![("GET", get)])), ""))
            .route(at("/", Some(PageModule { load: Some(fails), ..page() }), None, ""))
            .fallback(Fallback { pattern: "/".into(), error: Some(boundary()), not_found: None })
            .on_error(fyrqo::app::error_fn(move |input| {
                hears.lock().unwrap().push(input.get("error").get("message").to_js_string());
                async { Ok(Value::Undefined) }
            }))
            .build()
            .unwrap();
        let body = problem(500, "Internal Server Error", "Something went wrong");
        for path in ["/api", "/"] {
            let seen = ask(&app, "GET", path, &[], "");
            assert_eq!((seen.0, header(&seen, "content-type"), &seen.2), (500, PROBLEM, &body));
        }
        let shown = ask(&app, "GET", "/", &[HTML], "");
        assert_eq!((shown.0, header(&shown, "content-type")), (500, PAGE));
        assert!(shown.2.contains("500: Something went wrong"), "{}", shown.2);
        let why = format!("RangeError: The status of a response is 200 to 599, not {status}");
        assert_eq!(*told.lock().unwrap(), [why.clone(), why.clone(), why]);
    }
}

#[test]
fn a_body_that_is_no_json_is_refused_with_just_that_and_not_with_what_a_parser_says() {
    let reads = handler_fn(|ctx| async move { ctx.json_value().await.map(|body| json(&body.to_json_value())) });
    let app = app(vec![at("/api/notes", None, Some(endpoint(vec![("POST", reads)])), "")], "{}");
    for body in [r#"{"text":"#, "text=a", ""] {
        let seen = ask(&app, "POST", "/api/notes", &[("content-type", "application/json")], body);
        assert_eq!((seen.0, seen.2), (400, problem(400, "Bad Request", "Invalid JSON")));
    }
}

#[test]
fn what_a_page_refuses_is_the_error_page() {
    let small = r#"{"page":{"bodyLimit":4,"from":{"bodyLimit":"x"}},"methods":{}}"#;
    let app = app(
        vec![
            at("/about", Some(page()), None, ""),
            at("/form", Some(posts()), None, ""),
            at("/busy", Some(page()), None, ""),
            at("/small", Some(posts()), None, small),
            at("/pay", Some(PageModule { idempotent: Some(60), ..posts() }), None, ""),
        ],
        r#"{"rateLimit":{"/busy":{"limit":1,"window":60}}}"#,
    );
    let post =
        |path: &str, more: &[(&str, &str)], body: &str| ask(&app, "POST", path, &[&[HTML, FORM], more].concat(), body);
    ask(&app, "GET", "/busy", &[HTML], "");
    post("/pay", &[("idempotency-key", "k1")], "a=1");
    let busy = ask(&app, "GET", "/busy", &[HTML], "");
    assert!(!header(&busy, "retry-after").is_empty());
    let cases: [(Seen, &str, Fields); 6] = [
        (post("/about", &[], "a=1"), "405: Method Not Allowed", &[("allow", "GET, HEAD")]),
        (ask(&app, "DELETE", "/form", &[HTML], ""), "405: Method Not Allowed", &[("allow", "GET, HEAD, POST")]),
        (post("/form", &[ELSEWHERE], "a=1"), "403: Cross-site form submission", &[]),
        (busy, "429: Too Many Requests", &[]),
        (post("/small", &[("content-length", "8")], "name=ada"), "413: Payload Too Large", &[("connection", "close")]),
        (post("/pay", &[("idempotency-key", "k1")], "a=2"), "422: Idempotency-Key reused for a different request", &[]),
    ];
    for (seen, shown, headers) in &cases {
        assert_eq!((header(seen, "content-type"), header(seen, "cache-control")), (PAGE, "no-store"), "{shown}");
        assert!(shown.starts_with(&format!("{}: ", seen.0)) && seen.2.contains(shown), "{shown}: {}", seen.2);
        for (name, value) in *headers {
            assert_eq!(header(seen, name), *value, "{shown}");
        }
    }
}

/// How clients ask: a browser, one that takes anything, one that wants JSON, one that does not say.
const ACCEPTS: [&[(&str, &str)]; 4] = [&[HTML], &[("accept", "*/*")], &[("accept", "application/json")], &[]];

#[test]
fn the_loader_that_fails_first_answers_and_nobody_waits_for_the_others() {
    let waits = LayoutModule {
        render: Arc::new(|_r, props| Box::pin(async move { Ok(props.get("children")) })),
        load: Some(load_fn(|_ctx| std::future::pending::<fyrqo::Result<Value>>())),
        head: None,
        guard: None,
        before: vec![],
        after: vec![],
    };
    let fails: LoadFn = load_fn(|_ctx| async { Err::<Value, _>(error(409, "Out of date")) });
    let mut route = at("/both", Some(PageModule { load: Some(fails), ..page() }), None, "");
    route.layouts = vec![Arc::new(waits)];
    let seen = ask(&app(vec![route], "{}"), "GET", "/both", &[HTML], "");
    assert_eq!(seen.0, 409);
    assert!(seen.2.contains("409: Out of date"), "{}", seen.2);
}

#[test]
fn beside_an_endpoint_without_get_the_page_answers_whoever_asks() {
    let app = app(vec![at("/contact", Some(page()), Some(endpoint(vec![("POST", takes())])), "")], "{}");
    for headers in ACCEPTS {
        for method in ["GET", "HEAD"] {
            let seen = ask(&app, method, "/contact", headers, "");
            assert_eq!((seen.0, header(&seen, "content-type")), (200, PAGE), "{method} {headers:?}");
            // There is one answer for all, so a cache needs one copy.
            assert_eq!(header(&seen, "vary"), "");
        }
    }
    assert_eq!(ask(&app, "POST", "/contact", &[("accept", "*/*")], "").2, "true");
    // What the page answers is allowed too, its action beside an endpoint without a POST as well.
    assert_eq!(header(&ask(&app, "PUT", "/contact", &[], ""), "allow"), "GET, POST");
    let app = self::app(vec![at("/contact", Some(posts()), Some(endpoint(vec![("DELETE", takes())])), "")], "{}");
    assert_eq!(header(&ask(&app, "PUT", "/contact", &[], ""), "allow"), "GET, POST, DELETE");
}

#[test]
fn accept_picks_between_a_page_and_an_endpoint_and_caches_learn_of_it_whatever_comes_out() {
    let good = || handler_fn(|_| async { Ok(json(&1)) });
    let gone = handler_fn(|_| async { Err(error(410, "Gone")) });
    for (get, status) in [(good(), 200), (gone, 410)] {
        let app = app(vec![at("/contact", Some(page()), Some(endpoint(vec![("GET", get)])), "")], "{}");
        let seen = ACCEPTS.map(|headers| {
            let seen = ask(&app, "GET", "/contact", headers, "");
            (seen.0, header(&seen, "vary").to_string())
        });
        let accept = |status: u16| (status, "Accept".to_string());
        assert_eq!(seen, [accept(200), accept(status), accept(status), accept(status)]);
    }
    let never = PageModule { load: Some(load_fn(|_| std::future::pending())), ..page() };
    let rules = r#"{"page":{"timeout":5,"from":{"timeout":"x"}},"methods":{}}"#;
    let app = app(vec![at("/contact", Some(never), Some(endpoint(vec![("GET", good())])), rules)], "{}");
    let late = ask(&app, "GET", "/contact", &[HTML], "");
    assert_eq!((late.0, header(&late, "vary")), (504, "Accept"));
}

#[test]
fn a_rule_of_the_config_holds_however_an_address_is_escaped() {
    let rest = || {
        endpoint(vec![(
            "GET",
            handler_fn(|ctx| async move { Ok(json(&ctx.params.iter().map(|(_, v)| v).collect::<Vec<_>>())) }),
        )])
    };
    let route = |pattern: &str| at(pattern, None, Some(rest()), "");
    let a = app(
        vec![route("/caf%C3%A9"), route("/users/[name]"), route("/api/[...rest]"), route("/%C3%BCber")],
        r#"{
            "rateLimit": { "/café": { "limit": 1, "window": 60 }, "/users/@me": { "limit": 1, "window": 60 } },
            "headers": [{ "path": "/café", "set": { "x-rule": "yes" }, "remove": [] }],
            "rules": [{ "path": "/café", "rules": { "off": [], "from": { "cache": "/café" }, "cache": "no-store" } }],
            "routes": { "exclude": [{ "path": "/api/internal" }, { "path": "/über" }] }
        }"#,
    );
    // A folder with other letters, written like the folder.
    let first = ask(&a, "GET", "/caf%C3%A9", &[], "");
    assert_eq!((first.0, header(&first, "x-rule"), header(&first, "cache-control")), (200, "yes", "no-store"));
    let status = |path: &str| ask(&a, "GET", path, &[], "").0;
    assert_eq!(status("/caf%c3%a9"), 429);
    assert_eq!(status("/%C3%BCber"), 404);
    // A value of a param, with a mark that need not be escaped, or a slash.
    assert_eq!([status("/users/@me"), status("/users/%40me"), status("/users/ann")], [200, 429, 200]);
    let spelled = ["internal/x", "internal%2Fx", "%69nternal%2fx", "/internal/x", "%2Finternal/x"];
    for path in spelled.into_iter().chain(["files%2F..%2Finternal/x", "files/.%2F..%5Cinternal"]) {
        assert_eq!(status(&format!("/api/{path}")), 404, "{path}");
    }
    assert_eq!(ask(&a, "GET", "/api/files%2Fx", &[], "").2, r#"["files/x"]"#);
}
