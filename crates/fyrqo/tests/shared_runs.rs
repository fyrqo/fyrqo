//! Requests that wait for the same work on a host where each has its I/O for itself, as on Cloudflare Workers. What
//! holds for every host is also tested on one whose requests share their I/O.

mod isolate;

use futures_util::future::BoxFuture;
use fyrqo::app::{EndpointModule, handler_fn};
use fyrqo::data::KvStore;
use fyrqo::pubsub::{Handler, PubSub, Unsubscribe};
use fyrqo::realtime::{self, Channel, Conn, Session};
use fyrqo::{App, AppBuilder, Body, Response, Result, Revalidate, Route, Value};
use isolate::{Isolate, Namespace, Site, Worker};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex};

/// A GET endpoint at `/count` that answers how often it ran, `takes` ms after it was asked.
fn counted(isolate: &Arc<Isolate>, takes: u64, revalidate: Option<Revalidate>) -> Route {
    counting(isolate, move |_run| takes, revalidate)
}

/// The same, where each run takes a time of its own.
fn counting(
    isolate: &Arc<Isolate>,
    takes: impl Fn(usize) -> u64 + Send + Sync + 'static,
    revalidate: Option<Revalidate>,
) -> Route {
    let (runs, isolate) = (Arc::new(AtomicUsize::new(0)), isolate.clone());
    let answer = handler_fn(move |_ctx| {
        let run = runs.fetch_add(1, SeqCst) + 1;
        let pause = isolate.sleep(takes(run));
        async move {
            pause.await;
            Ok::<Response, fyrqo::Error>(fyrqo::text(format!("run {run}"), 200))
        }
    });
    let mut endpoint = EndpointModule { revalidate, ..Default::default() };
    // `POST` with a key runs once.
    endpoint.idempotent = Some(3600);
    endpoint.handlers.insert("GET".to_string(), answer.clone());
    endpoint.handlers.insert("POST".to_string(), answer);
    let mut route = Route::new("/count");
    route.endpoint = Some(endpoint);
    route
}

/// An app whose `init` takes `takes` ms, and works `works` times.
fn starting(isolate: &Arc<Isolate>, runs: &Arc<AtomicUsize>, takes: u64, works: usize) -> App {
    begun(App::builder(), isolate, runs, takes, works).route(counted(isolate, 100, None)).build().unwrap()
}

fn begun(app: AppBuilder, isolate: &Arc<Isolate>, runs: &Arc<AtomicUsize>, takes: u64, works: usize) -> AppBuilder {
    let (inside, runs) = (isolate.clone(), runs.clone());
    let init = Arc::new(move |_input: Value| -> BoxFuture<'static, Result<Value>> {
        let run = runs.fetch_add(1, SeqCst) + 1;
        let pause = inside.sleep(takes);
        Box::pin(async move {
            pause.await;
            if run > works { Err(fyrqo::other("it has started already")) } else { Ok(Value::Undefined) }
        })
    });
    app.init(init)
}

#[test]
fn requests_that_arrive_while_the_app_starts_are_answered() {
    let runs = Arc::new(AtomicUsize::new(0));
    let site = Site::new(|isolate| starting(isolate, &runs, 100, 1));
    for _ in 0..5 {
        site.ask("/count");
        site.wait(10.0);
    }
    site.wait(500.0);
    let mut answers = site.answers();
    answers.sort();
    assert_eq!(answers, ["200 run 1", "200 run 2", "200 run 3", "200 run 4", "200 run 5"]);
    assert_eq!(runs.load(SeqCst), 1);
}

#[test]
fn a_start_runs_once_however_long_it_takes() {
    let runs = Arc::new(AtomicUsize::new(0));
    let site = Site::new(|isolate| starting(isolate, &runs, 60_000, 1));
    for _ in 0..3 {
        site.ask("/count");
        site.wait(500.0);
    }
    site.wait(58_000.0);
    assert!(site.answers().is_empty());
    site.wait(1500.0);
    site.ask("/count");
    site.wait(200.0);
    let mut answers = site.answers();
    answers.sort();
    assert_eq!(answers, ["200 run 1", "200 run 2", "200 run 3", "200 run 4"]);
    assert_eq!(runs.load(SeqCst), 1);
}

