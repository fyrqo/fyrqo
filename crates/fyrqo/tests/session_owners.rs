//! All sessions of a person (RFC 0045), as `packages/fyrqo/test/server/session-owners.test.ts` holds the TypeScript
//! runtime to: `regenerate({ owner })`, `regenerate({ others: 'end' })`, `destroy({ everywhere: true })` and
//! `end_sessions`, for sessions in the cookie, in `ctx.kv` and in a store of the app's own.

use futures_executor::block_on;
use futures_util::future::join;
use fyrqo::app::{EndpointModule, handler_fn};
use fyrqo::data::KvStore;
use fyrqo::session::{KvSessionStore, SessionData, SessionStore};
use fyrqo::{App, AppOptions, Body, BoxFuture, Ctx, Platform, Request, Route, TestPlatform, Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const KEY: &str = "k-0123456789abcdef-0123456789abcdef";
const COOKIE: &str = "__Host-fyrqo-session";
const NOW: f64 = 1_000_000.0;

/// A `ctx.kv` that outlives the process, as far as Fyrqo knows, with what was asked of it.
#[derive(Default)]
struct Recording {
    data: Mutex<HashMap<String, Value>>,
    calls: Mutex<Vec<String>>,
    ttls: Mutex<Vec<f64>>,
    fail_get: AtomicBool,
    fail_set: AtomicBool,
}

fn down<T>(op: &str) -> fyrqo::Result<T> {
    Err(fyrqo::Error::Other(format!("{op}: connection refused")))
}

impl KvStore for Recording {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            self.calls.lock().unwrap().push(format!("get {key}"));
            if self.fail_get.load(Ordering::SeqCst) {
                return down("get");
            }
            Ok(self.data.lock().unwrap().get(key).cloned().unwrap_or(Value::Null))
        })
    }
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, ttl: Option<f64>) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            self.calls.lock().unwrap().push(format!("set {key}"));
            if self.fail_set.load(Ordering::SeqCst) {
                return down("set");
            }
            if key.starts_with("fyrqo:session-owner:") {
                self.ttls.lock().unwrap().extend(ttl);
            }
            self.data.lock().unwrap().insert(key.to_string(), value.clone());
            Ok(())
        })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            self.data.lock().unwrap().remove(key);
            Ok(())
        })
    }
}

/// A store of the app's own.
#[derive(Default)]
struct Own(Mutex<HashMap<String, SessionData>>);

impl SessionStore for Own {
    fn get<'a>(&'a self, id: &'a str) -> BoxFuture<'a, fyrqo::Result<Option<SessionData>>> {
        Box::pin(async move { Ok(self.0.lock().unwrap().get(id).cloned()) })
    }
    fn set<'a>(&'a self, id: &'a str, data: &'a SessionData, _: u64) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            self.0.lock().unwrap().insert(id.to_string(), data.clone());
            Ok(())
        })
    }
    fn delete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            self.0.lock().unwrap().remove(id);
            Ok(())
        })
    }
}

struct Clock(TestPlatform, f64);

impl Platform for Clock {
    fn env(&self, name: &str) -> Option<String> {
        self.0.env(name)
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        self.1 * 1000.0
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.0.sleep(ms)
    }
}

fn at(seconds: f64) -> Arc<dyn Platform> {
    Arc::new(Clock(TestPlatform { env: HashMap::from([("SESSION_SECRET".to_string(), KEY.to_string())]) }, seconds))
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Cookie,
    Kv,
    Own,
}
const KINDS: [Kind; 3] = [Kind::Cookie, Kind::Kv, Kind::Own];

/// What `/slow-…` waits for between reading its session and answering.
type Gate = Arc<Mutex<Option<futures_channel::oneshot::Receiver<()>>>>;

