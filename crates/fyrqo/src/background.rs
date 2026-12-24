//! Hooks that report (`handleError`, `audit`, `securityReport`): run beside the answer, never changing it.

use crate::jobs::JobFn;
use crate::{BoxFuture, Ctx, MaybeSend, Platform, Result, Value};
use futures_util::FutureExt;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

/// Runs `handleError`. What fails in its own work, or in work that it defers, is only logged.
pub(crate) fn tell(hook: &JobFn, ctx: &Arc<Ctx>, input: Value) {
    let platform = &ctx.platform;
    run(
        platform,
        "handleError",
        || Box::pin(crate::platform::telling(platform.clone(), hook(ctx.clone(), input))),
        || {},
    );
}

/// Runs `hook`, and gives what it still does to the host, which keeps it alive after the answer, on the platform of
/// its request, and waits for it at a stop. One that fails or panics is said in the log as `name`; then `lost` runs.
pub(crate) fn run(
    platform: &Arc<dyn Platform>,
    name: &'static str,
    hook: impl FnOnce() -> BoxFuture<'static, Result<Value>>,
    lost: impl FnOnce() + MaybeSend + 'static,
) {
    // Called now: it sees the request as it was.
    let Ok(task) = catch_unwind(AssertUnwindSafe(hook)) else {
        eprintln!("[fyrqo] {name} panicked");
        return lost();
    };
    let task = async move {
        match AssertUnwindSafe(task).catch_unwind().await {
            Ok(Ok(_)) => return,
            Ok(Err(e)) => eprintln!("[fyrqo] {name} failed: {}", crate::log::one_line(&e.to_string())),
            Err(_) => eprintln!("[fyrqo] {name} panicked"),
        }
        lost();
    };
    crate::platform::background(platform, Box::pin(task));
}
