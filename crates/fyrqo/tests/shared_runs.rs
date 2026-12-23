//! Requests that wait for the same work on a host where each has its I/O for itself, as on Cloudflare Workers. The
//! runtime here follows workerd's rules: whatever a timer wakes runs in the request that armed it, a request that
//! waits without I/O of its own is ended, and one that ends takes its work along without dropping it. What holds for
//! every host is also tested on one whose requests share their I/O.

use futures_util::future::BoxFuture;
use fyrqo::app::{EndpointModule, handler_fn};
use fyrqo::data::KvStore;
use fyrqo::{App, Body, Platform, Request, Response, Result, Revalidate, Route, Value};
use std::collections::VecDeque;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll, Wake, Waker};

struct Timer {
    at: f64,
    request: usize,
    rang: Arc<AtomicBool>,
    waker: Option<Waker>,
}

#[derive(Default)]
struct Isolate {
    now: Mutex<f64>,
    /// The request whose I/O has just ended: all that this wakes runs in it.
    running: AtomicUsize,
    timers: Mutex<Vec<Timer>>,
    /// Every request's tasks, with the first of each: its answer.
    tasks: Mutex<Vec<Task>>,
    /// One queue for all of them, as wasm-bindgen has.
    woken: Mutex<VecDeque<usize>>,
    answers: Mutex<Vec<(usize, String)>>,
    /// The request of each timer there was.
    slept: Mutex<Vec<usize>>,
    /// Requests can wait for each other's I/O.
    shares: AtomicBool,
}

struct Task {
    request: usize,
    answers: bool,
    work: Option<BoxFuture<'static, ()>>,
}

struct Woken(Arc<Isolate>, usize);

impl Wake for Woken {
    fn wake(self: Arc<Self>) {
        self.0.woken.lock().unwrap().push_back(self.1);
    }
}

/// Of one request: a timer that rings in another one is what workerd refuses.
struct Sleep {
    isolate: Arc<Isolate>,
    request: usize,
    rang: Arc<AtomicBool>,
}

impl Future for Sleep {
    type Output = ();
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        let (running, shares) = (self.isolate.running.load(SeqCst), self.isolate.shares.load(SeqCst));
        assert!(shares || running == self.request, "I/O of request {} used in request {running}", self.request);
        if self.rang.load(SeqCst) {
            return Poll::Ready(());
        }
        let mut timers = self.isolate.timers.lock().unwrap();
        let mine = timers.iter_mut().find(|t| Arc::ptr_eq(&t.rang, &self.rang)).unwrap();
        mine.waker = Some(cx.waker().clone());
        Poll::Pending
    }
}

impl Isolate {
    fn sleep(self: &Arc<Self>, ms: u64) -> BoxFuture<'static, ()> {
        let (request, rang) = (self.running.load(SeqCst), Arc::new(AtomicBool::new(false)));
        let at = *self.now.lock().unwrap() + ms as f64;
        self.slept.lock().unwrap().push(request);
        self.timers.lock().unwrap().push(Timer { at, request, rang: rang.clone(), waker: None });
        Box::pin(Sleep { isolate: self.clone(), request, rang })
    }
    fn spawn(&self, request: usize, answers: bool, work: BoxFuture<'static, ()>) {
        let mut tasks = self.tasks.lock().unwrap();
        tasks.push(Task { request, answers, work: Some(work) });
        self.woken.lock().unwrap().push_back(tasks.len() - 1);
    }
    /// Runs what is woken, in the request that runs.
    fn turn(self: &Arc<Self>) {
        while let Some(id) = { self.woken.lock().unwrap().pop_front() } {
            let Some(mut work) = self.tasks.lock().unwrap()[id].work.take() else { continue };
            let waker = Waker::from(Arc::new(Woken(self.clone(), id)));
            if work.as_mut().poll(&mut Context::from_waker(&waker)).is_pending() {
                self.tasks.lock().unwrap()[id].work = Some(work);
            }
        }
    }
    /// The thread is busy for `ms`: no timer rings, and all that were due meanwhile ring after it.
    fn compute(&self, ms: f64) {
        *self.now.lock().unwrap() += ms;
    }
    /// Nothing of this request goes on for `ms`.
    fn hold(&self, request: usize, ms: f64) {
        self.timers.lock().unwrap().iter_mut().filter(|t| t.request == request).for_each(|t| t.at += ms);
    }
    /// The request ends here: its work stops where it is, and nothing of it is dropped.
    fn end(&self, request: usize) {
        self.timers.lock().unwrap().retain(|t| t.request != request);
        for task in self.tasks.lock().unwrap().iter_mut().filter(|t| t.request == request) {
            std::mem::forget(task.work.take());
        }
    }
    /// Runs to the time `until` (ms).
    fn run(self: &Arc<Self>, until: f64) {
        loop {
            self.turn();
            // Waits for an answer without I/O of its own: "your Worker's code had hung".
            let waits: Vec<usize> = {
                let (tasks, timers) = (self.tasks.lock().unwrap(), self.timers.lock().unwrap());
                let waits = tasks.iter().filter(|t| t.answers && t.work.is_some() && !self.shares.load(SeqCst));
                let waits = waits.map(|t| t.request);
                waits.filter(|r| timers.iter().all(|t| t.request != *r)).collect()
            };
            for request in waits {
                self.end(request);
                self.answers.lock().unwrap().push((request, "hung".into()));
            }
            let next = {
                let mut timers = self.timers.lock().unwrap();
                let first = (0..timers.len()).min_by(|a, b| timers[*a].at.total_cmp(&timers[*b].at));
                first.filter(|i| timers[*i].at <= until).map(|i| timers.remove(i))
            };
            let Some(timer) = next else { break };
            let now = self.now.lock().unwrap().max(timer.at);
            *self.now.lock().unwrap() = now;
            self.running.store(timer.request, SeqCst);
            timer.rang.store(true, SeqCst);
            if let Some(waker) = timer.waker {
                waker.wake();
            }
        }
        let now = self.now.lock().unwrap().max(until);
        *self.now.lock().unwrap() = now;
    }
}

