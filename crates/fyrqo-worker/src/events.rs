//! Code that runs in an event of its own or outside every request: the app's cron and queue handlers, `init`, `onStart`
//! and the tasks the app spawns.

use crate::{Waiter, WorkerPlatform};
use std::sync::Arc;
use worker::wasm_bindgen::{JsValue, prelude::wasm_bindgen};

#[wasm_bindgen(module = "cloudflare:workers", wasm_bindgen = worker::wasm_bindgen)]
extern "C" {
    /// The `waitUntil` of the event that runs now, for code that has no `ctx`. Throws when none does.
    #[wasm_bindgen(js_name = waitUntil, catch)]
    fn wait_until(promise: &worker::js_sys::Promise) -> Result<(), JsValue>;
}

impl Waiter {
    /// Keeps the Worker up for `task`.
    pub(crate) fn wait_until(&self, task: impl Future<Output = ()> + 'static) {
        match self {
            Waiter::Request(ctx) => ctx.wait_until(task),
            Waiter::Schedule(ctx) => ctx.wait_until(task),
            Waiter::Object(state) => state.wait_until(task),
            Waiter::Isolate => keep_alive(task),
        }
    }
}

/// Runs `task`, and keeps the event that runs now alive until it is done.
pub(crate) fn keep_alive(task: impl Future<Output = ()> + 'static) {
    let task = worker::observability::in_current_span(task);
    let done = worker::wasm_bindgen_futures::future_to_promise(async move {
        task.await;
        Ok(JsValue::UNDEFINED)
    });
    if let Err(e) = wait_until(&done) {
        worker::console_error!("[fyrqo] wait_until: {e:?}");
    }
}

/// What code outside every request has before the app is built (the app's own Durable Object may be the first to wake):
/// the Worker's bindings, no visitor. The generated Worker calls it when it is loaded.
#[doc(hidden)]
#[wasm_bindgen(js_name = "__fyrqo_begin", wasm_bindgen = worker::wasm_bindgen)]
pub fn begin(env: worker::Env) {
    fyrqo::platform::set_current(Arc::new(WorkerPlatform::new(env, Waiter::Isolate)));
}

/// Runs the app's own `#[fyrqo::scheduled]` or `#[fyrqo::queue]` handler on the platform of its event: the Worker's
/// bindings, no visitor, and `wait_until` keeps this event alive. The generated Worker calls it.
#[doc(hidden)]
pub async fn own_handler<T>(env: worker::Env, handler: impl Future<Output = T>) -> T {
    let platform = Arc::new(WorkerPlatform::new(env, Waiter::Isolate));
    fyrqo::platform::scope(platform, std::pin::pin!(handler)).await
}

/// A panic is written to the log and ends its own request. The hook that the `worker` crate sets ends the whole isolate,
/// and with it the requests of all others that run in it. The app is built after this, so a hook of its own stays.
pub(crate) fn log_panics() {
    if cfg!(panic = "abort") {
        std::panic::set_hook(Box::new(|info| {
            let error = worker::js_sys::Error::new(&format!("Rust panic: {info}"));
            let stack = worker::js_sys::Reflect::get(&error, &"stack".into()).ok().and_then(|stack| stack.as_string());
            worker::console_error!("{}", stack.unwrap_or_else(|| format!("Rust panic: {info}")));
        }));
    }
}

/// A panic traps here, so nothing gives the platform before back: what runs next must not run as the visitor whose
/// request it ended. The trap also leaves the tasks that were to be polled after this one. A new task has them polled
/// at once, in their own request: polled in the next one, their I/O would throw and end that request too.
pub(crate) fn forget_on_panic() {
    if cfg!(panic = "abort") {
        let before = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            fyrqo::platform::forget_running();
            worker::wasm_bindgen_futures::spawn_local(std::future::ready(()));
            before(info);
        }));
    }
}
