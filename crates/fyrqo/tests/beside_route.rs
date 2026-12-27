//! What a handler in JavaScript may send out of order (`fyrqo::beside::endpoint`), from a host that plays it.
//! `crates/fyrqo-server/tests/beside` asks real ones.

use futures_executor::block_on;
use futures_util::FutureExt;
use fyrqo::app::{EndpointModule, after_fn, handler_fn};
use fyrqo::beside::{Carrier, Feed, Line};
use fyrqo::http::HeaderMap;
use fyrqo::{App, Body, BoxFuture, Method, Platform, Response, Result, Route, TestPlatform};
use std::sync::{Arc, Mutex};

const ANSWER: u8 = 0;
const OVER: u8 = 9;
/// The same with a body of 7 bytes.
const OF_SEVEN: [u8; 17] = [ANSWER, 4, 8 | 32, 200, 0, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// A response with a body that follows: no thrown one, no headers.
const STREAMED: [u8; 9] = [ANSWER, 4, 8, 200, 0, 0, 0, 0, 0];
const UNWANTED: u8 = 5;

/// Keeps what the program sends, and the background work for the test to run.
#[derive(Default)]
struct Host {
    sent: Arc<Sent>,
    feed: Mutex<Option<Feed>>,
    first: Vec<Vec<u8>>,
    /// The first frame of the program.
    head: Mutex<Vec<u8>>,
    tasks: Mutex<Vec<BoxFuture<'static, ()>>>,
}

#[derive(Default)]
struct Sent(Mutex<Vec<Vec<u8>>>);

impl Carrier for Sent {
    fn send(&self, frame: Vec<u8>) -> BoxFuture<'static, ()> {
        self.0.lock().unwrap().push(frame);
        Box::pin(std::future::ready(()))
    }
}

