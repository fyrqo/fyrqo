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

/// Runs the app's own `#[fyrqo::scheduled]` or `#[fyrqo::queue]` handler on the platform of its event: the Worker's
/// bindings, no visitor, and `wait_until` keeps this event alive. The generated Worker calls it.
#[doc(hidden)]
pub async fn own_handler<T>(env: worker::Env, handler: impl Future<Output = T>) -> T {
    let platform = Arc::new(WorkerPlatform::new(env, Waiter::Isolate));
    fyrqo::platform::scope(platform, std::pin::pin!(handler)).await
}

/// A panic traps here, so nothing gives the platform before back: what runs next must not run as the visitor whose
/// request it ended.
pub(crate) fn forget_on_panic() {
    if cfg!(panic = "abort") {
        let before = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            fyrqo::platform::forget_running();
            before(info);
        }));
    }
}
