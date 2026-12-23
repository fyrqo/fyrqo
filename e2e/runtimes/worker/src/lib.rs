//! Whom `ctx` names on a Rust Worker, and whether the work handed to `wait_until` finishes: in requests that overlap, in
//! a task the app spawns itself, and in the Worker's own cron and queue handlers. `checkVisitors` in `../run.ts` reads
//! the notes. Then what requests that come at once wait for together (`checkShared`).

use fyrqo::Ctx;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

/// What ran in this isolate.
static NOTES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The visitor and a variable of the Worker's, as a function that was given no `ctx` finds them.
fn seen() -> String {
    let platform = Ctx::detached().platform;
    let visitor = platform.client_address().unwrap_or_else(|| "nobody".into());
    format!("{visitor} in {}", platform.env("PLACE").unwrap_or_else(|| "nowhere".into()))
}

/// Notes what `name` sees now, and in the work it leaves behind.
fn note(name: String) {
    NOTES.lock().unwrap().push(format!("{name}: {}", seen()));
    Ctx::detached().platform.wait_until(Box::pin(async move {
        Ctx::detached().platform.sleep(300).await;
        NOTES.lock().unwrap().push(format!("{name}, later: {}", seen()));
    }));
}

/// Answers what it sees after a wait, in which other requests run.
#[fyrqo::api(GET, "/worker/visit")]
pub async fn visit(ctx: &Ctx) -> String {
    let visitor = ctx.platform.client_address().unwrap_or_default();
    note(format!("request of {visitor}"));
    #[cfg(target_arch = "wasm32")]
    worker::wasm_bindgen_futures::spawn_local(async move { note(format!("task of {visitor}")) });
    ctx.platform.sleep(100).await;
    seen()
}

/// Ends its request with a panic, which does not unwind on Wasm.
#[fyrqo::api(GET, "/worker/panic")]
pub async fn fail(ctx: &Ctx) -> String {
    ctx.platform.sleep(20).await;
    panic!("on purpose")
}

/// Which run of it this is. `../run.ts` gives it `revalidate`: requests that come at once share one run.
#[fyrqo::api(GET, "/worker/copy")]
pub async fn copy(ctx: &Ctx) -> usize {
    static RUNS: AtomicUsize = AtomicUsize::new(0);
    ctx.platform.sleep(100).await;
    RUNS.fetch_add(1, Relaxed) + 1
}

/// The same, but its first run panics: that ends the request which runs it, and another one runs it anew.
#[fyrqo::api(GET, "/worker/broken")]
pub async fn broken(ctx: &Ctx) -> usize {
    static RUNS: AtomicUsize = AtomicUsize::new(0);
    ctx.platform.sleep(100).await;
    let run = RUNS.fetch_add(1, Relaxed) + 1;
    assert!(run > 1, "on purpose");
    run
}

/// `../run.ts` limits it to five a minute. Workers KV takes one write of the requests that come at once, and each of them
/// counts all the same.
#[fyrqo::api(GET, "/worker/limited")]
pub fn limited() -> bool {
    true
}

/// Sends the queue a message.
#[fyrqo::api(GET, "/worker/send")]
pub async fn send(ctx: &Ctx) -> Result<bool, String> {
    let queue = ctx.binding_queue("MAIL").map_err(|e| e.to_string())?;
    queue.send(&fyrqo::Value::str("hello")).await.map_err(|e| e.to_string())?;
    Ok(true)
}

#[fyrqo::api(GET, "/worker/notes")]
pub fn notes() -> Vec<String> {
    NOTES.lock().unwrap().clone()
}

#[cfg(target_arch = "wasm32")]
use fyrqo_worker::worker;

#[cfg(target_arch = "wasm32")]
#[fyrqo::scheduled]
pub async fn cron(_event: worker::ScheduledEvent, _env: worker::Env, _ctx: worker::ScheduleContext) {
    note("cron".into());
}

#[cfg(target_arch = "wasm32")]
#[fyrqo::queue("mail")]
pub async fn mail(
    _batch: worker::MessageBatch<String>,
    _env: worker::Env,
    _ctx: worker::Context,
) -> worker::Result<()> {
    note("queue".into());
    Ok(())
}
