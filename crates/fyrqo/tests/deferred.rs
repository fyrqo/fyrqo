//! How many `ctx.defer` tasks run at once is counted for the process, so this file has one test.

use futures_channel::oneshot;
use futures_util::FutureExt;
use fyrqo::{App, AppOptions, Body, BoxFuture, Method, Platform, Request, TestPlatform, Value, app::error_fn};
use std::sync::{Arc, Mutex};

/// A host that keeps the work after the answer, for the test to run.
#[derive(Default)]
struct Host(Mutex<Vec<BoxFuture<'static, ()>>>);

impl Platform for Host {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.0.lock().unwrap().push(task);
    }
    fn now_ms(&self) -> f64 {
        TestPlatform::default().now_ms()
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
}

impl Host {
    /// Runs the work it has, as far as it goes.
    fn work(&self) {
        let tasks = std::mem::take(&mut *self.0.lock().unwrap());
        let left = tasks.into_iter().filter_map(|mut task| (&mut task).now_or_never().is_none().then_some(task));
        let left: Vec<_> = left.collect();
        self.0.lock().unwrap().extend(left);
    }
}

#[test]
fn a_deferred_task_gives_its_place_back_however_it_and_its_request_end() {
    let (tasks, reports) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
    let (next, heard) = (tasks.clone(), reports.clone());
    let app = App::builder()
        .options(AppOptions { defer_max_tasks: Some(1), ..AppOptions::default() })
        .api(Method::GET, "/", move |ctx| {
            let task: BoxFuture<'static, fyrqo::Result<Value>> = next.lock().unwrap().remove(0);
            async move {
                ctx.defer(task).await;
                Ok(fyrqo::response::text("ok", 200))
            }
        })
        .on_error(error_fn(move |v| {
            heard.lock().unwrap().push(v.get("error").get("message").to_js_string());
            async { Ok(Value::Undefined) }
        }))
        .build()
        .unwrap();
    let host = Arc::new(Host::default());
    let ask = |task: BoxFuture<'static, fyrqo::Result<Value>>| {
        tasks.lock().unwrap().push(task);
        let request: Request = http::Request::builder().uri("http://localhost/").body(Body::Empty).unwrap();
        app.fetch(request, host.clone())
    };
    let waits = || {
        let (end, waits) = oneshot::channel::<()>();
        (end, waits.map(|_| Ok(Value::Undefined)))
    };

    // One that panics.
    assert!(ask(Box::pin(async { panic!("as this test wants") })).now_or_never().is_some());
    host.work();
    assert_eq!(*reports.lock().unwrap(), ["the task panicked: as this test wants"]);
    // A long one has the place now, so the next request waits for its own work.
    let (end, long) = waits();
    assert!(ask(Box::pin(long)).now_or_never().is_some());
    host.work();
    let (end_own, own) = waits();
    let done = Arc::new(Mutex::new(false));
    let seen = done.clone();
    let own = own.inspect(move |_| *seen.lock().unwrap() = true);
    // Its visitor leaves meanwhile: `now_or_never` drops the request. The host does the rest of its work.
    assert!(ask(Box::pin(own)).now_or_never().is_none());
    host.work();
    assert!(!*done.lock().unwrap());
    end_own.send(()).unwrap();
    end.send(()).unwrap();
    host.work();
    assert!(*done.lock().unwrap(), "a visitor who leaves cancels nothing");
    // Every place is back: the next answer does not wait for the work.
    let (_end, long) = waits();
    assert!(ask(Box::pin(long)).now_or_never().is_some());
}
