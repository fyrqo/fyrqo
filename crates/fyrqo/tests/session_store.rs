//! `App::builder().session_store(…)`: an app's own session store (RFC 0018). Only the id in the cookie, the data in
//! the store; rotation and sign-out remove the old id; the cookie's timeouts hold whatever the store keeps; and a
//! store that fails fails the request instead of letting it go on without, or with a stale, session.

use futures_executor::block_on;
use fyrqo::app::{EndpointModule, error_fn, handler_fn, load_fn};
use fyrqo::session::{SessionData, SessionStore};
use fyrqo::{
    App, AppOptions, Body, Boundary, BoxFuture, Fallback, PageModule, Platform, Request, Route, TestPlatform, Value,
    json,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const KEY: &str = "k-0123456789abcdef-0123456789abcdef";
const COOKIE: &str = "__Host-fyrqo-session";

/// A store in memory that remembers each write's time to live, and fails on demand.
#[derive(Default)]
struct Recording {
    data: Mutex<HashMap<String, (SessionData, u64)>>,
    fail_get: AtomicBool,
    fail_set: AtomicBool,
    fail_delete: AtomicBool,
}

fn down(op: &str) -> fyrqo::Error {
    fyrqo::Error::Other(format!("{op}: connection refused"))
}

impl SessionStore for Recording {
    fn get<'a>(&'a self, id: &'a str) -> BoxFuture<'a, fyrqo::Result<Option<SessionData>>> {
        Box::pin(async move {
            if self.fail_get.load(Ordering::SeqCst) {
                return Err(down("get"));
            }
            Ok(self.data.lock().unwrap().get(id).map(|(d, _)| d.clone()))
        })
    }
    fn set<'a>(&'a self, id: &'a str, data: &'a SessionData, ttl: u64) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            if self.fail_set.load(Ordering::SeqCst) {
                return Err(down("set"));
            }
            self.data.lock().unwrap().insert(id.to_string(), (data.clone(), ttl));
            Ok(())
        })
    }
    fn delete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            if self.fail_delete.load(Ordering::SeqCst) {
                return Err(down("delete"));
            }
            self.data.lock().unwrap().remove(id);
            Ok(())
        })
    }
}

/// The session keys, and a clock a test sets (seconds).
struct Clock {
    env: TestPlatform,
    now: f64,
}

impl Platform for Clock {
    fn env(&self, name: &str) -> Option<String> {
        self.env.env(name)
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        self.now * 1000.0
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.env.sleep(ms)
    }
}

fn at(seconds: f64) -> Arc<dyn Platform> {
    let env = TestPlatform { env: HashMap::from([("SESSION_SECRET".to_string(), KEY.to_string())]) };
    Arc::new(Clock { env, now: seconds })
}

/// `POST /login` signs in (a new id), `GET /me` needs a session, `POST /logout` ends it.
fn app(store: Arc<dyn SessionStore>) -> App {
    heard_app(store, Arc::default())
}

/// [`app`], and what `handleError` hears of it.
fn heard_app(store: Arc<dyn SessionStore>, heard: Arc<Mutex<Vec<String>>>) -> App {
    let mut login = Route::new("/login");
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "POST".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            ctx.session_regenerate()?;
            ctx.session_set("user", &Value::str("ada"))?;
            Ok(json(&HashMap::from([("ok", true)])))
        }),
    );
    login.endpoint = Some(e);
    let mut me = Route::new("/me");
    let mut e = EndpointModule {
        guard: Some(load_fn(|ctx: Arc<fyrqo::Ctx>| async move { ctx.session_has("user") })),
        ..Default::default()
    };
    e.handlers.insert(
        "GET".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            Ok(json(&HashMap::from([("user", ctx.session_get("user")?.to_js_string())])))
        }),
    );
    me.endpoint = Some(e);
    let mut out = Route::new("/logout");
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "POST".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            ctx.session_destroy()?;
            Ok(json(&HashMap::from([("ok", true)])))
        }),
    );
    out.endpoint = Some(e);
    let session: fyrqo::spec::SessionOptions = serde_json::from_value(serde_json::json!({})).unwrap();
    let options = AppOptions { session: Some(session), ..Default::default() };
    let hear = error_fn(move |v: Value| {
        let part = |name: &str| v.get(name).to_js_string();
        let (id, message) = (v.get("ctx").get("requestId").to_js_string(), v.get("error").get("message"));
        heard.lock().unwrap().push(format!("{id} {} {} {}", part("where"), part("status"), message.to_js_string()));
        async { Ok(Value::Undefined) }
    });
    let sorry = PageModule::new(Arc::new(|_, props: Value| {
        Box::pin(async move { Ok(Value::html(format!("<h1>Sorry: {}</h1>", props.get("message").to_js_string()))) })
    }));
    let error = Boundary { page: sorry, layouts: Vec::new() };
    App::builder()
        .route(login)
        .route(me)
        .route(out)
        .fallback(Fallback { pattern: "/".into(), error: Some(Arc::new(error)), not_found: None })
        .options(options)
        .session_store(store)
        .on_error(hear)
        .build()
        .unwrap()
}

