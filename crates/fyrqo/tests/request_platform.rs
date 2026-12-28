//! Whose platform the `ctx` of a Rust function is: that of the request that called it, however many run at once, in
//! the work a request leaves behind and in a body that streams late too. What belongs to nobody in particular (a copy
//! cached for everyone, a job, `init`) sees no visitor, and neither does code outside every request.

use futures_executor::block_on;
use futures_util::future::{join, join_all};
use fyrqo::app::{EndpointModule, handler_fn};
use fyrqo::beside::Line;
use fyrqo::program::Function;
use fyrqo::pubsub::{self, PubSub};
use fyrqo::realtime::{Channel, WsUpgrade};
use fyrqo::{
    App, Body, BoxFuture, Ctx, Method, PageModule, Platform, Request, Response, Revalidate, Route, TestPlatform, Value,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::task::Poll;

/// A host that knows who asks (every field says the visitor's name), and keeps background work for the test to run.
struct Host {
    visitor: &'static str,
    tasks: Mutex<Vec<BoxFuture<'static, ()>>>,
}

fn host(visitor: &'static str) -> Arc<Host> {
    Arc::new(Host { visitor, tasks: Mutex::default() })
}

impl Host {
    /// Runs the background work, and the work it starts.
    async fn settle(&self) {
        loop {
            let tasks = std::mem::take(&mut *self.tasks.lock().unwrap());
            if tasks.is_empty() {
                return;
            }
            join_all(tasks).await;
        }
    }
}

impl Platform for Host {
    fn env(&self, name: &str) -> Option<String> {
        (name == "HOST").then(|| self.visitor.into())
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.tasks.lock().unwrap().push(task);
    }
    fn now_ms(&self) -> f64 {
        TestPlatform::default().now_ms()
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
    fn client_address(&self) -> Option<String> {
        Some(self.visitor.into())
    }
    fn country(&self) -> Option<String> {
        Some(self.visitor.into())
    }
    fn request_id(&self) -> Option<String> {
        Some(self.visitor.into())
    }
    fn trace_id(&self) -> Option<String> {
        Some(self.visitor.into())
    }
    fn tls_peer(&self) -> Option<Arc<fyrqo::spec::TlsPeer>> {
        Some(Arc::new(fyrqo::spec::TlsPeer { subject: self.visitor.into(), ..Default::default() }))
    }
    fn allow_locale_cookie(&self) -> bool {
        false
    }
    fn can_upgrade(&self) -> bool {
        true
    }
    fn beside(&self, id: &'static str, _request: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        Box::pin(async move { Err(carried(id)) })
    }
    fn beside_route(&self, id: &'static str, _request: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Line>> {
        Box::pin(async move { Err(carried(id)) })
    }
    fn program(&self, function: Function, _request: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        Box::pin(async move { Err(carried(function.name)) })
    }
    fn apart(&self, _most: Option<usize>, _work: Box<dyn FnOnce() + Send>) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
}

/// That the host was asked to carry a call: this one has nothing that answers it.
fn carried(what: &str) -> fyrqo::Error {
    fyrqo::Error::Other(format!("the host carries {what}"))
}

/// The visitor a context names: `nobody` when no field says anything.
fn visitor_of(ctx: &Ctx) -> String {
    let p = &ctx.platform;
    let peer = p.tls_peer().map(|c| c.subject.clone());
    let named: Vec<String> =
        [p.client_address(), p.country(), p.request_id(), p.trace_id(), peer].into_iter().flatten().collect();
    match named.first() {
        None if p.allow_locale_cookie() => "nobody".into(),
        Some(one) if named.len() == 5 && named.iter().all(|n| n == one) => one.clone(),
        _ => format!("a mix of {named:?}"),
    }
}

#[fyrqo::export]
pub fn visitor(ctx: &Ctx) -> String {
    visitor_of(ctx)
}

/// Calls the export as compiled TypeScript does.
async fn ask() -> String {
    __fyrqo_export_visitor(Vec::new()).await.unwrap().as_str().unwrap().to_string()
}

/// An `.await` during which the other requests of a `join` run.
async fn meanwhile() {
    let mut waited = false;
    std::future::poll_fn(|cx| {
        if std::mem::replace(&mut waited, true) {
            return Poll::Ready(());
        }
        cx.waker().wake_by_ref();
        Poll::Pending
    })
    .await;
}

/// The visitor before and after an `.await`.
async fn ask_twice() -> String {
    let before = ask().await;
    meanwhile().await;
    format!("{before} {}", ask().await)
}

fn request(method: &str, uri: &str, headers: &[(&str, &str)], body: &str) -> Request {
    let mut b = fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{uri}"));
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(if body.is_empty() { Body::Empty } else { Body::from(body.to_string()) }).unwrap()
}

async fn read(response: Response) -> String {
    String::from_utf8(response.into_body().bytes(None).await.unwrap().to_vec()).unwrap()
}

async fn get(app: &App, uri: &str, host: &Arc<Host>) -> String {
    read(app.fetch(request("GET", uri, &[], ""), host.clone()).await).await
}

type Seen = Arc<Mutex<Vec<String>>>;

fn seen(list: &Seen) -> Vec<String> {
    std::mem::take(&mut *list.lock().unwrap())
}

/// A hook of the app that notes whom it sees, before and after an `.await`.
fn noting(list: &Seen, name: &'static str) -> fyrqo::app::ErrorFn {
    let list = list.clone();
    fyrqo::app::error_fn(move |_input| {
        let list = list.clone();
        async move {
            let said = ask_twice().await;
            list.lock().unwrap().push(format!("{name}: {said}"));
            Ok(Value::Undefined)
        }
    })
}

#[test]
fn overlapping_requests_each_keep_their_own_platform() {
    let app = App::builder()
        .api(Method::GET, "/who", |_ctx| async move { Ok(fyrqo::text(ask_twice().await, 200)) })
        .build()
        .unwrap();
    let (ada, grace) = (host("ada"), host("grace"));
    let answers = block_on(join(get(&app, "/who", &ada), get(&app, "/who", &grace)));
    assert_eq!(answers, ("ada ada".to_string(), "grace grace".to_string()));
}

#[test]
fn deferred_work_runs_on_the_platform_of_its_request() {
    let list = Seen::default();
    let told = list.clone();
    let app = App::builder()
        .api(Method::GET, "/later", move |ctx| {
            let told = told.clone();
            async move {
                let caller = visitor_of(&ctx);
                ctx.defer(Box::pin(async move {
                    let said = ask_twice().await;
                    told.lock().unwrap().push(format!("{caller}: {said}"));
                    Ok(Value::Undefined)
                }))
                .await;
                Ok(fyrqo::text("ok", 200))
            }
        })
        .build()
        .unwrap();
    let (ada, grace) = (host("ada"), host("grace"));
    block_on(async {
        join(get(&app, "/later", &ada), get(&app, "/later", &grace)).await;
        join(ada.settle(), grace.settle()).await;
    });
    let mut said = seen(&list);
    said.sort();
    assert_eq!(said, ["ada: ada ada", "grace: grace grace"]);
}

#[test]
fn a_promise_stays_with_the_request_that_made_it() {
    let made = Arc::new(Mutex::new(Value::Undefined));
    let (put, take) = (made.clone(), made);
    let app = App::builder()
        .api(Method::GET, "/make", move |_ctx| {
            *put.lock().unwrap() = fyrqo::defer(async { Ok(Value::str(ask_twice().await)) });
            async { Ok(fyrqo::text("ok", 200)) }
        })
        .api(Method::GET, "/wait", move |_ctx| {
            let made = take.lock().unwrap().clone();
            async move {
                let Value::Promise(promise) = made else { panic!("no promise") };
                let said = promise.0.await.unwrap();
                Ok(fyrqo::text(format!("{}, then {}", said.as_str().unwrap(), ask().await), 200))
            }
        })
        .build()
        .unwrap();
    // Nobody has waited for it when the other request comes: that one drives it.
    block_on(get(&app, "/make", &host("ada")));
    assert_eq!(block_on(get(&app, "/wait", &host("grace"))), "ada ada, then grace");
}

/// Notes whom a `ctx` names when it drops.
struct Guard(Seen);

impl Drop for Guard {
    fn drop(&mut self) {
        self.0.lock().unwrap().push(visitor_of(&Ctx::detached()));
    }
}

#[test]
fn unfinished_work_is_let_go_on_the_platform_of_its_request() {
    let list = Seen::default();
    let told = list.clone();
    let made = Arc::new(Mutex::new(Value::Undefined));
    let (put, take) = (made.clone(), made);
    let app = App::builder()
        .api(Method::GET, "/make", move |_ctx| {
            let guard = Guard(told.clone());
            *put.lock().unwrap() = fyrqo::defer(async move {
                let _guard = guard;
                std::future::pending::<fyrqo::Result<Value>>().await
            });
            async { Ok(fyrqo::text("ok", 200)) }
        })
        .api(Method::GET, "/drop", move |_ctx| {
            let take = take.clone();
            async move {
                drop(std::mem::take(&mut *take.lock().unwrap()));
                Ok(fyrqo::text(ask().await, 200))
            }
        })
        .build()
        .unwrap();
    block_on(get(&app, "/make", &host("ada")));
    assert_eq!(block_on(get(&app, "/drop", &host("grace"))), "grace");
    assert_eq!(seen(&list), ["ada"]);
}

/// A page whose only content is a region still pending when the shell goes out.
fn late_page() -> Route {
    let mut route = Route::new("/late");
    route.page = Some(PageModule::new(Arc::new(|r: fyrqo::Render, _props: Value| {
        Box::pin(async move {
            r.suspense(
                |_| {
                    Box::pin(async move {
                        meanwhile().await;
                        Ok(Value::html(format!("<p>{}</p>", ask_twice().await)))
                    })
                },
                |_| async { Ok(Value::html("…")) },
            )
            .await
        })
    })));
    route
}

#[test]
fn a_body_that_streams_late_runs_on_the_platform_of_its_request() {
    let app = App::builder()
        .route(late_page())
        .api(Method::GET, "/stream", |_ctx| async move {
            let chunk = async { Ok(ask_twice().await.into()) };
            Ok(Response::new(Body::stream(futures_util::stream::once(chunk))))
        })
        .build()
        .unwrap();
    for (path, accept) in [("/late", "text/html"), ("/stream", "*/*")] {
        let ask = |host| app.fetch(request("GET", path, &[("accept", accept)], ""), host);
        let (ada, grace) = block_on(async {
            // Both have answered before either body is read.
            let (ada, grace) = join(ask(host("ada")), ask(host("grace"))).await;
            join(read(ada), read(grace)).await
        });
        assert!(ada.contains("ada ada") && !ada.contains("grace"), "{path}: {ada}");
        assert!(grace.contains("grace grace") && !grace.contains("ada"), "{path}: {grace}");
    }
}

async fn broken_chunk() -> Result<bytes::Bytes, fyrqo::body::BoxError> {
    meanwhile().await;
    panic!("in a body")
}

#[test]
fn a_request_made_while_another_runs_gives_the_platform_back() {
    let inner = App::builder()
        .api(Method::GET, "/who", |_ctx| async move { Ok(fyrqo::text(ask_twice().await, 200)) })
        .build()
        .unwrap();
    let inner = Arc::new(inner);
    let app = App::builder()
        .api(Method::GET, "/outer", move |_ctx| {
            let inner = inner.clone();
            async move {
                let nested = get(&inner, "/who", &host("grace")).await;
                Ok(fyrqo::text(format!("{nested}, then {}", ask().await), 200))
            }
        })
        .api(Method::GET, "/panic", |_ctx| async {
            Ok(Response::new(Body::stream(futures_util::stream::once(broken_chunk()))))
        })
        .build()
        .unwrap();
    assert_eq!(block_on(get(&app, "/outer", &host("ada"))), "grace grace, then ada");
    // A body that panics leaves nothing behind on the thread either: the server goes on with the next request.
    let run = std::panic::AssertUnwindSafe(|| block_on(get(&app, "/panic", &host("ada"))));
    assert!(std::panic::catch_unwind(run).is_err());
    assert_eq!(block_on(ask()), "nobody");
}

#[test]
fn a_copy_cached_for_everyone_is_rendered_for_nobody_in_particular() {
    let answer = |ctx: Arc<Ctx>| async move {
        let given = visitor_of(&ctx);
        Ok(fyrqo::text(format!("{given} {}", ask_twice().await), 200))
    };
    let mut endpoint = EndpointModule {
        revalidate: Some(Revalidate { after: Some(0.0), stale: Some(3600.0), ..Revalidate::default() }),
        ..Default::default()
    };
    endpoint.handlers.insert("GET".to_string(), handler_fn(answer));
    let mut route = Route::new("/copy");
    route.endpoint = Some(endpoint);
    let app = App::builder().route(route).build().unwrap();
    let ada = host("ada");
    let first = block_on(app.fetch(request("GET", "/copy", &[], ""), ada));
    assert_eq!(first.headers()["x-fyrqo-cache"], "MISS");
    assert_eq!(block_on(read(first)), "nobody nobody nobody");
    // Grace gets that copy, and causes the refresh the next visitor gets.
    let grace = host("grace");
    let stale = block_on(app.fetch(request("GET", "/copy", &[], ""), grace.clone()));
    assert_eq!(stale.headers()["x-fyrqo-cache"], "STALE");
    block_on(grace.settle());
    assert_eq!(block_on(get(&app, "/copy", &host("alan"))), "nobody nobody nobody");
}

#[test]
fn a_copy_cached_for_everyone_reaches_all_that_the_host_runs() {
    let answer = |ctx: Arc<Ctx>| async move {
        let ran = Arc::new(AtomicUsize::new(0));
        let runs = ran.clone();
        // This host takes the work and never does it, unlike the default of the trait.
        let work = move || {
            runs.fetch_add(1, Relaxed);
        };
        ctx.platform.apart(None, Box::new(work)).await;
        let function =
            Function { name: "slug", unit: "slug", language: "Duoryn", error: "DuorynError", takes: 0, library: None };
        let told = [
            fyrqo::beside::call("a.ts#slug", Vec::new()).await.err().map(|e| e.to_string()),
            fyrqo::beside::endpoint("r.ts#GET", ctx.clone()).await.err().map(|e| e.to_string()),
            fyrqo::program::call(function, &[]).await.err().map(|e| e.to_string()),
            Some(ran.load(Relaxed).to_string()),
        ];
        Ok(fyrqo::text(told.map(Option::unwrap_or_default).join(", "), 200))
    };
    let mut endpoint = EndpointModule {
        revalidate: Some(Revalidate { after: Some(60.0), ..Revalidate::default() }),
        ..Default::default()
    };
    endpoint.handlers.insert("GET".to_string(), handler_fn(answer));
    let mut route = Route::new("/copy");
    route.endpoint = Some(endpoint);
    let app = App::builder().route(route).build().unwrap();
    let expected = "the host carries a.ts#slug, the host carries r.ts#GET, the host carries slug, 0";
    assert_eq!(block_on(get(&app, "/copy", &host("ada"))), expected);
}

#[test]
fn a_copy_that_fails_is_reported_with_the_request_that_caused_it() {
    let list = Seen::default();
    let told = list.clone();
    let runs = AtomicUsize::new(0);
    // The first run gives the copy, the next one fails.
    let answer = move |_ctx| {
        let first = runs.fetch_add(1, Relaxed) == 0;
        async move { if first { Ok(fyrqo::text("copy", 200)) } else { Err(fyrqo::other("down")) } }
    };
    let mut endpoint = EndpointModule {
        revalidate: Some(Revalidate { after: Some(0.0), stale: Some(3600.0), ..Revalidate::default() }),
        ..Default::default()
    };
    endpoint.handlers.insert("GET".to_string(), handler_fn(answer));
    let mut route = Route::new("/copy");
    route.endpoint = Some(endpoint);
    let hook = fyrqo::app::error_fn(move |report| {
        let told = told.clone();
        async move {
            let (place, id) = (report.get("where"), report.get("ctx").get("requestId"));
            let said = ask().await;
            told.lock().unwrap().push(format!("{} {}, called on {said}", place.to_js_string(), id.to_js_string()));
            Ok(Value::Undefined)
        }
    });
    let app = App::builder().route(route).on_error(hook).build().unwrap();
    let (ada, grace) = (host("ada"), host("grace"));
    block_on(async {
        assert_eq!(get(&app, "/copy", &ada).await, "copy");
        ada.settle().await;
        // Grace gets that copy too, and causes the refresh that fails.
        assert_eq!(get(&app, "/copy", &grace).await, "copy");
        grace.settle().await;
    });
    assert_eq!(seen(&list), ["regenerate grace, called on grace"]);
}

#[test]
fn audit_events_and_security_reports_are_told_on_the_platform_of_their_request() {
    let list = Seen::default();
    let inventory = serde_json::json!({
        "version": 1, "build": "platform", "reasons": {}, "routes": {}, "headers": [], "unlisted": [],
    });
    let options = serde_json::json!({ "securityReport": { "inventory": inventory } });
    let mut page = Route::new("/changed");
    page.page = Some(PageModule::new(Arc::new(|_r: fyrqo::Render, _props: Value| {
        Box::pin(async { Ok(Value::html("<script>added()</script>")) })
    })));
    let app = App::builder()
        .route(page)
        .api(Method::GET, "/act", |ctx| async move {
            ctx.audit("acted", Value::Undefined);
            Ok(fyrqo::text("ok", 200))
        })
        .audit(noting(&list, "audit"))
        .security_report(noting(&list, "report"))
        .options(fyrqo::AppOptions::from_json(&options.to_string()).unwrap())
        .build()
        .unwrap();
    let ada = host("ada");
    block_on(async {
        get(&app, "/act", &ada).await;
        get(&app, "/changed", &ada).await;
        ada.settle().await;
    });
    assert_eq!(seen(&list), ["audit: ada ada", "report: ada ada"]);
}

#[test]
fn a_channel_keeps_the_platform_of_the_request_that_opened_it() {
    let list = Seen::default();
    let handler = |name: &'static str| {
        let list = list.clone();
        fyrqo::realtime::handler_fn(move |_conn, _data| {
            let list = list.clone();
            async move {
                let said = ask_twice().await;
                list.lock().unwrap().push(format!("{name}: {said}"));
                Ok(Value::Undefined)
            }
        })
    };
    let channel = Channel::new("room")
        .handler("join", handler("join"))
        .handler("say", handler("say"))
        .handler("leave", handler("leave"));
    let app = App::builder().channel(channel).build().unwrap();
    let all = ["join: ada ada", "say: ada ada", "leave: ada ada"];

    // A WebSocket: the host's own task feeds it frames, while other requests come and go.
    let upgrade = [("upgrade", "websocket"), ("connection", "upgrade")];
    let opened = block_on(app.fetch(request("GET", "/_fyrqo/ch/room", &upgrade, ""), host("ada")));
    assert_eq!(opened.status(), 101);
    let socket = opened.extensions().get::<WsUpgrade>().unwrap().0.session.clone();
    block_on(get(&app, "/_fyrqo/ch/none", &host("grace")));
    block_on(async {
        socket.receive(r#"{"t":"emit","e":"say"}"#, 1024).await;
        socket.close().await;
    });
    assert_eq!(seen(&list), all);

    // Server-sent events: each frame comes with a request of its own, which may have another address.
    let ada = host("ada");
    let opened = block_on(app.fetch(request("GET", "/_fyrqo/ch/room", &[], ""), ada.clone()));
    assert_eq!(opened.status(), 200);
    let Body::Stream(mut events) = opened.into_body() else { panic!("no event stream") };
    let hello = block_on(futures_util::StreamExt::next(&mut events)).unwrap().unwrap();
    let hello: serde_json::Value = serde_json::from_slice(hello.strip_prefix(b"data: ").unwrap()).unwrap();
    let (id, token) = (hello["id"].as_str().unwrap(), hello["token"].as_str().unwrap());
    let post = request(
        "POST",
        &format!("/_fyrqo/ch/room?sid={id}"),
        &[
            (fyrqo::defaults::CHANNEL_TOKEN_HEADER, token),
            ("content-type", "text/plain"),
            ("origin", "http://site.test"),
        ],
        r#"{"t":"emit","e":"say"}"#,
    );
    assert_eq!(block_on(app.fetch(post, host("grace"))).status(), 204);
    drop(events);
    block_on(ada.settle());
    assert_eq!(seen(&list), all);
}

/// A broker that answers later, and notes for whom it sends.
struct Broker(Seen);

impl PubSub for Broker {
    fn publish<'a>(&'a self, _topic: &'a str, _message: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            let said = ask_twice().await;
            self.0.lock().unwrap().push(said);
            Ok(())
        })
    }
    fn subscribe(&self, _topic: &str, _handler: pubsub::Handler) -> pubsub::Unsubscribe {
        Box::new(|| {})
    }
}

