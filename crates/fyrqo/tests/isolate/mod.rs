//! A host where each request has its I/O for itself, as on Cloudflare Workers. It follows workerd's rules: whatever a
//! timer wakes runs in the request that armed it, a request that waits without I/O of its own is ended, and one that ends
//! takes its work along without dropping it. With `shares`, its requests can wait for each other's I/O, as elsewhere.
#![allow(dead_code)] // Each test file uses a part of it.

use futures_util::future::BoxFuture;
use fyrqo::data::KvStore;
use fyrqo::http::HeaderMap;
use fyrqo::{App, Body, Platform, Request, Result, Value};
use std::collections::{HashMap, VecDeque};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll, Wake, Waker};

/// The key of the sessions here.
pub const SECRET: &str = "k-0123456789abcdef-0123456789abcdef";

struct Timer {
    at: f64,
    request: usize,
    rang: Arc<AtomicBool>,
    waker: Option<Waker>,
}

#[derive(Default)]
pub struct Isolate {
    pub now: Mutex<f64>,
    /// The request whose I/O has just ended: all that this wakes runs in it.
    pub running: AtomicUsize,
    timers: Mutex<Vec<Timer>>,
    /// Every request's tasks, with the first of each: its answer.
    tasks: Mutex<Vec<Task>>,
    /// One queue for all of them, as wasm-bindgen has.
    woken: Mutex<VecDeque<usize>>,
    pub answers: Mutex<Vec<(usize, String)>>,
    headers: Mutex<HashMap<usize, HeaderMap>>,
    /// The request of each timer there was.
    pub slept: Mutex<Vec<usize>>,
    /// Requests can wait for each other's I/O.
    pub shares: AtomicBool,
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

/// As `clearTimeout`, which the `worker` crate calls.
impl Drop for Sleep {
    fn drop(&mut self) {
        self.isolate.timers.lock().unwrap().retain(|timer| !Arc::ptr_eq(&timer.rang, &self.rang));
    }
}

impl Isolate {
    pub fn sleep(self: &Arc<Self>, ms: u64) -> BoxFuture<'static, ()> {
        let (request, rang) = (self.running.load(SeqCst), Arc::new(AtomicBool::new(false)));
        let at = *self.now.lock().unwrap() + ms as f64;
        self.slept.lock().unwrap().push(request);
        self.timers.lock().unwrap().push(Timer { at, request, rang: rang.clone(), waker: None });
        Box::pin(Sleep { isolate: self.clone(), request, rang })
    }
    pub fn spawn(&self, request: usize, answers: bool, work: BoxFuture<'static, ()>) {
        let mut tasks = self.tasks.lock().unwrap();
        tasks.push(Task { request, answers, work: Some(work) });
        self.woken.lock().unwrap().push_back(tasks.len() - 1);
    }
    /// Runs what is woken, in the request that runs.
    pub fn turn(self: &Arc<Self>) {
        while let Some(id) = { self.woken.lock().unwrap().pop_front() } {
            let Some(mut work) = self.tasks.lock().unwrap()[id].work.take() else { continue };
            let waker = Waker::from(Arc::new(Woken(self.clone(), id)));
            if work.as_mut().poll(&mut Context::from_waker(&waker)).is_pending() {
                self.tasks.lock().unwrap()[id].work = Some(work);
            }
        }
    }
    /// The thread is busy for `ms`: no timer rings, and all that were due meanwhile ring after it.
    pub fn compute(&self, ms: f64) {
        *self.now.lock().unwrap() += ms;
    }
    /// Nothing of this request goes on for `ms`.
    pub fn hold(&self, request: usize, ms: f64) {
        self.timers.lock().unwrap().iter_mut().filter(|t| t.request == request).for_each(|t| t.at += ms);
    }
    /// The request ends here: its work stops where it is, and nothing of it is dropped.
    pub fn end(&self, request: usize) {
        self.timers.lock().unwrap().retain(|t| t.request != request);
        for task in self.tasks.lock().unwrap().iter_mut().filter(|t| t.request == request) {
            std::mem::forget(task.work.take());
        }
    }
    /// Runs to the time `until` (ms).
    pub fn run(self: &Arc<Self>, until: f64) {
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
pub struct Worker {
    pub isolate: Arc<Isolate>,
    pub request: usize,
}

impl Platform for Worker {
    fn env(&self, name: &str) -> Option<String> {
        (name == "SESSION_SECRET").then(|| SECRET.to_string())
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
pub struct Site {
    pub app: Arc<App>,
    pub isolate: Arc<Isolate>,
    requests: AtomicUsize,
    _alone: MutexGuard<'static, ()>,
}

impl Site {
    pub fn new(app: impl FnOnce(&Arc<Isolate>) -> App) -> Self {
        static ALONE: Mutex<()> = Mutex::new(());
        let alone = ALONE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let isolate = Arc::new(Isolate::default());
        Site { app: Arc::new(app(&isolate)), isolate, requests: AtomicUsize::new(1), _alone: alone }
    }
    /// An event arrives now; its number.
    pub fn arrives(&self) -> usize {
        let event = self.requests.fetch_add(1, SeqCst);
        self.isolate.running.store(event, SeqCst);
        event
    }
    /// A request for `path` arrives now; its number.
    pub fn ask(&self, path: &str) -> usize {
        self.send(fyrqo::http::Request::builder().uri(path).body(Body::Empty).unwrap())
    }
    /// A request arrives now; its number.
    pub fn send(&self, asked: Request) -> usize {
        let request = self.arrives();
        let platform = Arc::new(Worker { isolate: self.isolate.clone(), request });
        let (app, isolate) = (self.app.clone(), self.isolate.clone());
        let answer = Box::pin(async move {
            let response = app.fetch(asked, platform).await;
            let status = response.status().as_u16();
            isolate.headers.lock().unwrap().insert(request, response.headers().clone());
            let cache = response.headers().get("x-fyrqo-cache").map_or("", |v| v.to_str().unwrap()).to_string();
            let body = response.into_body().bytes(None).await.unwrap();
            let text = format!("{status} {cache} {}", String::from_utf8(body.to_vec()).unwrap());
            isolate.answers.lock().unwrap().push((request, text.replace("  ", " ")));
        });
        self.isolate.spawn(request, true, answer);
        self.isolate.turn();
        request
    }
    pub fn wait(&self, ms: f64) {
        let now = *self.isolate.now.lock().unwrap();
        self.isolate.run(now + ms);
    }
    /// A header of the answer to `request`, each byte a character, or nothing.
    pub fn header(&self, request: usize, name: &str) -> String {
        let headers = self.isolate.headers.lock().unwrap();
        let value = headers.get(&request).and_then(|headers| headers.get(name));
        value.map_or_else(String::new, |value| value.as_bytes().iter().map(|b| char::from(*b)).collect())
    }
    /// The answers since the last look, in the order of their requests.
    pub fn answers(&self) -> Vec<String> {
        let mut answers = std::mem::take(&mut *self.isolate.answers.lock().unwrap());
        answers.sort();
        answers.into_iter().map(|(_, text)| text).collect()
    }
}

/// A KV namespace, 20 ms away: it takes one write or delete per second to a key and refuses the others, as Cloudflare's.
pub struct Namespace {
    isolate: Arc<Isolate>,
    /// Each value and when it ends.
    kept: Mutex<HashMap<String, (Value, f64)>>,
    written: Mutex<HashMap<String, f64>>,
    pub refused: AtomicUsize,
    /// Fails for whatever begins with this.
    pub fails: Mutex<Option<&'static str>>,
}

impl Namespace {
    pub fn new(isolate: &Arc<Isolate>) -> Arc<Namespace> {
        let (isolate, refused, fails) = (isolate.clone(), AtomicUsize::new(0), Mutex::default());
        Arc::new(Namespace { isolate, kept: Mutex::default(), written: Mutex::default(), refused, fails })
    }
    async fn write(&self, what: &str, key: &str, value: Option<Value>, ttl: Option<f64>) -> Result<()> {
        self.isolate.sleep(20).await;
        if self.fails.lock().unwrap().is_some_and(|start| key.starts_with(start)) {
            return Err(fyrqo::other(format!("KV {what} failed: 500 Internal Server Error")));
        }
        let now = *self.isolate.now.lock().unwrap();
        if self.written.lock().unwrap().get(key).is_some_and(|last| now - last < 1000.0) {
            self.refused.fetch_add(1, SeqCst);
            return Err(fyrqo::other(format!("KV {what} failed: 429 Too Many Requests")));
        }
        self.written.lock().unwrap().insert(key.to_string(), now);
        let mut kept = self.kept.lock().unwrap();
        match value {
            Some(value) => kept.insert(key.to_string(), (value, ttl.map_or(f64::INFINITY, |s| now + s * 1000.0))),
            None => kept.remove(key),
        };
        Ok(())
    }
}

impl KvStore for Namespace {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Value>> {
        Box::pin(async move {
            self.isolate.sleep(20).await;
            let now = *self.isolate.now.lock().unwrap();
            let kept = self.kept.lock().unwrap().get(key).filter(|(_, until)| *until > now).cloned();
            Ok(kept.map_or(Value::Null, |(value, _)| value))
        })
    }
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, ttl: Option<f64>) -> BoxFuture<'a, Result<()>> {
        Box::pin(self.write("PUT", key, Some(value.clone()), ttl))
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(self.write("DELETE", key, None, None))
    }
    fn counts(&self) -> bool {
        false
    }
}