#[test]
fn a_start_whose_request_ended_begins_anew() {
    let runs = Arc::new(AtomicUsize::new(0));
    let site = Site::new(|isolate| starting(isolate, &runs, 100, 2));
    let first = site.ask("/count");
    site.wait(50.0);
    site.isolate.end(first);
    site.ask("/count");
    site.wait(2900.0);
    assert!(site.answers().is_empty());
    site.wait(1500.0);
    assert_eq!((site.answers(), runs.load(SeqCst)), (vec!["200 run 1".to_string()], 2));
}

#[test]
fn a_start_that_was_given_up_goes_no_further() {
    let (runs, steps) = (Arc::new(AtomicUsize::new(0)), Arc::new(Mutex::new(Vec::new())));
    let site = Site::new(|isolate| {
        let (inside, runs, steps) = (isolate.clone(), runs.clone(), steps.clone());
        let init = Arc::new(move |_input: Value| -> BoxFuture<'static, Result<Value>> {
            let (run, inside, steps) = (runs.fetch_add(1, SeqCst) + 1, inside.clone(), steps.clone());
            Box::pin(async move {
                for step in 1..=2 {
                    inside.sleep(2000).await;
                    steps.lock().unwrap().push((run, step));
                }
                Ok(Value::Undefined)
            })
        });
        App::builder().route(counted(isolate, 100, None)).init(init).build().unwrap()
    });
    let first = site.ask("/count");
    site.wait(2500.0);
    site.isolate.hold(first, 20_000.0);
    site.ask("/count");
    site.wait(40_000.0);
    assert_eq!(*steps.lock().unwrap(), [(1, 1), (2, 1), (2, 2)]);
    assert_eq!(site.answers(), ["200 run 2", "200 run 1"]);
}

#[test]
fn a_host_that_starts_the_app_itself_starts_it_once() {
    let runs = Arc::new(AtomicUsize::new(0));
    let site = Site::new(|isolate| starting(isolate, &runs, 12_000, 1));
    *site.isolate.now.lock().unwrap() = 1_800_000_000_000.0;
    let event = site.arrives();
    fyrqo::platform::set_current(Arc::new(Worker { isolate: site.isolate.clone(), request: event }));
    let start = site.app.init(Value::Undefined);
    site.isolate.spawn(event, false, Box::pin(async move { start.await.unwrap() }));
    site.isolate.turn();
    site.wait(100.0);
    site.ask("/count");
    site.wait(13_000.0);
    assert_eq!((site.answers(), runs.load(SeqCst)), (vec!["200 run 1".to_string()], 1));
}

fn cached(takes: u64, after: f64) -> impl FnOnce(&Arc<Isolate>) -> App {
    let rule = Revalidate { after: Some(after), stale: Some(60.0), ..Revalidate::default() };
    move |isolate| App::builder().route(counted(isolate, takes, Some(rule))).build().unwrap()
}

#[test]
fn one_render_answers_all_who_ask_meanwhile() {
    let site = Site::new(cached(100, 60.0));
    for _ in 0..4 {
        site.ask("/count");
        site.wait(20.0);
    }
    site.wait(500.0);
    assert_eq!(site.answers(), ["200 MISS run 1"; 4]);
    site.ask("/count");
    assert_eq!(site.answers(), ["200 HIT run 1"]);
}

#[test]
fn a_render_that_takes_long_answers_all_too() {
    let site = Site::new(cached(12_000, 60.0));
    for _ in 0..4 {
        site.ask("/count");
        site.wait(500.0);
    }
    // The thread has no time for anyone: who only waits wakes before who works.
    site.isolate.compute(9000.0);
    site.wait(2000.0);
    assert_eq!(site.answers(), ["200 MISS run 1"; 4]);
    site.ask("/count");
    assert_eq!(site.answers(), ["200 HIT run 1"]);
}