#[test]
fn a_broker_sends_for_nobody_in_particular() {
    let list = Seen::default();
    let channel = Channel::new("room").handler(
        "join",
        fyrqo::realtime::handler_fn(|conn: fyrqo::realtime::Conn, _data| async move {
            conn.broadcast(&Value::str("hi"), &Value::Undefined);
            Ok(Value::Undefined)
        }),
    );
    let app = App::builder().channel(channel).pubsub(Arc::new(Broker(list.clone()))).build().unwrap();
    let (ada, grace) = (host("ada"), host("grace"));
    let open = |host| app.fetch(request("GET", "/_fyrqo/ch/room", &[], ""), host);
    // The request that comes first starts the sending, and what the other one says goes out with it.
    block_on(async {
        join(open(ada.clone()), open(grace.clone())).await;
        join(ada.settle(), grace.settle()).await;
    });
    assert_eq!(seen(&list), ["nobody nobody", "nobody nobody"]);
}

/// The build's one job, `mail`, which runs once.
fn mail_job() -> fyrqo::spec::JobsManifest {
    serde_json::from_value(serde_json::json!({ "jobs": { "mail": {
        "attempts": 1, "backoff": "fixed", "minDelay": 0, "maxDelay": 0, "timeout": 60000, "concurrency": 1
    } }, "zones": {} }))
    .unwrap()
}

