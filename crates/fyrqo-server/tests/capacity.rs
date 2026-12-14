//! `server.reserve` and `server.queue` (RFC 0026): at the limit, requests wait in a bounded queue; a full queue answers
//! 503 with `Retry-After`, counted in the metrics; health answers at once. The same case as
//! `packages/fyrqo/test/serve/capacity.test.ts`.

use fyrqo::{Body, Platform, Request, Response};
use fyrqo_server::{FetchFn, ServeOptions, Server};
use std::sync::Arc;

fn get(path: &str) -> Request {
    http::Request::builder().uri(path).header("host", "x").body(Body::Empty).unwrap()
}

async fn text(r: Response) -> String {
    String::from_utf8(r.into_body().bytes(None).await.unwrap().to_vec()).unwrap()
}

#[tokio::test]
async fn a_full_queue_answers_503_with_retry_after_and_health_answers_at_once() {
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    let open = gate.clone();
    let app = FetchFn(move |_req: Request, _p: Arc<dyn Platform>| {
        let gate = gate.clone();
        async move {
            let _ = gate.acquire().await;
            fyrqo::text("done", 200)
        }
    });
    let options = ServeOptions::from_json(r#"{ "health": true, "metrics": true, "queue": 1 }"#).unwrap();
    let s = Arc::new(Server::new(Arc::new(app), options));
    s.capacity().expect("on by default").set_limit(1);
    let first = tokio::spawn({
        let s = s.clone();
        async move { s.fetch(get("/a"), None).await }
    });
    // The first runs before the second queues behind it.
    while s.capacity().unwrap().running() == 0 {
        tokio::task::yield_now().await;
    }
    let second = tokio::spawn({
        let s = s.clone();
        async move { s.fetch(get("/b"), None).await }
    });
    while s.capacity().unwrap().waiting() == 0 {
        tokio::task::yield_now().await;
    }
    let third = s.fetch(get("/c"), None).await;
    assert_eq!(third.status(), 503);
    assert_eq!(third.headers().get("retry-after").unwrap(), "1");
    assert_eq!(s.fetch(get("/_fyrqo/health"), None).await.status(), 200);
    open.add_permits(2);
    assert_eq!(text(first.await.unwrap()).await, "done");
    assert_eq!(text(second.await.unwrap()).await, "done");
    let metrics = text(s.fetch(get("/_fyrqo/metrics"), None).await).await;
    assert!(metrics.contains(r#"fyrqo_requests_total{method="GET",route="",status="503"} 1"#), "{metrics}");
    assert!(metrics.contains(r#"fyrqo_requests_total{method="GET",route="",status="200"} 2"#), "{metrics}");
}

#[test]
fn reserve_0_turns_admission_off() {
    let app = FetchFn(|_req: Request, _p: Arc<dyn Platform>| async { fyrqo::text("ok", 200) });
    let s = Server::new(Arc::new(app), ServeOptions::from_json(r#"{ "reserve": 0 }"#).unwrap());
    assert!(s.capacity().is_none());
}