#[test]
fn a_long_wait_takes_few_looks() {
    let site = Site::new(cached(9000, 60.0));
    site.ask("/count");
    let waits = site.ask("/count");
    site.wait(10_000.0);
    assert_eq!(site.answers(), ["200 MISS run 1"; 2]);
    let looks = site.isolate.slept.lock().unwrap().iter().filter(|r| **r == waits).count();
    assert!(looks < 70, "{looks} looks in 9 s");
}

#[test]
fn a_render_whose_request_ended_begins_anew() {
    let site = Site::new(cached(100, 60.0));
    let first = site.ask("/count");
    site.wait(50.0);
    site.isolate.end(first);
    site.wait(5000.0);
    site.ask("/count");
    site.wait(150.0);
    site.ask("/count");
    assert_eq!(site.answers(), ["200 MISS run 2", "200 HIT run 2"]);
}

#[test]
fn a_render_past_thirty_seconds_is_waited_for_no_more() {
    for shares in [false, true] {
        let site = Site::new(|isolate| {
            let takes = |run| if run == 1 { 40_000 } else { 100 };
            App::builder().route(counting(isolate, takes, Some(Revalidate::after(60.0)))).build().unwrap()
        });
        site.isolate.shares.store(shares, SeqCst);
        site.ask("/count");
        site.wait(20.0);
        site.ask("/count");
        site.wait(29_000.0);
        assert!(site.answers().is_empty(), "shares: {shares}");
        site.wait(1500.0);
        site.ask("/count");
        assert_eq!(site.answers(), ["200 MISS run 2", "200 HIT run 2"], "shares: {shares}");
        // Who began it waits for it, and it keeps the newer copy.
        site.wait(10_000.0);
        site.ask("/count");
        assert_eq!(site.answers(), ["200 MISS run 1", "200 HIT run 2"], "shares: {shares}");
    }
}

/// `revalidate`, and `timeout: '3s'`.
fn kept_with_a_timeout() -> fyrqo::spec::RouteRuleSet {
    fyrqo::app::rule_set(
        r#"{ "methods": { "GET": { "timeout": 3000, "revalidate": { "after": 60, "stale": 60, "tags": [] },
             "from": { "timeout": "count/+server", "revalidate": "count/+server" } } } }"#,
    )
}

#[test]
fn a_render_goes_on_when_the_timeout_answers_its_request() {
    for shares in [false, true] {
        let site = Site::new(|isolate| {
            let mut route = counted(isolate, 4000, None);
            route.rules = kept_with_a_timeout();
            App::builder().route(route).build().unwrap()
        });
        site.isolate.shares.store(shares, SeqCst);
        site.ask("/count");
        site.wait(3500.0);
        assert!(site.answers()[0].starts_with("504 "));
        site.ask("/count");
        // Nobody asks for it any more when it is done.
        site.wait(5000.0);
        site.ask("/count");
        assert_eq!(site.answers(), ["200 MISS run 1", "200 HIT run 1"], "shares: {shares}");
    }
}

