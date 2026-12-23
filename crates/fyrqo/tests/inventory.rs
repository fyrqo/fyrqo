//! Change reporting (RFC 0018, `security.report`), with the inventory, pages and responses the TS runtime tests too
//! (`fixtures/scripts.json`, `packages/fyrqo/test/server/inventory.test.ts`).

use futures_executor::block_on;
use fyrqo::app::RenderFn;
use fyrqo::inventory::{Monitor, PageScript, page_scripts, script_hash, unreported};
use fyrqo::spec::{ReportedScript, ScriptInventory, SecurityReportOptions};
use fyrqo::{App, AppBuilder, AppOptions, Body, PageModule, Platform, Request, Response, Route, Value};
use serde_json::{Value as Json, json};
use std::sync::{Arc, Mutex};

fn fixture() -> Json {
    serde_json::from_str(include_str!("fixtures/scripts.json")).expect("fixtures/scripts.json")
}

fn monitor(inventory: &Json) -> Monitor {
    let inventory: ScriptInventory = serde_json::from_value(inventory.clone()).unwrap();
    Monitor::new(SecurityReportOptions { url: None, max_entries: None, inventory }, None)
}

/// A page script as the fixture writes it: only the fields it has.
fn script_json(s: &PageScript) -> Json {
    let mut o = serde_json::Map::new();
    for (k, v) in [("text", &s.text), ("src", &s.src), ("integrity", &s.integrity)] {
        if let Some(v) = v {
            o.insert(k.into(), Json::String(v.clone()));
        }
    }
    Json::Object(o)
}

#[test]
fn finds_the_scripts_of_a_page_like_the_ts_runtime() {
    for p in fixture()["pages"].as_array().unwrap() {
        let found: Vec<Json> = page_scripts(p["html"].as_str().unwrap()).iter().map(script_json).collect();
        assert_eq!(Json::Array(found), p["scripts"], "{}", p["name"]);
    }
}

#[test]
fn differs_from_the_inventory_like_the_ts_runtime() {
    let f = fixture();
    let m = monitor(&f["inventory"]);
    for c in f["cases"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let scripts = m.script_differences(c["route"].as_str().unwrap(), &page_scripts(c["html"].as_str().unwrap()));
        assert_eq!(serde_json::to_value(&scripts).unwrap(), c["scripts"], "{name}");
        let mut headers = fyrqo::http::HeaderMap::new();
        for (k, v) in c["headers"].as_object().unwrap() {
            headers.insert(
                fyrqo::http::HeaderName::from_bytes(k.as_bytes()).unwrap(),
                v.as_str().unwrap().parse().unwrap(),
            );
        }
        let changed = m.header_differences(c["path"].as_str().unwrap(), &headers);
        assert_eq!(serde_json::to_value(&changed).unwrap(), c["headerDiffs"], "{name}");
    }
}

#[test]
fn a_difference_is_reported_once_per_route_and_build() {
    let s = || vec![ReportedScript { hash: Some("sha256-once".into()), ..Default::default() }];
    let max = fyrqo::defaults::SECURITY_REPORT_MAX_ENTRIES;
    assert_eq!(unreported("once", "/a", s(), Vec::new(), max).0.len(), 1);
    assert_eq!(unreported("once", "/a", s(), Vec::new(), max).0.len(), 0);
    assert_eq!(unreported("once", "/b", s(), Vec::new(), max).0.len(), 1);
    assert_eq!(unreported("twice", "/a", s(), Vec::new(), max).0.len(), 1);
}

#[test]
fn security_report_max_entries_bounds_what_is_remembered() {
    // The differences are remembered per process, so other tests' count too: with a bound of 0, none is new.
    let s = || vec![ReportedScript { hash: Some("sha256-bounded".into()), ..Default::default() }];
    assert_eq!(unreported("bounded", "/a", s(), Vec::new(), 0).0.len(), 0);
    assert_eq!(unreported("bounded", "/a", s(), Vec::new(), u64::MAX).0.len(), 1);
}