/// Sends a request: its status, the session cookie it set (`name=value`, or `name=` when it expired it), its body.
fn send(app: &App, method: &str, path: &str, cookie: Option<&str>, now: f64) -> (u16, Option<String>, String) {
    let mut b = fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{path}"));
    if let Some(c) = cookie {
        b = b.header("cookie", c);
    }
    if method == "POST" {
        b = b.header("content-type", "application/json");
    }
    let r: Request = b.body(if method == "POST" { Body::from("{}".to_string()) } else { Body::Empty }).unwrap();
    block_on(async {
        let res = app.fetch(r, at(now)).await;
        let status = res.status().as_u16();
        let set = res
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|c| c.starts_with(COOKIE))
            .map(|c| c.split(';').next().unwrap_or_default().to_string());
        let body = res.into_body().bytes(None).await.unwrap();
        (status, set, String::from_utf8(body.to_vec()).unwrap())
    })
}

/// What a session cookie opens to.
fn opened(cookie: &str) -> serde_json::Value {
    let sealed = fyrqo::router::decode_uri_component(cookie.split_once('=').unwrap().1).unwrap();
    serde_json::from_str(&fyrqo::session::open(&sealed, &[KEY.to_string()], COOKIE).unwrap()).unwrap()
}

#[test]
fn only_the_id_is_in_the_cookie_and_the_data_in_the_store() {
    let store = Arc::new(Recording::default());
    let app = app(store.clone());
    let (status, cookie, _) = send(&app, "POST", "/login", None, 1000.0);
    assert_eq!(status, 200);
    let cookie = cookie.expect("a session cookie");
    let payload = opened(&cookie);
    assert_eq!(payload["d"], serde_json::json!({}));
    assert_eq!(payload["s"], 1);
    let id = payload["i"].as_str().unwrap().to_string();
    // 16 random bytes, base64url: the store's key is never one a client chose.
    assert_eq!(id.len(), 22);
    let (data, ttl) = store.data.lock().unwrap().get(&id).cloned().expect("stored");
    assert_eq!(data.get("user"), Some(&serde_json::json!("ada")));
    // As long as the session can live: the idle timeout, below the absolute one.
    assert_eq!(ttl, fyrqo::defaults::SESSION_IDLE);
    assert_eq!(send(&app, "GET", "/me", Some(&cookie), 1001.0).2, "{\"user\":\"ada\"}");
}

#[test]
fn signing_in_again_rotates_the_id_and_signing_out_deletes_it() {
    let store = Arc::new(Recording::default());
    let app = app(store.clone());
    let first = send(&app, "POST", "/login", None, 1000.0).1.unwrap();
    let old = opened(&first)["i"].as_str().unwrap().to_string();
    let second = send(&app, "POST", "/login", Some(&first), 1001.0).1.unwrap();
    let new = opened(&second)["i"].as_str().unwrap().to_string();
    assert_ne!(old, new);
    assert!(!store.data.lock().unwrap().contains_key(&old), "the replaced id is gone from the store");
    assert_eq!(send(&app, "GET", "/me", Some(&first), 1002.0).0, 403);
    assert_eq!(send(&app, "GET", "/me", Some(&second), 1002.0).0, 200);
    let (status, expired, _) = send(&app, "POST", "/logout", Some(&second), 1003.0);
    assert_eq!((status, expired.as_deref()), (200, Some("__Host-fyrqo-session=")));
    assert!(store.data.lock().unwrap().is_empty(), "signed out on the server too");
    // A copy of the cookie kept by someone else no longer works.
    assert_eq!(send(&app, "GET", "/me", Some(&second), 1004.0).0, 403);
}