#[test]
fn a_job_runs_for_no_visitor_whoever_sent_it() {
    let list = Seen::default();
    let told = list.clone();
    let app = App::builder()
        .api(Method::GET, "/send", |ctx| async move {
            ctx.jobs_send(&Value::str("mail"), &Value::Undefined, &Value::Undefined).await?;
            Ok(fyrqo::text("ok", 200))
        })
        .job(
            "mail",
            fyrqo::jobs::job_fn(move |ctx, _payload| {
                let told = told.clone();
                async move {
                    let given = visitor_of(&ctx);
                    let said = ask_twice().await;
                    // The id of the request that sent it stays: it is the job's, not the platform's.
                    told.lock().unwrap().push(format!("{given} {said} {}", ctx.request_id()));
                    Ok(Value::Undefined)
                }
            }),
        )
        .jobs_manifest(mail_job())
        .build()
        .unwrap();
    let ada = host("ada");
    block_on(async {
        get(&app, "/send", &ada).await;
        ada.settle().await;
    });
    assert_eq!(seen(&list), ["nobody nobody nobody ada"]);
}

#[test]
fn a_job_and_its_failure_report_run_on_the_host_that_hands_the_job_over() {
    /// The visitor and the host: its environment stays when its visitor is left out.
    async fn note(list: Seen, name: &str) {
        let said = ask_twice().await;
        let host = fyrqo::platform::current().and_then(|p| p.env("HOST")).unwrap_or_default();
        list.lock().unwrap().push(format!("{name}: {said} on {host}"));
    }
    let list = Seen::default();
    let (ran, told) = (list.clone(), list.clone());
    let job = fyrqo::jobs::job_fn(move |_ctx, _payload| {
        let list = ran.clone();
        async move {
            note(list, "the job").await;
            Err(fyrqo::other("down"))
        }
    });
    let report = fyrqo::app::error_fn(move |_input| {
        let list = told.clone();
        async move {
            note(list, "its report").await;
            Ok(Value::Undefined)
        }
    });
    let app = App::builder().job("mail", job).on_error(report).jobs_manifest(mail_job()).build().unwrap();
    let job = serde_json::json!({ "id": "1", "name": "mail", "attempts": 1, "runAt": 0, "createdAt": 0 });
    // A name no other test has: one of theirs may be the process's host.
    let edsger = host("edsger");
    let platform: Arc<dyn Platform> = edsger.clone();
    block_on(async {
        app.jobs().unwrap().run(serde_json::from_value(job).unwrap(), &platform).await;
        edsger.settle().await;
    });
    assert_eq!(seen(&list), ["the job: nobody nobody on edsger", "its report: nobody nobody on edsger"]);
}