/// What one request has of its isolate.
struct Worker {
    isolate: Arc<Isolate>,
    request: usize,
}

impl Platform for Worker {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.isolate.spawn(self.request, false, task);
    }
    fn io_per_request(&self) -> bool {
        !self.isolate.shares.load(SeqCst)
    }
    fn now_ms(&self) -> f64 {
        *self.isolate.now.lock().unwrap()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.isolate.sleep(ms)
    }
}

/// An app in an isolate of its own. One test at a time: the turns to write are the process's.
struct Site {
    app: Arc<App>,
    isolate: Arc<Isolate>,
    requests: AtomicUsize,
    _alone: MutexGuard<'static, ()>,
}

impl Site {
    fn new(app: impl FnOnce(&Arc<Isolate>) -> App) -> Self {
        static ALONE: Mutex<()> = Mutex::new(());
        let alone = ALONE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let isolate = Arc::new(Isolate::default());
        Site { app: Arc::new(app(&isolate)), isolate, requests: AtomicUsize::new(1), _alone: alone }
    }
    /// An event arrives now; its number.
    fn arrives(&self) -> usize {
        let event = self.requests.fetch_add(1, SeqCst);
        self.isolate.running.store(event, SeqCst);
        event
    }
    /// A request arrives now; its number.
    fn ask(&self, path: &str) -> usize {
        let request = self.arrives();
        let platform = Arc::new(Worker { isolate: self.isolate.clone(), request });
        let asked: Request = fyrqo::http::Request::builder().uri(path).body(Body::Empty).unwrap();
        let (app, isolate) = (self.app.clone(), self.isolate.clone());
        let answer = Box::pin(async move {
            let response = app.fetch(asked, platform).await;
            let status = response.status().as_u16();
            let cache = response.headers().get("x-fyrqo-cache").map_or("", |v| v.to_str().unwrap()).to_string();
            let body = response.into_body().bytes(None).await.unwrap();
            let text = format!("{status} {cache} {}", String::from_utf8(body.to_vec()).unwrap());
            isolate.answers.lock().unwrap().push((request, text.replace("  ", " ")));
        });
        self.isolate.spawn(request, true, answer);
        self.isolate.turn();
        request
    }
    fn wait(&self, ms: f64) {
        let now = *self.isolate.now.lock().unwrap();
        self.isolate.run(now + ms);
    }
    /// The answers since the last look, in the order of their requests.
    fn answers(&self) -> Vec<String> {
        let mut answers = std::mem::take(&mut *self.isolate.answers.lock().unwrap());
        answers.sort();
        answers.into_iter().map(|(_, text)| text).collect()
    }
}

/// A GET endpoint at `/count` that answers how often it ran, `takes` ms after it was asked.
fn counted(isolate: &Arc<Isolate>, takes: u64, revalidate: Option<Revalidate>) -> Route {
    let (runs, isolate) = (Arc::new(AtomicUsize::new(0)), isolate.clone());
    let mut endpoint = EndpointModule { revalidate, ..Default::default() };
    let answer = handler_fn(move |_ctx| {
        let (run, pause) = (runs.fetch_add(1, SeqCst) + 1, isolate.sleep(takes));
        async move {
            pause.await;
            Ok::<Response, fyrqo::Error>(fyrqo::text(format!("run {run}"), 200))
        }
    });
    endpoint.handlers.insert("GET".to_string(), answer);
    let mut route = Route::new("/count");
    route.endpoint = Some(endpoint);
    route
}

/// An app whose `init` takes `takes` ms, and works `works` times.
fn starting(isolate: &Arc<Isolate>, runs: &Arc<AtomicUsize>, takes: u64, works: usize) -> App {
    let (inside, runs) = (isolate.clone(), runs.clone());
    let init = Arc::new(move |_input: Value| -> BoxFuture<'static, Result<Value>> {
        let run = runs.fetch_add(1, SeqCst) + 1;
        let pause = inside.sleep(takes);
        Box::pin(async move {
            pause.await;
            if run > works { Err(fyrqo::other("it has started already")) } else { Ok(Value::Undefined) }
        })
    });
    App::builder().route(counted(isolate, 100, None)).init(init).build().unwrap()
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
        let pause = self.isolate.sleep(20);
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
    let kv = Arc::new(Remote { isolate: isolate.clone(), kept: Mutex::new(Value::Null) });
    let visit = handler_fn(move |_ctx| {
        let kv = kv.clone();
        async move { Ok(fyrqo::text(format!("visit {}", kv.increment("visits", 60).await?), 200)) }
    });
    let mut endpoint = EndpointModule::default();
    endpoint.handlers.insert("GET".to_string(), visit);
    let mut route = Route::new("/visit");
    route.endpoint = Some(endpoint);
    App::builder().route(route).build().unwrap()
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