#[test]
fn a_render_that_fails_is_reported_once_also_when_its_request_was_answered_before() {
    for shares in [false, true] {
        let reported = Arc::new(Mutex::new(Vec::new()));
        let site = Site::new(|isolate| {
            let (runs, inside, errors) = (AtomicUsize::new(0), isolate.clone(), reported.clone());
            let mut route = counted(isolate, 0, None);
            // The first run takes longer than the route may, the others do not.
            let answer = handler_fn(move |_ctx| {
                let run = runs.fetch_add(1, SeqCst) + 1;
                let pause = inside.sleep(if run == 1 { 4000 } else { 1000 });
                async move {
                    pause.await;
                    Err::<Response, _>(fyrqo::other(format!("run {run}")))
                }
            });
            route.endpoint.as_mut().unwrap().handlers.insert("GET".to_string(), answer);
            route.rules = kept_with_a_timeout();
            let on_error = fyrqo::app::error_fn(move |input: Value| {
                let said = ["where", "status"].map(|key| input.get(key).to_js_string()).join(" ");
                errors.lock().unwrap().push(format!("{said} {}", input.get("error").get("message").to_js_string()));
                async { Ok(Value::Undefined) }
            });
            App::builder().route(route).on_error(on_error).build().unwrap()
        });
        site.isolate.shares.store(shares, SeqCst);
        for status in ["504 ", "500 "] {
            site.ask("/count");
            site.wait(5000.0);
            assert!(site.answers()[0].starts_with(status), "shares: {shares}");
        }
        assert_eq!(*reported.lock().unwrap(), ["request 500 run 1", "request 500 run 2"], "shares: {shares}");
    }
}

#[test]
fn a_render_that_panics_fails_for_those_who_wait_and_the_next_request_renders_anew() {
    for shares in [false, true] {
        let site = Site::new(|isolate| {
            let (runs, inside) = (AtomicUsize::new(0), isolate.clone());
            let mut route = counted(isolate, 100, Some(Revalidate::after(60.0)));
            let answer = handler_fn(move |_ctx| {
                let (run, pause) = (runs.fetch_add(1, SeqCst) + 1, inside.sleep(100));
                async move {
                    pause.await;
                    assert!(run > 1, "a bug in the handler");
                    Ok::<Response, fyrqo::Error>(fyrqo::text(format!("run {run}"), 200))
                }
            });
            route.endpoint.as_mut().unwrap().handlers.insert("GET".to_string(), answer);
            App::builder().route(route).build().unwrap()
        });
        site.isolate.shares.store(shares, SeqCst);
        for _ in 0..3 {
            site.ask("/count");
            site.wait(20.0);
        }
        site.wait(500.0);
        let answers = site.answers();
        assert!(answers.len() == 3 && answers.iter().all(|a| a.starts_with("500 ")), "shares: {shares}: {answers:?}");
        site.ask("/count");
        site.wait(200.0);
        assert_eq!(site.answers(), ["200 MISS run 2"], "shares: {shares}");
    }
}

#[test]
fn old_copies_are_served_while_one_request_renders_a_new_one() {
    let site = Site::new(cached(100, 0.0));
    site.ask("/count");
    site.wait(200.0);
    for _ in 0..3 {
        site.ask("/count");
        site.wait(20.0);
    }
    site.wait(500.0);
    site.ask("/count");
    let old = "200 STALE run 1";
    assert_eq!(site.answers(), ["200 MISS run 1", old, old, old, "200 STALE run 2"]);
}

#[test]
fn a_refresh_whose_request_ended_begins_anew() {
    let site = Site::new(cached(100, 0.0));
    site.ask("/count");
    site.wait(200.0);
    let refreshes = site.ask("/count");
    site.wait(50.0);
    site.isolate.end(refreshes);
    site.wait(5000.0);
    site.ask("/count");
    site.wait(200.0);
    site.ask("/count");
    let old = "200 STALE run 1";
    assert_eq!(site.answers(), ["200 MISS run 1", old, old, "200 STALE run 3"]);
}

/// A store that takes 20 ms, without a counter of its own.
struct Remote {
    isolate: Arc<Isolate>,
    kept: Mutex<Value>,
    /// How long its first write takes (ms).
    first: AtomicU64,
}