/// A host that keeps the work handed to `wait_until`, and answers the `fetch` calls it is asked for.
#[derive(Default)]
struct Host {
    tasks: Mutex<Vec<fyrqo::BoxFuture<'static, ()>>>,
    posted: Arc<Mutex<Vec<(String, String, String)>>>,
    /// The collector of the reports is overloaded: it answers 503.
    busy: bool,
}

impl Host {
    /// Runs the background work, and the work it adds, to the end.
    fn settle(&self) {
        loop {
            let tasks: Vec<_> = std::mem::take(&mut *self.tasks.lock().unwrap());
            if tasks.is_empty() {
                return;
            }
            for t in tasks {
                block_on(t);
            }
        }
    }
}

impl Platform for Host {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: fyrqo::BoxFuture<'static, ()>) {
        self.tasks.lock().unwrap().push(task);
    }
    fn now_ms(&self) -> f64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
    }
    fn sleep(&self, _ms: u64) -> fyrqo::BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
    fn fetch(
        &self,
        request: fyrqo::fetch::Request,
    ) -> fyrqo::BoxFuture<'static, Result<fyrqo::fetch::Exchange, String>> {
        let kind = request.headers.get("content-type").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
        let body = String::from_utf8(request.body.map(|b| b.to_vec()).unwrap_or_default()).unwrap();
        self.posted.lock().unwrap().push((request.url.to_string(), kind, body));
        let status = if self.busy { 503 } else { 204 };
        Box::pin(async move {
            Ok(fyrqo::fetch::Exchange {
                status,
                status_text: String::new(),
                headers: fyrqo::http::HeaderMap::new(),
                body: Box::new(fyrqo::fetch::Full(bytes::Bytes::new())),
            })
        })
    }
}

const PAINT: &str = "document.documentElement.dataset.theme=\"dark\"";

fn html(s: &'static str) -> RenderFn {
    Arc::new(move |_r, _props| Box::pin(async move { Ok(Value::html(s.to_string())) }))
}

/// An app whose `/` page is what the build listed, and whose `/changed` page adds a script of its own. Without
/// speculation rules, its only inline script is the before-paint one.
fn app(build: &str, url: Option<&str>, hook: Option<Arc<Mutex<Vec<Json>>>>, strict_csp: bool) -> App {
    with_after(build, url, hook, strict_csp, None)
}

fn with_after(
    build: &str,
    url: Option<&str>,
    hook: Option<Arc<Mutex<Vec<Json>>>>,
    strict_csp: bool,
    after: Option<fyrqo::app::AfterFn>,
) -> App {
    let mut b = builder(build, url, strict_csp);
    if let Some(f) = after {
        b = b.after(f);
    }
    if let Some(seen) = hook {
        b = b.security_report(Arc::new(move |v: Value| {
            seen.lock().unwrap().push(v.to_json_value());
            Box::pin(async { Ok(Value::Undefined) })
        }));
    }
    b.build().unwrap()
}

fn builder(build: &str, url: Option<&str>, strict_csp: bool) -> AppBuilder {
    let csp = format!("script-src 'self'{}", if strict_csp { " 'nonce-{fyrqo}'" } else { "" });
    let headers = json!([{ "path": "/*", "set": { "Content-Security-Policy": csp } }]);
    let scripts = json!([{ "hash": script_hash(PAINT), "reason": "before-paint" }]);
    let inventory = json!({
        "version": 1, "build": build, "reasons": {},
        "routes": { "/": scripts, "/changed": scripts, "*": scripts },
        "headers": headers, "unlisted": [],
    });
    let mut report = json!({ "inventory": inventory });
    if let Some(u) = url {
        report["url"] = json!(u);
    }
    let options: AppOptions =
        AppOptions::from_json(&json!({ "headers": headers, "securityReport": report, "prerender": false }).to_string())
            .unwrap();
    let manifest: fyrqo::spec::ClientManifest =
        serde_json::from_value(json!({ "islands": {}, "loader": "", "beforePaint": [PAINT] })).unwrap();
    let mut home = Route::new("/");
    home.page = Some(PageModule::new(html("<p>hi</p>")));
    let mut changed = Route::new("/changed");
    changed.page = Some(PageModule::new(html("<script>steal()</script>")));
    App::builder().route(home).route(changed).manifest(manifest).options(options)
}

