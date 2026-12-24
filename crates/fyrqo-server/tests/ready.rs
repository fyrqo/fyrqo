//! `ready` in `src/hooks.ts` (RFC 0045): what the readiness check answers, and how often it is asked. The same cases as
//! `packages/fyrqo/test/serve/ready.test.ts`.

use fyrqo::jobs::job_fn;
use fyrqo::{App, Body, Request, Response, Value};
use fyrqo_server::{ServeOptions, Server};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

const READY: (u16, &str) = (200, r#"{"status":"ready"}"#);
const FAILED: (u16, &str) = (503, r#"{"status":"check failed"}"#);
const DRAINING: (u16, &str) = (503, r#"{"status":"draining"}"#);

fn server_with<F, Fut>(options: &serde_json::Value, ready: F) -> Arc<Server>
where
    F: Fn(Arc<fyrqo::Ctx>, Value) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = fyrqo::Result<Value>> + Send + 'static,
{
    let app = App::builder().ready_ctx(job_fn(ready)).build().unwrap();
    Arc::new(Server::new(Arc::new(app), ServeOptions::from_json(&options.to_string()).unwrap()))
}

async fn text(r: Response) -> String {
    String::from_utf8_lossy(&r.into_body().bytes(None).await.unwrap()).into_owned()
}

async fn ask(s: &Server) -> (u16, String) {
    let request: Request = http::Request::get("/_fyrqo/ready").header("host", "x").body(Body::Empty).unwrap();
    let r = s.fetch(request, None).await;
    assert_eq!(r.headers()["cache-control"], "no-store");
    (r.status().as_u16(), text(r).await)
}

fn is(answer: (u16, String), expected: (u16, &str)) {
    assert_eq!((answer.0, answer.1.as_str()), expected);
}

fn short() -> serde_json::Value {
    serde_json::json!({ "health": { "timeout": 40 } })
}

#[tokio::test]
async fn it_gets_the_env_and_the_stores_and_what_it_returns_counts_for_nothing() {
    let options = serde_json::json!({ "health": true, "env": { "REGION": "eu" } });
    let s = server_with(&options, |ctx, app| async move {
        assert_eq!(app.get("env").get("REGION").to_js_string(), "eu");
        assert!(ctx.kv.is_some());
        Ok(Value::Bool(false))
    });
    is(ask(&s).await, READY);
}

#[tokio::test]
async fn it_answers_503_while_it_fails_or_panics() {
    let down = Arc::new(AtomicUsize::new(0));
    let now = down.clone();
    let s = server_with(&short(), move |_, _| {
        let how = now.load(Ordering::SeqCst);
        async move {
            match how {
                0 => Ok(Value::Undefined),
                1 => Err(fyrqo::other("db.internal refused")),
                _ => panic!("no index"),
            }
        }
    });
    is(ask(&s).await, READY);
    for how in [1, 1, 2] {
        down.store(how, Ordering::SeqCst);
        is(ask(&s).await, FAILED);
    }
    down.store(0, Ordering::SeqCst);
    is(ask(&s).await, READY);
}

#[tokio::test(flavor = "multi_thread")]
async fn one_runs_at_a_time_for_all_who_ask_and_a_probe_that_leaves_ends_it_for_nobody() {
    let (runs, end, begun) = (Arc::new(AtomicUsize::new(0)), Arc::new(Notify::new()), Arc::new(Notify::new()));
    let (n, e, b) = (runs.clone(), end.clone(), begun.clone());
    let s = server_with(&serde_json::json!({ "health": true }), move |_, _| {
        n.fetch_add(1, Ordering::SeqCst);
        let (e, b) = (e.clone(), b.clone());
        async move {
            b.notify_one();
            e.notified().await;
            Ok(Value::Undefined)
        }
    });
    let first = tokio::spawn({
        let s = s.clone();
        async move { ask(&s).await }
    });
    begun.notified().await;
    let all: Vec<_> = (0..50)
        .map(|_| {
            let s = s.clone();
            tokio::spawn(async move { ask(&s).await })
        })
        .collect();
    tokio::time::sleep(Duration::from_millis(50)).await;
    first.abort();
    end.notify_one();
    for answer in all {
        is(answer.await.unwrap(), READY);
    }
    assert_eq!(runs.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn one_that_never_ends_is_a_503_after_the_timeout_and_is_given_up() {
    let (stuck, held) = (Arc::new(AtomicBool::new(true)), Arc::new(()));
    let (now, holds) = (stuck.clone(), held.clone());
    let s = server_with(&short(), move |_, _| {
        let (stuck, holds) = (now.load(Ordering::SeqCst), holds.clone());
        async move {
            if stuck {
                std::future::pending::<()>().await;
            }
            drop(holds);
            Ok(Value::Undefined)
        }
    });
    let started = Instant::now();
    let answers = futures_util::future::join_all((0..50).map(|_| ask(&s))).await;
    assert!(started.elapsed() >= Duration::from_millis(40) && started.elapsed() < Duration::from_secs(2));
    for answer in answers {
        is(answer, FAILED);
    }
    // Nothing of it is left: the hook's own handle and this one.
    assert_eq!(Arc::strong_count(&held), 2);
    stuck.store(false, Ordering::SeqCst);
    is(ask(&s).await, READY);
}

#[tokio::test]
async fn a_stop_waits_for_none() {
    let runs = Arc::new(AtomicUsize::new(0));
    let n = runs.clone();
    let s = server_with(&serde_json::json!({ "health": { "timeout": 60_000 } }), move |_, _| {
        n.fetch_add(1, Ordering::SeqCst);
        async {
            std::future::pending::<()>().await;
            Ok(Value::Undefined)
        }
    });
    let waiting = tokio::spawn({
        let s = s.clone();
        async move { ask(&s).await }
    });
    while runs.load(Ordering::SeqCst) == 0 {
        tokio::task::yield_now().await;
    }
    s.drain();
    let answer = tokio::time::timeout(Duration::from_secs(2), waiting).await.expect("the stop holds it up");
    is(answer.unwrap(), DRAINING);
    is(ask(&s).await, DRAINING);
    assert_eq!(runs.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn it_is_not_asked_before_init_has_run() {
    let runs = Arc::new(AtomicUsize::new(0));
    let n = runs.clone();
    let app = App::builder()
        .init(Arc::new(|_| Box::pin(async { Ok(Value::Undefined) })))
        .ready_ctx(job_fn(move |_, _| {
            n.fetch_add(1, Ordering::SeqCst);
            async { Ok(Value::Undefined) }
        }))
        .build()
        .unwrap();
    let s = Server::new(Arc::new(app), ServeOptions::from_json(&short().to_string()).unwrap());
    is(ask(&s).await, (503, r#"{"status":"starting"}"#));
    assert_eq!(runs.load(Ordering::SeqCst), 0);
    assert!(s.start().await);
    is(ask(&s).await, READY);
    assert_eq!(runs.load(Ordering::SeqCst), 1);
}