impl KvStore for Remote {
    fn get<'a>(&'a self, _key: &'a str) -> BoxFuture<'a, Result<Value>> {
        let pause = self.isolate.sleep(20);
        Box::pin(async move {
            pause.await;
            Ok(self.kept.lock().unwrap().clone())
        })
    }
    fn set<'a>(&'a self, _key: &'a str, value: &'a Value, _ttl: Option<f64>) -> BoxFuture<'a, Result<()>> {
        let pause = self.isolate.sleep(self.first.swap(20, SeqCst));
        Box::pin(async move {
            pause.await;
            *self.kept.lock().unwrap() = value.clone();
            Ok(())
        })
    }
    fn delete<'a>(&'a self, _key: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(async { Ok(()) })
    }
}

/// Counts each visit in the store.
fn visits(isolate: &Arc<Isolate>) -> App {
    visits_after(isolate, 20)
}

/// The same, where the store's first write takes `first` ms.
fn visits_after(isolate: &Arc<Isolate>, first: u64) -> App {
    App::builder().route(visited(isolate, first)).build().unwrap()
}

fn visited(isolate: &Arc<Isolate>, first: u64) -> Route {
    let kv = Arc::new(Remote { isolate: isolate.clone(), kept: Mutex::new(Value::Null), first: first.into() });
    let visit = handler_fn(move |_ctx| {
        let kv = kv.clone();
        async move { Ok(fyrqo::text(format!("visit {}", kv.increment("visits", 60).await?), 200)) }
    });
    let mut endpoint = EndpointModule::default();
    endpoint.handlers.insert("GET".to_string(), visit);
    let mut route = Route::new("/visit");
    route.endpoint = Some(endpoint);
    route
}

#[test]
fn requests_write_one_key_in_turn() {
    let site = Site::new(visits);
    for _ in 0..4 {
        site.ask("/visit");
        site.wait(5.0);
    }
    site.wait(1000.0);
    let mut answers = site.answers();
    answers.sort();
    assert_eq!(answers, ["200 visit 1", "200 visit 2", "200 visit 3", "200 visit 4"]);
}

#[test]
fn a_request_that_ended_keeps_its_turn_for_five_seconds_at_most() {
    let site = Site::new(visits);
    let first = site.ask("/visit");
    site.wait(10.0);
    site.isolate.end(first);
    site.ask("/visit");
    site.wait(4900.0);
    assert!(site.answers().is_empty());
    site.wait(200.0);
    assert_eq!(site.answers(), ["200 visit 1"]);
}

#[test]
fn a_write_that_never_ends_holds_up_the_others_for_five_seconds_at_most() {
    for shares in [false, true] {
        let site = Site::new(|isolate| visits_after(isolate, 600_000));
        site.isolate.shares.store(shares, SeqCst);
        for _ in 0..3 {
            site.ask("/visit");
            site.wait(10.0);
        }
        site.wait(4900.0);
        assert!(site.answers().is_empty(), "shares: {shares}");
        site.wait(500.0);
        let mut answers = site.answers();
        answers.sort();
        assert_eq!(answers, ["200 visit 1", "200 visit 2"], "shares: {shares}");
    }
}

/// `POST /count` with an `Idempotency-Key`: each run takes 100 ms.
fn keyed(isolate: &Arc<Isolate>) -> App {
    App::builder().kv(Namespace::new(isolate)).route(counted(isolate, 100, None)).build().unwrap()
}

fn send_key(site: &Site) -> usize {
    let request = fyrqo::http::Request::builder().method("POST").uri("/count").header("idempotency-key", "order-7");
    site.send(request.body(Body::Empty).unwrap())
}

#[test]
fn a_key_whose_request_ended_before_the_handler_ran_is_free() {
    let site = Site::new(keyed);
    let first = send_key(&site);
    site.wait(10.0);
    site.isolate.end(first);
    // Nothing tells that it ended, until it has been silent for a while.
    site.wait(3000.0);
    send_key(&site);
    site.wait(5000.0);
    assert_eq!(site.answers(), ["200 run 1"]);
}