fn get(path: &str) -> Request {
    fyrqo::http::Request::builder()
        .uri(format!("http://site.test{path}"))
        .header("accept", "text/html")
        .body(Body::Empty)
        .unwrap()
}

fn send(app: &App, path: &str, host: &Arc<Host>) -> (fyrqo::http::HeaderMap, String) {
    block_on(async {
        let res: Response = app.fetch(get(path), host.clone()).await;
        let headers = res.headers().clone();
        let body = res.into_body().bytes(None).await.unwrap();
        (headers, String::from_utf8(body.to_vec()).unwrap())
    })
}

#[test]
fn a_changed_script_is_reported_once_to_the_hook() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let a = app("rs-hook", None, Some(seen.clone()), false);
    let host = Arc::new(Host::default());
    for _ in 0..3 {
        let (_, body) = send(&a, "/changed", &host);
        assert!(body.contains("<script>steal()</script>"), "{body}");
    }
    host.settle();
    let reports = seen.lock().unwrap();
    assert_eq!(reports.len(), 1, "{reports:?}");
    let r = &reports[0];
    assert_eq!(
        (r["build"].as_str(), r["route"].as_str(), r["path"].as_str()),
        (Some("rs-hook"), Some("/changed"), Some("/changed"))
    );
    assert_eq!(r["scripts"], json!([{ "hash": script_hash("steal()") }]));
    assert_eq!(r["headers"], json!([]));
    assert!(r["at"].as_str().unwrap().ends_with('Z'));
}

#[test]
fn the_page_as_built_with_nonces_is_not_reported() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let a = app("rs-per-request", None, Some(seen.clone()), true);
    let host = Arc::new(Host::default());
    let (headers, body) = send(&a, "/", &host);
    let csp = headers["content-security-policy"].to_str().unwrap();
    assert!(csp.contains("'nonce-") && !csp.contains("{fyrqo}"), "{csp}");
    assert!(body.contains("<script nonce=\""), "{body}");
    host.settle();
    assert!(seen.lock().unwrap().is_empty());
}

#[test]
fn a_changed_header_is_reported_once_nonces_reading_as_the_policy_source() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    // The app's own policy, set by a hook on one page: the rules keep a header the app set.
    let weaker = fyrqo::app::after_fn(|ctx: Arc<fyrqo::Ctx>, mut r: Response| {
        if ctx.url.search.contains("weak") {
            r.headers_mut().insert("content-security-policy", "script-src 'self' 'unsafe-inline'".parse().unwrap());
        }
        async move { Ok(r) }
    });
    let a = with_after("rs-header", None, Some(seen.clone()), true, Some(weaker));
    let host = Arc::new(Host::default());
    send(&a, "/", &host);
    send(&a, "/?weak", &host);
    send(&a, "/?weak=again", &host);
    host.settle();
    let reports = seen.lock().unwrap();
    assert_eq!(reports.len(), 1, "{reports:?}");
    assert_eq!(reports[0]["scripts"], json!([]));
    assert_eq!(
        reports[0]["headers"],
        json!([{
            "name": "content-security-policy",
            "expected": "script-src 'self' 'nonce-{fyrqo}'",
            "actual": "script-src 'self' 'unsafe-inline'",
        }])
    );
}