#[test]
fn what_handle_error_defers_itself_is_only_logged() {
    fn away() -> fyrqo::Result<Value> {
        Err(fyrqo::other("the reporter is away"))
    }
    let list = Seen::default();
    let told = list.clone();
    let report = fyrqo::jobs::job_fn(move |ctx: Arc<Ctx>, failure: Value| {
        let mut told = told.lock().unwrap();
        told.push(failure.get("where").to_js_string());
        // Told of its own work too, it would try again, and so on: here for twenty times at most.
        let again = told.len() < 20;
        async move {
            if again {
                let own = ctx.clone();
                ctx.defer(Box::pin(async move {
                    own.defer(Box::pin(async { away() })).await;
                    away()
                }))
                .await;
            }
            Ok(Value::Undefined)
        }
    });
    let app = App::builder()
        .api(Method::GET, "/down", |_ctx| async { Err(fyrqo::other("down")) })
        .api(Method::GET, "/later", |ctx| async move {
            ctx.defer(Box::pin(async { away() })).await;
            Ok(fyrqo::text("ok", 200))
        })
        .job("mail", fyrqo::jobs::job_fn(|_ctx, _payload| async { Err(fyrqo::other("down")) }))
        .on_error_ctx(report)
        .jobs_manifest(mail_job())
        .build()
        .unwrap();
    let job = serde_json::json!({ "id": "1", "name": "mail", "attempts": 1, "runAt": 0, "createdAt": 0 });
    let ada = host("ada");
    let platform: Arc<dyn Platform> = ada.clone();
    block_on(async {
        get(&app, "/down", &ada).await;
        ada.settle().await;
        assert_eq!(seen(&list), ["request"]);
        app.jobs().unwrap().run(serde_json::from_value(job).unwrap(), &platform).await;
        ada.settle().await;
        assert_eq!(seen(&list), ["job"]);
        // What the app defers is told, also after that.
        get(&app, "/later", &ada).await;
        ada.settle().await;
        assert_eq!(seen(&list), ["background"]);
    });
}