#[test]
fn a_key_whose_request_ended_while_the_handler_ran_is_in_use_for_five_minutes_at_most() {
    let site = Site::new(keyed);
    let first = send_key(&site);
    site.wait(60.0);
    site.isolate.end(first);
    let in_use = "409 A request with this Idempotency-Key is in progress";
    for _ in 0..2 {
        send_key(&site);
        site.wait(5000.0);
        assert_eq!(site.answers(), [in_use]);
    }
    site.wait(300_000.0);
    send_key(&site);
    site.wait(5000.0);
    assert_eq!(site.answers(), ["200 run 2"]);
}

#[test]
fn whenever_the_host_ends_a_request_those_who_come_after_it_are_answered() {
    type Ask = fn(&Site) -> usize;
    let (copy, turn): (Ask, Ask) = (|site| site.ask("/count"), |site| site.ask("/visit"));
    for (what, ask) in [("a copy", copy), ("a turn", turn), ("a key", send_key)] {
        for at in (0..250).step_by(5) {
            let site = Site::new(|isolate| {
                let app = begun(App::builder().kv(Namespace::new(isolate)), isolate, &Arc::default(), 30, 2);
                let kept = counted(isolate, 100, Some(Revalidate::after(60.0)));
                app.route(kept).route(visited(isolate, 20)).build().unwrap()
            });
            let first = ask(&site);
            site.wait(f64::from(at));
            site.isolate.end(first);
            site.answers();
            for _ in 0..2 {
                ask(&site);
                site.wait(5.0);
            }
            site.wait(20_000.0);
            let answers = site.answers();
            // The note of a key says that its handler may have run.
            let answered = |a: &String| a.starts_with("200 ") || (what == "a key" && a.starts_with("409 "));
            assert!(answers.len() == 2 && answers.iter().all(answered), "{what}, ended after {at} ms: {answers:?}");
        }
    }
}

/// A broker 20 ms away, or further, that keeps what it was sent.
struct Broker {
    isolate: Arc<Isolate>,
    takes: AtomicU64,
    sent: Mutex<Vec<String>>,
}

impl Broker {
    fn new(isolate: &Arc<Isolate>) -> Arc<Self> {
        Arc::new(Broker { isolate: isolate.clone(), takes: AtomicU64::new(20), sent: Mutex::default() })
    }
}

impl PubSub for Broker {
    fn publish<'a>(&'a self, _topic: &'a str, message: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            self.isolate.sleep(self.takes.load(SeqCst)).await;
            self.sent.lock().unwrap().push(message.to_string());
            Ok(())
        })
    }
    fn subscribe(&self, _topic: &str, _handler: Handler) -> Unsubscribe {
        Box::new(|| {})
    }
}

/// An app whose channel `chat` tells everybody what it is sent, 100 ms later, with an open session of it.
struct Chat {
    site: Site,
    broker: Arc<Broker>,
    session: Arc<Session>,
    /// What the session was opened on.
    opened: Arc<Worker>,
}