#[test]
fn a_page_an_after_hook_replaced_is_compared_with_its_route() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    // The TS runtime keys the route by request; here it must survive a hook that answers with a new response.
    let replace = fyrqo::app::after_fn(|_ctx: Arc<fyrqo::Ctx>, _r: Response| async move {
        Ok(fyrqo::http::Response::builder()
            .header("content-type", "text/html; charset=utf-8")
            .body(Body::Full("<script>swap()</script>".into()))
            .unwrap())
    });
    let a = with_after("rs-replaced", None, Some(seen.clone()), false, Some(replace));
    let host = Arc::new(Host::default());
    send(&a, "/", &host);
    host.settle();
    let reports = seen.lock().unwrap();
    assert_eq!(reports.len(), 1, "{reports:?}");
    assert_eq!(reports[0]["route"], json!("/"));
    assert_eq!(reports[0]["scripts"], json!([{ "hash": script_hash("swap()") }]));
}

#[test]
fn the_url_form_posts_the_report_as_json() {
    let a = app("rs-url", Some("https://reports.example/fyrqo"), None, false);
    let host = Arc::new(Host::default());
    send(&a, "/changed", &host);
    send(&a, "/changed", &host);
    host.settle();
    let posted = host.posted.lock().unwrap();
    assert_eq!(posted.len(), 1, "{posted:?}");
    let (url, kind, body) = &posted[0];
    assert_eq!((url.as_str(), kind.as_str()), ("https://reports.example/fyrqo", "application/json"));
    let report: Json = serde_json::from_str(body).unwrap();
    assert_eq!((report["build"].as_str(), report["route"].as_str()), (Some("rs-url"), Some("/changed")));
}

#[test]
fn a_report_the_hook_or_the_url_did_not_take_is_left_in_the_log() {
    // This test runs itself again as the process whose standard error it reads.
    const CHILD: &str = "FYRQO_REPORTS_LOST";
    if std::env::var_os(CHILD).is_some() {
        let away = Arc::new(|_| -> fyrqo::BoxFuture<'static, fyrqo::Result<Value>> {
            Box::pin(async { Err(fyrqo::other("the ticket system is away")) })
        });
        for app in [
            builder("lost-hook", None, false).security_report(away),
            builder("lost-url", Some("https://reports.example/fyrqo"), false),
        ] {
            let host = Arc::new(Host { busy: true, ..Default::default() });
            send(&app.build().unwrap(), "/changed", &host);
            host.settle();
        }
        return;
    }
    let mut child = std::process::Command::new(std::env::current_exe().unwrap());
    child.args(["--exact", "a_report_the_hook_or_the_url_did_not_take_is_left_in_the_log", "--nocapture"]);
    let said = String::from_utf8(child.env(CHILD, "1").output().unwrap().stderr).unwrap();
    let lines: Vec<&str> = said.lines().collect();
    assert_eq!(lines.len(), 4, "{said}");
    for (at, why, build) in [(0, "the ticket system is away", "lost-hook"), (2, "the URL answered 503", "lost-url")] {
        assert_eq!(lines[at], format!("[fyrqo] security.report failed: {why}"));
        let left: Json = serde_json::from_str(lines[at + 1]).unwrap();
        assert_eq!(left["securityReport"]["build"], json!(build));
        assert_eq!(left["securityReport"]["route"], json!("/changed"));
    }
}

#[test]
fn off_without_security_report_in_the_options() {
    let mut r = Route::new("/");
    r.page = Some(PageModule::new(html("<script>steal()</script>")));
    let a = App::builder().route(r).build().unwrap();
    let host = Arc::new(Host::default());
    send(&a, "/", &host);
    assert!(host.tasks.lock().unwrap().is_empty());
}

#[test]
fn page_scripts_takes_linear_time_on_unclosed_tags() {
    // Unclosed tags are in fixtures/scripts.json, shared with the TS runtime; this is the time.
    let start = std::time::Instant::now();
    assert!(page_scripts(&"<script\t".repeat(50_000)).is_empty());
    assert!(page_scripts(&format!("{}x", "<script>".repeat(20_000))).is_empty());
    assert!(start.elapsed().as_millis() < 2_000);
}