#[test]
fn the_cookies_timeouts_hold_whatever_the_store_keeps() {
    // The store here never expires anything: the idle and absolute timeouts are the cookie's.
    let store = Arc::new(Recording::default());
    let app = app(store.clone());
    let cookie = send(&app, "POST", "/login", None, 1000.0).1.unwrap();
    let idle = fyrqo::defaults::SESSION_IDLE as f64;
    assert_eq!(send(&app, "GET", "/me", Some(&cookie), 1000.0 + idle - 1.0).0, 200);
    assert_eq!(send(&app, "GET", "/me", Some(&cookie), 1000.0 + idle).0, 403);
    // Data the store dropped (its time to live) ends the session too.
    store.data.lock().unwrap().clear();
    assert_eq!(send(&app, "GET", "/me", Some(&cookie), 1001.0).0, 403);
}

#[test]
fn a_store_that_fails_fails_the_request_closed() {
    let store = Arc::new(Recording::default());
    let app = app(store.clone());
    let cookie = send(&app, "POST", "/login", None, 1000.0).1.unwrap();
    // Reading: neither the session (open) nor an anonymous visitor (the guard's own answer) but a 500.
    store.fail_get.store(true, Ordering::SeqCst);
    let (status, set, body) = send(&app, "GET", "/me", Some(&cookie), 1001.0);
    assert_eq!((status, set), (500, None));
    assert!(body.contains("Something went wrong") && !body.contains("ada"), "{body}");
    store.fail_get.store(false, Ordering::SeqCst);
    // Signing out: the store kept the session, so the answer is not "signed out", and the cookie stays.
    store.fail_delete.store(true, Ordering::SeqCst);
    let (status, set, _) = send(&app, "POST", "/logout", Some(&cookie), 1002.0);
    assert_eq!((status, set), (500, None));
    store.fail_delete.store(false, Ordering::SeqCst);
    // Signing in: no cookie for data the store didn't keep.
    store.fail_set.store(true, Ordering::SeqCst);
    let (status, set, _) = send(&app, "POST", "/login", None, 1003.0);
    assert_eq!((status, set), (500, None));
}

#[test]
fn a_store_that_fails_is_told_to_handle_error_once_and_a_browser_gets_the_apps_error_page() {
    let store = Arc::new(Recording::default());
    let heard: Arc<Mutex<Vec<String>>> = Arc::default();
    let app = heard_app(store.clone(), heard.clone());
    let cookie = send(&app, "POST", "/login", None, 1000.0).1.unwrap();
    let ask = |method: &str, path: &str, id: &str, accept: &str| {
        let r = fyrqo::http::Request::builder()
            .method(method)
            .uri(format!("http://site.test{path}"))
            .header("cookie", &cookie)
            .header("accept", accept)
            .header("x-request-id", id)
            .body(Body::Empty)
            .unwrap();
        block_on(async {
            let res = app.fetch(r, at(1001.0)).await;
            let cache = res.headers().get("cache-control").map(|v| v.to_str().unwrap().to_string());
            let status = res.status().as_u16();
            let body = String::from_utf8(res.into_body().bytes(None).await.unwrap().to_vec()).unwrap();
            (status, cache, body, std::mem::take(&mut *heard.lock().unwrap()))
        })
    };
    let json = r#"{"type":"about:blank","title":"Internal Server Error","status":500,"detail":"Something went wrong","message":"Something went wrong"}"#;
    store.fail_get.store(true, Ordering::SeqCst);
    let (status, cache, body, told) = ask("GET", "/nowhere", "read-1", "text/html");
    assert_eq!((status, cache.as_deref()), (500, Some("no-store")));
    assert!(body.contains("<h1>Sorry: Something went wrong</h1>"), "{body}");
    assert_eq!(told, ["read-1 request 500 Error: [fyrqo] session store: get failed (get: connection refused)"]);
    let (status, _, body, told) = ask("GET", "/me", "read-2", "application/json");
    assert_eq!((status, body.as_str(), told.len()), (500, json, 1));
    store.fail_get.store(false, Ordering::SeqCst);
    store.fail_delete.store(true, Ordering::SeqCst);
    let (status, _, body, told) = ask("POST", "/logout", "write-1", "application/json");
    assert_eq!((status, body.as_str()), (500, json));
    assert_eq!(told, ["write-1 request 500 Error: [fyrqo] session store: delete failed (delete: connection refused)"]);
}
