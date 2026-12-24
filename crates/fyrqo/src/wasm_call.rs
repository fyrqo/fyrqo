//! What the Wasm module of an app's Rust functions runs on: the TypeScript runtime, on hosts that load no native code.
//! JavaScript calls the module and has the answer when the call returns. The module has no clock, no timer and no
//! host that could wake a function later.

use crate::platform::scope;
use crate::{BoxFuture, Platform};
use serde_json::{Value as Json, json};
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Once};
use std::task::{Context, Poll, Wake, Waker};

/// The host of one call: JavaScript says the time with it.
struct Host {
    now: f64,
    /// Work for after the answer. Nothing runs after the call, so it is done before the call ends.
    left: Mutex<Vec<BoxFuture<'static, ()>>>,
}

impl Host {
    /// Does the work that was left, and what that leaves in turn.
    async fn rest(&self) {
        loop {
            let left = self.left.lock().map(|mut left| std::mem::take(&mut *left)).unwrap_or_default();
            if left.is_empty() {
                return;
            }
            for task in left {
                task.await;
            }
        }
    }
}

impl Platform for Host {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        if let Ok(mut left) = self.left.lock() {
            left.push(task);
        }
    }
    fn now_ms(&self) -> f64 {
        self.now
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
}

/// Whether work that is not done asked to be polled again.
struct Woken(AtomicBool);

impl Wake for Woken {
    fn wake(self: Arc<Self>) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// Polls `work` until it is done. `None` when it waits: nothing wakes it here, so waiting would never end.
fn finish<T>(work: impl Future<Output = T>) -> Option<T> {
    let woken = Arc::new(Woken(AtomicBool::new(false)));
    let waker = Waker::from(woken.clone());
    let mut work = pin!(work);
    loop {
        match work.as_mut().poll(&mut Context::from_waker(&waker)) {
            Poll::Ready(out) => return Some(out),
            Poll::Pending if woken.0.swap(false, Ordering::Relaxed) => {}
            Poll::Pending => return None,
        }
    }
}

/// One call: `{ name, args, now }` in, `{ ok }` or `{ err }` out. `dispatch` calls the function of that name.
pub fn call(input: &[u8], dispatch: impl AsyncFnOnce(&str, Vec<Json>) -> Result<Json, String>) -> String {
    keep_panics();
    let done = serde_json::from_slice::<Json>(input).map_err(|e| e.to_string()).and_then(|mut call| {
        let args = match call["args"].take() {
            Json::Array(args) => args,
            _ => Vec::new(),
        };
        let name = call["name"].as_str().unwrap_or_default();
        let host = Arc::new(Host { now: call["now"].as_f64().unwrap_or_default(), left: Mutex::default() });
        let out = finish(scope(host.clone(), pin!(dispatch(name, args))));
        let rest = finish(scope(host.clone(), pin!(host.rest())));
        match (out, rest) {
            (Some(Err(message)), _) => Err(message),
            (Some(out), Some(())) => out,
            _ => Err(format!(
                "{} waits for a timer, a request or a store. The Wasm module of the TypeScript runtime has none: \
                 wait in TypeScript, and pass the function what it needs",
                name.trim_end_matches("$request")
            )),
        }
    });
    match done {
        Ok(value) => json!({ "ok": value }),
        Err(message) => json!({ "err": message }),
    }
    .to_string()
}

static PANIC: Mutex<String> = Mutex::new(String::new());

/// A panic ends the module without a word to JavaScript. This keeps its message and place for [`last_panic`].
fn keep_panics() {
    static HOOK: Once = Once::new();
    if cfg!(target_arch = "wasm32") {
        HOOK.call_once(|| {
            let before = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                if let Ok(mut text) = PANIC.lock() {
                    *text = info.to_string();
                }
                before(info);
            }));
        });
    }
}

/// What the call that just ended the module panicked with. Empty when it ended in another way.
pub fn last_panic() -> String {
    PANIC.lock().map(|mut text| std::mem::take(&mut *text)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Ctx;

    fn answer(input: &Json, dispatch: impl AsyncFnOnce(&str, Vec<Json>) -> Result<Json, String>) -> Json {
        serde_json::from_str(&call(input.to_string().as_bytes(), dispatch)).unwrap()
    }

    #[test]
    fn a_call_gives_the_value_or_the_error() {
        let input = json!({ "name": "server.add", "args": [1, "two"], "now": 5 });
        let out = answer(&input, async |name, args| Ok(json!([name, args])));
        assert_eq!(out, json!({ "ok": ["server.add", [1, "two"]] }));
        let out = answer(&input, async |name, _| Err(format!("{name}: no")));
        assert_eq!(out, json!({ "err": "server.add: no" }));
        assert!(call(b"{", async |_, _| Ok(Json::Null)).starts_with(r#"{"err":"EOF"#));
    }

    #[test]
    fn the_time_is_the_calls() {
        let input = json!({ "name": "server.now", "args": [], "now": 1_766_476_800_000_u64 });
        let out = answer(&input, async |_, _| Ok(json!(Ctx::detached().platform.now_ms())));
        assert_eq!(out, json!({ "ok": 1_766_476_800_000.0 }));
    }

    #[test]
    fn work_for_after_the_answer_is_done_before_the_call_ends() {
        let input = json!({ "name": "server.save", "args": [] });
        let done = Arc::new(Mutex::new(Vec::new()));
        let note = |line: &'static str| {
            let done = done.clone();
            async move { done.lock().unwrap().push(line) }
        };
        let (first, then) = (note("first"), note("then"));
        let out = answer(&input, async |_, _| {
            Ctx::detached().platform.wait_until(Box::pin(async move {
                first.await;
                Ctx::detached().platform.wait_until(Box::pin(then));
            }));
            Ok(json!("saved"))
        });
        assert_eq!(out, json!({ "ok": "saved" }));
        assert_eq!(*done.lock().unwrap(), ["first", "then"]);
        // Work that cannot end here fails the call: it would be lost without a word.
        let out = answer(&input, async |_, _| {
            let platform = Ctx::detached().platform.clone();
            platform.wait_until(platform.sleep(1));
            Ok(Json::Null)
        });
        assert!(out["err"].as_str().unwrap().starts_with("server.save waits for a timer, a request or a store."));
    }

    #[test]
    fn a_function_that_waits_for_nothing_ends_and_one_that_wakes_itself_goes_on() {
        let input = json!({ "name": "server.later", "args": [] });
        let out = answer(&input, async |_, _| {
            Ctx::detached().platform.sleep(1).await;
            Ok(Json::Null)
        });
        assert!(out["err"].as_str().unwrap().starts_with("server.later waits for a timer, a request or a store."));
        let mut left = 3;
        let turns = std::future::poll_fn(|cx| {
            if left == 0 {
                return Poll::Ready("done");
            }
            left -= 1;
            cx.waker().wake_by_ref();
            Poll::Pending
        });
        assert_eq!(finish(turns), Some("done"));
    }
}