/// The object of `pairs`.
fn options(pairs: &[(&'static str, Value)]) -> Value {
    Value::object(pairs.iter().cloned())
}

async fn act(ctx: &Ctx, path: &str) -> fyrqo::Result<()> {
    let (ann, end) = (("owner", Value::str("ann")), ("others", Value::str("end")));
    match path {
        "in" => {
            ctx.session_regenerate_with(&options(&[ann])).await?;
            ctx.session_set("user", &Value::str("ann"))?;
        }
        "in-others" => {
            ctx.session_regenerate_with(&options(&[ann, end])).await?;
            ctx.session_set("user", &Value::str("ann"))?;
        }
        "in-bob" => {
            ctx.session_regenerate_with(&options(&[("owner", Value::str("bob"))])).await?;
            ctx.session_set("user", &Value::str("bob"))?;
        }
        "in-nobody" => {
            ctx.session_regenerate()?;
            ctx.session_set("user", &Value::str("ann"))?;
        }
        "renew" => drop(ctx.session_regenerate()?),
        "password" => drop(ctx.session_regenerate_with(&options(&[end])).await?),
        "out" => drop(ctx.session_destroy()?),
        "out-everywhere" => drop(ctx.session_destroy_with(&options(&[("everywhere", Value::Bool(true))]))?),
        "end-ann" => ctx.end_sessions("ann").await?,
        "set" => drop(ctx.session_set("late", &Value::Bool(true))?),
        _ => {}
    }
    Ok(())
}

const PATHS: [&str; 16] = [
    "in",
    "in-others",
    "in-bob",
    "in-nobody",
    "me",
    "renew",
    "password",
    "out",
    "out-everywhere",
    "end-ann",
    "slow-set",
    "slow-renew",
    "slow-password",
    "slow-in",
    "slow-in-others",
    "slow-me",
];

struct Site {
    app: App,
    kv: Arc<Recording>,
    gate: Gate,
}

fn builder(kind: Kind, session: serde_json::Value, dev: bool, gate: &Gate) -> fyrqo::app::AppBuilder {
    let mut session: fyrqo::spec::SessionOptions = serde_json::from_value(session).unwrap();
    if kind == Kind::Kv {
        session.store = serde_json::from_value(serde_json::json!("kv")).unwrap();
    }
    let mut app = App::builder().options(AppOptions { session: Some(session), dev, ..Default::default() });
    if kind == Kind::Own {
        app = app.session_store(Arc::new(Own::default()));
    }
    for path in PATHS {
        let mut route = Route::new(&format!("/{path}"));
        let mut e = EndpointModule::default();
        let gate = gate.clone();
        let handler = handler_fn(move |ctx: Arc<Ctx>| {
            let gate = gate.clone();
            async move {
                // The session is read before the handler runs.
                let waits = path.starts_with("slow-").then(|| gate.lock().unwrap().take()).flatten();
                if let Some(open) = waits {
                    let _ = open.await;
                }
                act(&ctx, path.trim_start_matches("slow-")).await?;
                Ok(json(&HashMap::from([("user", ctx.session_get("user")?.to_js_string())])))
            }
        });
        e.handlers.insert("GET".to_string(), handler);
        route.endpoint = Some(e);
        app = app.route(route);
    }
    app
}

fn site_with(kind: Kind, session: serde_json::Value) -> Site {
    let (kv, gate) = (Arc::new(Recording::default()), Gate::default());
    let app = builder(kind, session, false, &gate).kv(kv.clone()).build().unwrap();
    Site { app, kv, gate }
}
fn site(kind: Kind) -> Site {
    site_with(kind, serde_json::json!({}))
}

/// A browser: it keeps the session's cookie of each answer.
#[derive(Clone, Default)]
struct Browser(Option<String>);

impl Browser {
    /// Status, and the session cookie the answer set (`name=` when it expired it).
    async fn ask(&mut self, app: &App, path: &str, now: f64) -> (u16, Option<String>, String) {
        let mut b = fyrqo::http::Request::builder().uri(format!("http://site.test/{path}"));
        if let Some(c) = &self.0 {
            b = b.header("cookie", c);
        }
        let r: Request = b.body(Body::Empty).unwrap();
        let res = app.fetch(r, at(now)).await;
        let lines = res.headers().get_all("set-cookie").iter().filter_map(|v| v.to_str().ok());
        let set =
            lines.filter(|c| c.starts_with(COOKIE)).map(|c| c.split(';').next().unwrap_or_default().to_string()).next();
        if let Some(set) = &set {
            self.0 = (!set.ends_with('=')).then(|| set.clone());
        }
        let status = res.status().as_u16();
        let body = res.into_body().bytes(None).await.unwrap();
        (status, set, String::from_utf8(body.to_vec()).unwrap())
    }
    fn send(&mut self, app: &App, path: &str) -> u16 {
        block_on(self.ask(app, path, NOW)).0
    }
    /// Who is signed in.
    fn user(&mut self, app: &App) -> Option<&'static str> {
        let (status, _, body) = block_on(self.ask(app, "me", NOW));
        assert_eq!(status, 200, "{body}");
        ["ann", "bob"].into_iter().find(|who| body.contains(who))
    }
    fn opened(&self) -> serde_json::Value {
        let sealed = fyrqo::router::decode_uri_component(self.0.as_ref().unwrap().split_once('=').unwrap().1).unwrap();
        serde_json::from_str(&fyrqo::session::open(&sealed, &[KEY.to_string()], COOKIE).unwrap()).unwrap()
    }
}

/// Ann on two devices, and Bob.
fn people(site: &Site) -> [Browser; 3] {
    let [mut phone, mut laptop, mut bob] = <[Browser; 3]>::default();
    assert_eq!([phone.send(&site.app, "in"), laptop.send(&site.app, "in"), bob.send(&site.app, "in-bob")], [200; 3]);
    [phone, laptop, bob]
}

#[test]
fn signing_out_everywhere_ends_the_sessions_of_that_person_only() {
    for kind in KINDS {
        let site = site(kind);
        let app = &site.app;
        let [mut phone, mut laptop, mut bob] = people(&site);
        let mut copied = phone.clone();
        let (status, set, _) = block_on(phone.ask(app, "out-everywhere", NOW));
        assert_eq!((status, set.as_deref()), (200, Some("__Host-fyrqo-session=")), "{kind:?}");
        let users = [phone.user(app), laptop.user(app), copied.user(app), bob.user(app)];
        assert_eq!(users, [None, None, None, Some("bob")], "{kind:?}");
        laptop.send(app, "in");
        assert_eq!([laptop.user(app), copied.user(app)], [Some("ann"), None], "{kind:?}");
    }
}

#[test]
fn after_a_new_password_this_session_stays_and_the_others_end() {
    for kind in KINDS {
        let site = site(kind);
        let app = &site.app;
        let [mut phone, mut laptop, mut bob] = people(&site);
        assert_eq!(phone.send(app, "password"), 200);
        assert_eq!([phone.user(app), laptop.user(app), bob.user(app)], [Some("ann"), None, Some("bob")], "{kind:?}");
        // Both at once, for a session that had no owner.
        laptop.send(app, "in-nobody");
        laptop.send(app, "in-others");
        assert_eq!([phone.user(app), laptop.user(app)], [None, Some("ann")], "{kind:?}");
    }
}

#[test]
fn end_sessions_ends_them_from_another_request_and_from_a_job() {
    for kind in KINDS {
        let (kv, gate) = (Arc::new(Recording::default()), Gate::default());
        let job = fyrqo::jobs::job_fn(|ctx, _| async move {
            ctx.end_sessions("ann").await?;
            Ok(Value::Undefined)
        });
        let manifest = serde_json::json!({ "jobs": { "leave": {
            "attempts": 1, "backoff": "fixed", "minDelay": 0, "maxDelay": 0, "timeout": 1000, "concurrency": 1
        } } });
        let app = builder(kind, serde_json::json!({ "maxAge": 5000 }), false, &gate)
            .kv(kv.clone())
            .job("leave", job)
            .jobs_manifest(serde_json::from_value(manifest).unwrap())
            .build()
            .unwrap();
        let site = Site { app, kv, gate };
        let app = &site.app;
        let [mut phone, mut laptop, mut bob] = people(&site);
        assert_eq!(bob.send(app, "end-ann"), 200);
        assert_eq!([phone.user(app), bob.user(app)], [None, Some("bob")], "{kind:?}");
        phone.send(app, "in");
        assert_eq!(phone.user(app), Some("ann"));
        let platform = at(NOW);
        let jobs = app.jobs().unwrap();
        block_on(jobs.send(&platform, None, "leave", &Value::Undefined, &Value::Undefined)).unwrap();
        assert_eq!(block_on(jobs.drain(&platform)).len(), 1);
        assert_eq!([phone.user(app), laptop.user(app), bob.user(app)], [None, None, Some("bob")], "{kind:?}");
        // As long as a session can live, by the clock of any server.
        #[allow(clippy::cast_precision_loss)]
        let kept = 5000.0 + fyrqo::defaults::SESSION_CLOCK_SKEW as f64;
        assert_eq!(*site.kv.ttls.lock().unwrap(), [kept, kept]);
    }
}

#[test]
fn a_later_regenerate_keeps_the_owner_and_destroy_drops_it() {
    for kind in KINDS {
        let site = site(kind);
        let app = &site.app;
        let [mut phone, _, mut bob] = people(&site);
        phone.send(app, "renew");
        assert_eq!((phone.user(app), phone.opened()["o"].as_str()), (Some("ann"), Some("ann")));
        bob.send(app, "end-ann");
        assert_eq!(phone.user(app), None);
        bob.send(app, "out");
        bob.send(app, "in-nobody");
        assert_eq!(bob.opened().get("o"), None);
    }
}

#[test]
fn a_request_that_runs_while_the_sessions_end_does_not_bring_its_own_back() {
    for kind in KINDS {
        for (path, now, answer) in [
            ("slow-set", NOW, 200),
            ("slow-renew", NOW, 200),
            ("slow-password", NOW, 500),
            ("slow-in", NOW, 500),
            ("slow-in-others", NOW, 500),
            ("slow-me", NOW + 200.0, 200),
        ] {
            // The last one only prolongs its session.
            let site = site_with(kind, serde_json::json!({ "idle": 400 }));
            let app = &site.app;
            let [mut phone, mut laptop, _] = people(&site);
            let (go, open) = futures_channel::oneshot::channel();
            *site.gate.lock().unwrap() = Some(open);
            let mut late = laptop.clone();
            let ended = async {
                assert_eq!(phone.ask(app, "password", now).await.0, 200);
                go.send(()).unwrap();
            };
            let ((status, set, _), ()) = block_on(join(late.ask(app, path, now), ended));
            assert_eq!((status, set), (answer, None), "{kind:?} {path}");
            assert_eq!(
                [late.user(app), laptop.user(app), phone.user(app)],
                [None, None, Some("ann")],
                "{kind:?} {path}"
            );
        }
        // One that did not end is prolonged, with its owner.
        let site = site_with(kind, serde_json::json!({ "idle": 400 }));
        let [mut phone, ..] = people(&site);
        let (_, set, _) = block_on(phone.ask(&site.app, "me", NOW + 200.0));
        assert!(set.is_some(), "{kind:?}");
        assert_eq!((phone.opened()["o"].as_str(), phone.user(&site.app)), (Some("ann"), Some("ann")));
    }
}

#[test]
fn a_kv_that_fails_fails_the_request() {
    for kind in KINDS {
        let site = site(kind);
        let app = &site.app;
        let [mut phone, mut laptop, _] = people(&site);
        phone.send(app, "password");
        site.kv.fail_get.store(true, Ordering::SeqCst);
        assert_eq!([phone.send(app, "me"), laptop.send(app, "me")], [500, 500], "{kind:?}");
        site.kv.fail_get.store(false, Ordering::SeqCst);
        site.kv.fail_set.store(true, Ordering::SeqCst);
        for path in ["out-everywhere", "password", "end-ann"] {
            assert_eq!(phone.send(app, path), 500, "{kind:?} {path}");
        }
        site.kv.fail_set.store(false, Ordering::SeqCst);
        assert_eq!([phone.user(app), laptop.user(app)], [Some("ann"), None], "{kind:?}");
    }
}

#[test]
fn a_session_without_an_owner_costs_no_look_into_the_kv() {
    let site = site(Kind::Cookie);
    let mut visitor = Browser::default();
    for path in ["in-nobody", "renew", "me", "out", "in-nobody"] {
        assert_eq!(visitor.send(&site.app, path), 200);
    }
    assert!(site.kv.calls.lock().unwrap().is_empty());
    let mut keys: Vec<String> = visitor.opened().as_object().unwrap().keys().cloned().collect();
    keys.sort();
    assert_eq!(keys, ["a", "c", "d", "i", "r"]);
    // With one it is one look.
    visitor.send(&site.app, "in");
    site.kv.calls.lock().unwrap().clear();
    visitor.user(&site.app);
    assert_eq!(*site.kv.calls.lock().unwrap(), ["get fyrqo:session-owner:ann"]);
}

#[test]
fn without_an_owner_nobody_can_say_which_are_the_others() {
    let site = site(Kind::Cookie);
    let mut visitor = Browser::default();
    // Nobody is signed in: nothing to end.
    assert_eq!(visitor.send(&site.app, "out-everywhere"), 200);
    visitor.send(&site.app, "in-nobody");
    assert_eq!([visitor.send(&site.app, "out-everywhere"), visitor.send(&site.app, "password")], [500, 500]);
    assert_eq!(visitor.user(&site.app), Some("ann"));
}

#[test]
fn an_owner_is_a_text_of_1_to_256_bytes() {
    let mut ctx = Ctx::detached();
    ctx.kv = Some(Arc::new(Recording::default()));
    let end = |owner: &Value| block_on(ctx.end_sessions_of(owner));
    let long = [Value::str("x".repeat(257)), Value::str("é".repeat(129))];
    for wrong in [Value::str(""), Value::Number(5.0), Value::Null, Value::Undefined].into_iter().chain(long) {
        let said = end(&wrong).unwrap_err().to_string();
        assert!(said.contains("`owner` is a text of 1 to 256 bytes"), "{said}");
    }
    assert!(end(&Value::str("é".repeat(128))).is_ok());
}

#[test]
fn a_kv_in_memory_would_forget_which_sessions_ended() {
    let gate = Gate::default();
    let none = || serde_json::json!({});
    for kind in [Kind::Cookie, Kind::Own] {
        let app = builder(kind, none(), false, &gate).build().unwrap();
        let mut visitor = Browser::default();
        assert_eq!([visitor.send(&app, "in"), visitor.send(&app, "end-ann")], [500, 500], "{kind:?}");
        // One from before is none: nobody can say whether it ended.
        let before = site(kind);
        let [mut phone, ..] = people(&before);
        if kind == Kind::Cookie {
            assert_eq!(phone.user(&app), None);
        }
        // `session_store` takes the place of the option.
        if kind == Kind::Own {
            let app = builder(Kind::Kv, none(), false, &gate).session_store(Arc::new(Own::default())).build().unwrap();
            assert_eq!([visitor.send(&app, "in"), visitor.send(&app, "end-ann")], [500, 500]);
        }
        // In development it works.
        let app = builder(kind, none(), true, &gate).build().unwrap();
        assert_eq!([visitor.send(&app, "in"), visitor.send(&app, "end-ann")], [200, 200], "{kind:?}");
    }
    // Sessions in the same memory end with it.
    let memory = builder(Kind::Cookie, none(), false, &gate).session_store(Arc::new(KvSessionStore::memory()));
    for app in [builder(Kind::Kv, none(), false, &gate).build().unwrap(), memory.build().unwrap()] {
        let mut visitor = Browser::default();
        assert_eq!([visitor.send(&app, "in"), visitor.send(&app, "me")], [200, 200]);
        assert_eq!(visitor.user(&app), Some("ann"));
        visitor.send(&app, "end-ann");
        assert_eq!(visitor.user(&app), None);
    }
}