impl Chat {
    fn new() -> Self {
        let broker = Mutex::new(None);
        let site = Site::new(|isolate| {
            let (inside, sent) = (isolate.clone(), Broker::new(isolate));
            *broker.lock().unwrap() = Some(sent.clone());
            let say = realtime::handler_fn(move |conn: Conn, said: Value| {
                let pause = inside.sleep(100);
                async move {
                    pause.await;
                    conn.broadcast(&Value::str("said"), &said);
                    Ok(Value::Undefined)
                }
            });
            App::builder().pubsub(sent).channel(Channel::new("chat").handler("say", say)).build().unwrap()
        });
        let broker = broker.lock().unwrap().take().unwrap();
        let opened = Arc::new(Worker { isolate: site.isolate.clone(), request: site.arrives() });
        let url = fyrqo::Url::parse("http://a.test/_fyrqo/ch/chat").unwrap();
        let (channel, nobody) = (site.app.channel("chat").unwrap(), Value::object(Vec::<(&str, Value)>::new()));
        let opening = std::pin::pin!(realtime::connect(&channel, url, nobody, 0.0));
        let opening = fyrqo::platform::scope(opened.clone(), opening);
        let (session, _) = futures_executor::block_on(opening).ok().unwrap();
        Chat { site, broker, session, opened }
    }
    /// A frame of the session arrives now, in a request of its own; its number.
    fn say(&self, text: &str) -> usize {
        let request = self.site.arrives();
        self.say_on(Arc::new(Worker { isolate: self.site.isolate.clone(), request }), text)
    }
    fn say_on(&self, platform: Arc<Worker>, text: &str) -> usize {
        let (isolate, session, request) = (self.site.isolate.clone(), self.session.clone(), platform.request);
        let frame = format!(r#"{{"t":"emit","e":"say","d":"{text}"}}"#);
        let handled = Box::pin(async move {
            let received = std::pin::pin!(session.receive(&frame, 1024));
            fyrqo::platform::scope(platform, received).await;
            isolate.answers.lock().unwrap().push((request, "handled".into()));
        });
        self.site.isolate.spawn(request, true, handled);
        self.site.isolate.turn();
        request
    }
    /// What the broker was sent, in its order.
    fn told(&self) -> Vec<String> {
        let sent = self.broker.sent.lock().unwrap();
        let frame = |text: &String| {
            let message = fyrqo::pubsub::RelayMessage::decode(text).unwrap();
            fyrqo::js::parse(&message.m).unwrap().get("d").to_js_string()
        };
        sent.iter().map(frame).collect()
    }
}

#[test]
fn frames_that_come_at_once_are_handled_one_after_another() {
    // In a Durable Object, all frames are the object's.
    for (shares, object) in [(false, false), (false, true), (true, false)] {
        let chat = Chat::new();
        chat.site.isolate.shares.store(shares, SeqCst);
        for text in ["a", "b", "c"] {
            if object {
                chat.say_on(chat.opened.clone(), text)
            } else {
                chat.say(text)
            };
        }
        chat.site.wait(1000.0);
        assert_eq!(chat.site.answers(), ["handled"; 3], "shares: {shares}, object: {object}");
        assert_eq!(chat.told(), ["a", "b", "c"], "shares: {shares}, object: {object}");
    }
}

#[test]
fn a_frame_whose_request_ended_does_not_hold_up_the_next() {
    let chat = Chat::new();
    let first = chat.say("a");
    chat.site.wait(50.0);
    chat.site.isolate.end(first);
    chat.say("b");
    chat.site.wait(5000.0);
    assert_eq!((chat.site.answers(), chat.told()), (vec!["handled".to_string()], vec!["b".to_string()]));
}

#[test]
fn messages_to_the_other_instances_go_out_though_the_request_that_sent_them_ended() {
    let chat = Chat::new();
    let first = chat.say("a");
    // It is on its way to the broker.
    chat.site.wait(110.0);
    assert_eq!(chat.site.answers(), ["handled"]);
    chat.site.isolate.end(first);
    chat.say("b");
    chat.say("c");
    chat.site.wait(6000.0);
    assert_eq!((chat.site.answers().len(), chat.told()), (2, vec!["b".to_string(), "c".to_string()]));
}

#[test]
fn a_request_looks_after_its_message_until_that_has_left() {
    let chat = Chat::new();
    chat.broker.takes.store(1000, SeqCst);
    let all = ["a", "b", "c"].map(|text| chat.say(text));
    // The first message leaves after 100 ms, the second a second later, and the third after another one.
    chat.site.wait(1500.0);
    chat.site.isolate.slept.lock().unwrap().clear();
    chat.site.wait(1000.0);
    let looks = all.map(|n| chat.site.isolate.slept.lock().unwrap().contains(&n));
    assert_eq!((looks, chat.told()), ([true, false, true], vec!["a".to_string(), "b".to_string()]));
    chat.site.wait(1000.0);
    assert_eq!(chat.told(), ["a", "b", "c"]);
}
