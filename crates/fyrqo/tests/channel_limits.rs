//! `export const rateLimit` and `connections` of a channel (RFC 0045). `limits.test.ts` asks the TypeScript runtime the
//! same.

use futures_executor::block_on;
use futures_util::FutureExt;
use fyrqo::realtime::{Channel, Conn, Hub, Session, Visitor, WsUpgrade, handler_fn};
use fyrqo::spec::RateLimitKey::{Global, Ip};
use fyrqo::{App, Body, BoxFuture, Platform, Response, Url, Value, error};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex};

static NOW: AtomicU64 = AtomicU64::new(1_700_000_003_500);

struct Host(Option<&'static str>);

impl Platform for Host {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        _ = task.now_or_never();
    }
    #[allow(clippy::cast_precision_loss)]
    fn now_ms(&self) -> f64 {
        NOW.load(SeqCst) as f64
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
    fn client_address(&self) -> Option<String> {
        self.0.map(str::to_string)
    }
    fn can_upgrade(&self) -> bool {
        true
    }
}

type Log = Arc<Mutex<Vec<String>>>;

fn channel(log: &Log) -> Channel {
    let log = log.clone();
    let say = handler_fn(move |_, text: Value| {
        log.lock().unwrap().push(text.to_js_string());
        async { Ok(Value::Undefined) }
    });
    Channel::new("chat").handler("say", say).handler("echo", handler_fn(|_, text| async move { Ok(text) }))
}

fn app(channel: Channel) -> App {
    App::builder().channel(channel).build().unwrap()
}

fn ask(app: &App, address: Option<&'static str>) -> Response {
    let request = fyrqo::http::Request::builder()
        .uri("http://localhost/_fyrqo/ch/chat")
        .header("upgrade", "websocket")
        .body(Body::Empty)
        .unwrap();
    block_on(app.fetch(request, Arc::new(Host(address))))
}

/// A connection that is let in. It ends when this is dropped.
struct Visit(Response);

impl Visit {
    fn new(app: &App, address: &'static str) -> Visit {
        let answer = ask(app, Some(address));
        assert_eq!(answer.status(), 101);
        let visit = Visit(answer);
        assert!(visit.heard()[0].contains("hello"));
        visit
    }
    fn ws(&self) -> &WsUpgrade {
        self.0.extensions().get().unwrap()
    }
    fn heard(&self) -> Vec<String> {
        let mut outgoing = self.ws().0.outgoing.lock().unwrap();
        std::iter::from_fn(|| outgoing.as_mut()?.try_recv().ok()).collect()
    }
    fn send(&self, texts: &[&str]) -> Vec<String> {
        for text in texts {
            block_on(self.ws().0.session.receive(text, 65_536));
        }
        self.heard()
    }
}

fn refused(retry_after: u64, id: &str) -> String {
    format!(
        r#"{{"t":"error",{id}"problem":{{"type":"about:blank","title":"Too Many Requests","status":429,"detail":"Too many messages","retryAfter":{retry_after}}}}}"#
    )
}

fn status(app: &App, address: Option<&'static str>) -> (u16, Response) {
    let answer = ask(app, address);
    (answer.status().as_u16(), answer)
}

#[test]
fn a_message_past_the_limit_does_not_reach_its_handler_and_the_window_ends() {
    let log = Log::default();
    let app = app(channel(&log).rate_limit(3, 10, Ip));
    let a = Visit::new(&app, "203.0.113.1");
    let echo = r#"{"t":"rpc","id":1,"m":"echo","d":"x"}"#;
    let echoed = r#"{"t":"rpc","id":1,"d":"x"}"#;
    // The client's own pings don't count.
    let ping = r#"{"t":"ping"}"#;
    assert_eq!(a.send(&[r#"{"t":"emit","e":"say","d":"1"}"#, echo, ping, ping]).len(), 3);
    let b = Visit::new(&app, "203.0.113.1");
    let long = format!(r#"{{"t":"rpc","id":4,"m":"echo","d":"{}"}}"#, "é".repeat(40_000));
    let (two, three) = (r#"{"t":"emit","e":"say","d":"2"}"#, r#"{"t":"emit","e":"say","d":"3"}"#);
    // One visitor, whatever connection it comes from. The unreadable and the unknown count too.
    assert_eq!(
        b.send(&[two, three, echo, "no JSON", &long]),
        [refused(7, ""), refused(7, r#""id":1,"#), refused(7, ""), refused(7, "")]
    );
    assert_eq!(*log.lock().unwrap(), ["1", "2"]);
    // Another one has a count of their own.
    assert_eq!(Visit::new(&app, "203.0.113.2").send(&[echo]), [echoed]);
    // A new connection is no new window.
    drop(b);
    let d = Visit::new(&app, "203.0.113.1");
    assert_eq!(d.send(&[echo]), [refused(7, r#""id":1,"#)]);
    NOW.store(1_700_000_010_000, SeqCst);
    assert_eq!(d.send(&[echo]), [echoed]);
}

#[test]
fn a_connection_past_the_limit_is_refused_and_one_that_ends_makes_room() {
    let app = app(channel(&Log::default()).connections(2, Ip));
    let one = "2001:db8:1:2::1";
    let a = Visit::new(&app, one);
    let _b = Visit::new(&app, "2001:db8:1:2:ffff::9");
    let (code, answer) = status(&app, Some(one));
    assert_eq!((code, &answer.headers()["retry-after"]), (429, &fyrqo::http::HeaderValue::from_static("5")));
    assert_eq!(answer.headers()["content-type"], "application/problem+json");
    assert_eq!(
        block_on(answer.into_body().bytes(None)).unwrap(),
        r#"{"type":"about:blank","title":"Too Many Requests","status":429,"detail":"Too many open connections","retryAfter":5}"#
    );
    let _other = Visit::new(&app, "2001:db8:1:3::1");
    drop(a);
    let _again = Visit::new(&app, one);
    assert_eq!(status(&app, Some(one)).0, 429);
}

#[test]
fn everybody_and_those_without_an_address_share_a_count() {
    let all = app(channel(&Log::default()).connections(1, Global));
    let _a = Visit::new(&all, "203.0.113.1");
    assert_eq!(status(&all, Some("203.0.113.2")).0, 429);
    let ip = app(channel(&Log::default()).connections(1, Ip));
    let (first, second) = (status(&ip, None), status(&ip, None));
    assert_eq!((first.0, second.0), (101, 429));
}

#[test]
fn one_that_join_refuses_or_that_leaves_meanwhile_is_counted_off() {
    let refuse = Arc::new(AtomicBool::new(true));
    let refuses = refuse.clone();
    let join = handler_fn(move |_: Conn, _| {
        let refused = refuses.load(SeqCst);
        async move {
            if refused {
                return Err(error(403, "No"));
            }
            std::future::pending().await
        }
    });
    let app = app(channel(&Log::default()).connections(1, Ip).handler("join", join));
    assert_eq!(status(&app, Some("203.0.113.1")).0, 403);
    assert_eq!(status(&app, Some("203.0.113.1")).0, 403);
    refuse.store(false, SeqCst);
    let request = || {
        let request =
            fyrqo::http::Request::builder().uri("http://localhost/_fyrqo/ch/chat").header("upgrade", "websocket");
        app.fetch(request.body(Body::Empty).unwrap(), Arc::new(Host(Some("203.0.113.1"))))
    };
    let mut waits = Box::pin(request());
    assert!((&mut waits).now_or_never().is_none());
    // Counted from the start: two at once are not both let in.
    assert_eq!(status(&app, Some("203.0.113.1")).0, 429);
    drop(waits);
    assert!(request().now_or_never().is_none());
}

#[test]
fn a_connection_that_comes_back_counts_for_the_visitor_it_had() {
    let channel = Arc::new(channel(&Log::default()).connections(1, Ip).rate_limit(1, 3600, Ip));
    let hub = Hub::new(None);
    let visitor = Visitor { messages: Some("a".into()), connections: Some("a".into()) };
    let url = Url::parse("http://localhost/_fyrqo/ch/chat").unwrap();
    let back = |id: &str| {
        let who = Some(visitor.clone());
        Session::restore_for(&channel, &hub, id, Value::Null, url.clone(), Value::Null, &[], who)
    };
    let open = |who: &Visitor| {
        let opening =
            fyrqo::realtime::open_for(&channel, &hub, Value::Null, url.clone(), None, false, Some(who.clone()));
        block_on(fyrqo::platform::scope(Arc::new(Host(None)), std::pin::pin!(opening))).map_err(|r| r.status().as_u16())
    };
    let session = back("s1");
    assert_eq!(session.visitor(), Some(&visitor));
    assert_eq!(open(&visitor).err(), Some(429));
    // Nobody is named: nothing is counted.
    assert!(open(&Visitor::default()).is_ok() && open(&Visitor::default()).is_ok());
    block_on(fyrqo::platform::scope(Arc::new(Host(None)), std::pin::pin!(session.left())));
    assert!(open(&visitor).is_ok());
}