impl Platform for Host {
    fn env(&self, _name: &str) -> Option<String> {
        None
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
    fn beside_route(&self, _id: &'static str, request: Vec<u8>) -> BoxFuture<'static, Result<Line>> {
        *self.head.lock().unwrap() = request;
        let (feed, frames) = Feed::new();
        for frame in &self.first {
            feed.frame(frame.clone());
        }
        *self.feed.lock().unwrap() = Some(feed);
        Box::pin(std::future::ready(Ok(Line { to: self.sent.clone(), frames })))
    }
}

impl Host {
    fn that_sends(first: &[&[u8]]) -> Arc<Host> {
        Arc::new(Host { first: first.iter().map(|frame| frame.to_vec()).collect(), ..Host::default() })
    }

    /// Runs the work in the background as far as it goes: the call is not over.
    fn goes_on(&self) {
        let mut work = self.tasks.lock().unwrap();
        assert!(work.iter_mut().all(|task| task.now_or_never().is_none()));
    }

    /// Whether each word that the body is not wanted says that the visitor has left.
    fn unwanted(&self) -> Vec<bool> {
        let sent = self.sent.0.lock().unwrap();
        sent.iter().filter(|frame| frame.first() == Some(&UNWANTED)).map(|frame| frame[1] == 1).collect()
    }
}

fn app() -> App {
    app_with(|response| response)
}

/// With an `after` hook, as Rust can write one.
fn app_with(after: impl Fn(Response) -> Response + Send + Sync + 'static) -> App {
    let mut module = EndpointModule::default();
    module.handlers.insert("GET".into(), handler_fn(|ctx| fyrqo::beside::endpoint("r.ts#GET", ctx)));
    let mut route = Route::new("/r");
    route.endpoint = Some(module);
    let after = after_fn(move |_ctx, response| std::future::ready(Ok(after(response))));
    App::builder().beside("beside.js").route(route).after(after).build().unwrap()
}

fn request() -> fyrqo::Request {
    fyrqo::http::Request::get("http://site.test/r").body(Body::Empty).unwrap()
}

/// The text at the start of `left`, which goes on behind it.
fn text(left: &mut &[u8]) -> String {
    let (length, rest) = left.split_at(4);
    let (text, rest) = rest.split_at(u32::from_le_bytes(length.try_into().unwrap()) as usize);
    *left = rest;
    String::from_utf8(text.to_vec()).unwrap()
}

/// As `Headers` has it, and as many as the frame says.
#[test]
fn a_header_on_several_lines_is_told_once() {
    let host = Host::that_sends(&[&[OVER]]);
    let mut asked = request();
    for (name, value) in [("x-tag", "one"), ("x-other", "1"), ("x-tag", "two")] {
        asked.headers_mut().append(name, value.parse().unwrap());
    }
    block_on(app().fetch(asked, host.clone()));
    let head = host.head.lock().unwrap().clone();
    // After the kind of the frame: the handler, a byte, the method, two addresses, the path, the locale and the id.
    let mut left = &head[1..];
    text(&mut left);
    left = &left[1..];
    for _ in 0..6 {
        text(&mut left);
    }
    let count = u32::from_le_bytes(left[..4].try_into().unwrap());
    left = &left[4..];
    let mut told: Vec<_> = (0..count).map(|_| (text(&mut left), text(&mut left))).collect();
    told.sort();
    assert_eq!(told, [("x-other".into(), "1".into()), ("x-tag".into(), "one, two".into())]);
}

#[test]
fn a_call_that_is_over_without_an_answer_is_an_error() {
    let host = Host::that_sends(&[&[OVER]]);
    assert_eq!(block_on(app().fetch(request(), host)).status(), 500);
}

#[test]
fn a_frame_that_cannot_be_read_is_an_error() {
    let host = Host::that_sends(&[&[ANSWER, 4]]);
    assert_eq!(block_on(app().fetch(request(), host)).status(), 500);
}

#[test]
fn an_answer_that_comes_after_the_visitor_has_left_is_dropped() {
    let host = Host::that_sends(&[]);
    let app = app();
    let mut asked = Box::pin(app.fetch(request(), host.clone()));
    assert!((&mut asked).now_or_never().is_none());
    assert_eq!(host.unwanted(), [false; 0]);
    drop(asked);
    assert_eq!(host.unwanted(), [true]);
    // The answer was on its way: its body is not wanted either, and the call ends.
    let mut work = std::mem::take(&mut *host.tasks.lock().unwrap());
    let feed = host.feed.lock().unwrap().take().unwrap();
    feed.frame(STREAMED.to_vec());
    assert!(work.iter_mut().all(|task| task.now_or_never().is_none()));
    assert_eq!(host.unwanted(), [true, true]);
    feed.frame(vec![OVER]);
    for task in work {
        assert!(task.now_or_never().is_some());
    }
}

/// What the server says of a body before it sends it: its length, and any that the headers name.
fn length(response: &Response) -> (Option<u64>, bool) {
    use http_body::Body as _;
    (response.body().size_hint().exact(), response.headers().contains_key("content-length"))
}

#[test]
fn a_length_belongs_to_its_body() {
    let ask = |app: App, method: Method| {
        let mut request = request();
        *request.method_mut() = method;
        block_on(app.fetch(request, Host::that_sends(&[&OF_SEVEN])))
    };
    assert_eq!(length(&ask(app(), Method::GET)), (Some(7), false));
    // HEAD has no body, and says no length of its own.
    assert_eq!(length(&ask(app(), Method::HEAD)), (Some(0), false));
    let stamped = app_with(|mut response| {
        response.headers_mut().insert("x-after", "yes".parse().unwrap());
        response
    });
    assert_eq!(length(&ask(stamped, Method::GET)), (Some(7), false));
    let replaced = app_with(|response| response.map(|_| "short".into()));
    assert_eq!(length(&ask(replaced, Method::GET)), (Some(5), false));
    let emptied = app_with(|response| response.map(|_| Body::Empty));
    assert_eq!(length(&ask(emptied, Method::GET)), (Some(0), false));
}

#[test]
fn only_a_visitor_that_leaves_aborts() {
    // A hook that sends another body: the first is not wanted, and the visitor is still there.
    let host = Host::that_sends(&[&STREAMED]);
    let app = app_with(|response| response.map(|_| "short".into()));
    let answer = block_on(app.fetch(request(), host.clone()));
    assert_eq!(answer.headers(), &HeaderMap::new());
    host.goes_on();
    assert_eq!(host.unwanted(), [false]);

    // The answer is on its way, and nobody reads the rest.
    let host = Host::that_sends(&[&STREAMED]);
    let answer = block_on(self::app().fetch(request(), host.clone()));
    assert_eq!(host.unwanted(), [false; 0]);
    drop(answer);
    host.goes_on();
    assert_eq!(host.unwanted(), [true]);
}

#[test]
fn a_visitor_that_leaves_while_a_hook_runs_aborts() {
    let mut module = EndpointModule::default();
    module.handlers.insert("GET".into(), handler_fn(|ctx| fyrqo::beside::endpoint("r.ts#GET", ctx)));
    // It holds the answer, and never ends.
    module.after = vec![after_fn(|_ctx, response| async move {
        std::future::pending::<()>().await;
        Ok(response)
    })];
    let mut route = Route::new("/r");
    route.endpoint = Some(module);
    let app = App::builder().beside("beside.js").route(route).build().unwrap();
    let host = Host::that_sends(&[&STREAMED]);
    let mut asked = Box::pin(app.fetch(request(), host.clone()));
    assert!((&mut asked).now_or_never().is_none());
    drop(asked);
    host.goes_on();
    assert_eq!(host.unwanted(), [true]);
}

/// Runs `test` on a thread of its own: one that spins forever fails, and does not hang.
fn in_time(what: String, test: impl FnOnce() + Send + 'static) {
    let (done, ended) = std::sync::mpsc::channel();
    let running = std::thread::spawn(move || {
        test();
        let _ = done.send(());
    });
    match ended.recv_timeout(std::time::Duration::from_secs(5)) {
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => panic!("{what}: it never ends"),
        _ => assert!(running.join().is_ok(), "{what}"),
    }
}

/// A visitor that leaves while frames are already there, which the program has not read.
#[test]
fn a_visitor_that_leaves_never_holds_the_server() {
    const WHOLE: &[u8] = &[ANSWER, 4, 4, 200, 0, 0, 0, 0, 0, b'h', b'i'];
    const DATA: &[u8] = &[ANSWER, 0, 0];
    const CHUNK: &[u8] = &[1, b'a'];
    const END: &[u8] = &[2];
    const DEFER: &[u8] = &[7, 1, 0, 0, 0];
    const SETTLED: &[u8] = &[8, 1, 0, 0, 0, 0, 0];
    const PULL: &[u8] = &[4];
    let cases: [&'static [&'static [u8]]; 13] = [
        &[],
        &[WHOLE],
        &[DATA],
        &[WHOLE, &[OVER]],
        &[&STREAMED],
        &[&OF_SEVEN, CHUNK],
        &[&STREAMED, CHUNK, END, &[OVER]],
        &[DEFER, WHOLE],
        &[DEFER, WHOLE, SETTLED, &[OVER]],
        &[DEFER, &STREAMED, CHUNK],
        &[PULL, WHOLE],
        &[&[ANSWER, 4]],
        &[&[OVER]],
    ];
    for (n, queued) in cases.into_iter().enumerate() {
        for ends in [true, false] {
            in_time(format!("case {n}, Bun {}", if ends { "goes on" } else { "ends" }), move || {
                let host = Host::that_sends(&[]);
                let app = app();
                let mut asked = Box::pin(app.fetch(request(), host.clone()));
                assert!((&mut asked).now_or_never().is_none());
                let feed = host.feed.lock().unwrap().take().unwrap();
                queued.iter().for_each(|frame| feed.frame(frame.to_vec()));
                drop(asked);
                assert_eq!(host.unwanted().first(), Some(&true));
                let mut work = std::mem::take(&mut *host.tasks.lock().unwrap());
                work.retain_mut(|task| task.now_or_never().is_none());
                // What is left ends with the last frames, or with the process.
                if ends {
                    feed.frame(SETTLED.to_vec());
                    feed.frame(vec![OVER]);
                }
                drop(feed);
                // One can wait for another.
                for _ in 0..3 {
                    work.append(&mut host.tasks.lock().unwrap());
                    work.retain_mut(|task| task.now_or_never().is_none());
                }
                assert!(work.is_empty(), "{} tasks are left", work.len());
            });
        }
    }
}