#[test]
fn init_and_on_start_belong_to_no_request() {
    let list = Seen::default();
    let app = App::builder()
        .on_start(noting(&list, "onStart"))
        .init(noting(&list, "init"))
        .api(Method::GET, "/who", |_ctx| async move { Ok(fyrqo::text(ask().await, 200)) })
        .build()
        .unwrap();
    // The first requests run both on a host that never did, and wait for them together.
    let answers = block_on(join(get(&app, "/who", &host("ada")), get(&app, "/who", &host("grace"))));
    assert_eq!(answers, ("ada".to_string(), "grace".to_string()));
    assert_eq!(seen(&list), ["onStart: nobody nobody", "init: nobody nobody"]);
}

#[test]
fn outside_every_request_the_process_has_a_platform_without_a_visitor() {
    let place = |name: &str| TestPlatform { env: HashMap::from([("PLACE".to_string(), name.to_string())]) };
    let app = App::builder()
        .api(Method::GET, "/place", |_ctx| async move {
            let here = fyrqo::platform::current().and_then(|p| p.env("PLACE")).unwrap_or_default();
            // A thread of the app's own is outside the request.
            let there = std::thread::spawn(|| fyrqo::platform::current().and_then(|p| p.env("PLACE")));
            Ok(fyrqo::text(format!("{here}, {}", there.join().unwrap().unwrap_or_default()), 200))
        })
        .build()
        .unwrap();
    fyrqo::platform::set_current(host("ada"));
    assert_eq!(block_on(ask()), "nobody", "whatever platform is handed in");
    assert!(fyrqo::platform::current().unwrap().now_ms() > 0.0, "its clock keeps working");

    fyrqo::platform::set_current(Arc::new(place("process")));
    let answer = block_on(app.fetch(request("GET", "/place", &[], ""), Arc::new(place("request"))));
    assert_eq!(block_on(read(answer)), "request, process");
    let after = fyrqo::platform::current().and_then(|p| p.env("PLACE"));
    assert_eq!(after.as_deref(), Some("process"), "a request never replaces it");
}
