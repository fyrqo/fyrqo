//! Whose platform code runs on. A request's work is polled with its platform in a thread-local, wherever it is polled
//! (its own task, a background task, the body as it streams), so [`current`] is never another request's. Code outside
//! every request gets the process's platform, which names no visitor.

use super::{Bindings, Cancel, Platform};
use crate::BoxFuture;
use futures_util::Stream;
use futures_util::future::Shared;
use std::cell::RefCell;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::AtomicU32;
use std::sync::{Arc, Once};
use std::task::{Context, Poll};

type Slot = Option<Arc<dyn Platform>>;

thread_local! {
    /// The platform of the work this thread polls now; `None` between polls, and in the process's own work.
    static RUNNING: RefCell<Slot> = const { RefCell::new(None) };
}

/// One poll: the platform is the running one until this drops, which a panic does too.
struct Turn<'a>(&'a mut Slot);

impl<'a> Turn<'a> {
    fn new(platform: &'a mut Slot) -> Self {
        exchange(platform);
        Turn(platform)
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        exchange(self.0);
    }
}

/// Swaps the running platform with `slot` (a thread that is ending has none any more).
fn exchange(slot: &mut Slot) {
    let _ = RUNNING.try_with(|running| std::mem::swap(&mut *running.borrow_mut(), slot));
}

/// The platform of the work that runs now, `None` outside every request.
pub(crate) fn running() -> Slot {
    RUNNING.try_with(|running| running.borrow().clone()).ok().flatten()
}

/// Forgets whose work ran last. For a host whose panics do not unwind (Wasm): there no [`Turn`] drops, and code outside
/// every request would run as that visitor from then on.
#[doc(hidden)]
pub fn forget_running() {
    let _ = RUNNING.try_with(RefCell::take);
}

/// A future or stream that runs on one platform, whoever polls or drops it: see [`scope`] and [`inherit`].
pub struct Scoped<W> {
    platform: Slot,
    /// `None` only while this drops.
    work: Option<W>,
}

/// What the work holds lets go on its platform too, also when another request drops it unfinished.
impl<W> Drop for Scoped<W> {
    fn drop(&mut self) {
        let _turn = Turn::new(&mut self.platform);
        self.work = None;
    }
}

/// Runs `work` on `platform`: [`current`] gives it, and so does the `ctx` of a Rust function called from TypeScript.
/// `work` is pinned already: a boxed future or stream, or `std::pin::pin!(…)`.
pub fn scope<W>(platform: Arc<dyn Platform>, work: W) -> Scoped<W> {
    Scoped { platform: Some(platform), work: Some(work) }
}

/// Keeps `work` on the platform that runs now when it is polled elsewhere: for a task spawned on behalf of a request.
/// A host's [`Platform::wait_until`] and [`Platform::timer`] wrap what they are handed in it.
pub fn inherit<W>(work: W) -> Scoped<W> {
    Scoped { platform: running(), work: Some(work) }
}

/// Runs `work` as the process's own, on behalf of no request, even when one starts it and waits for it.
pub(crate) fn outside<W>(work: W) -> Scoped<W> {
    Scoped { platform: None, work: Some(work) }
}

/// One run that several requests may wait for: it stays on the platform it was started on, whichever of them polls it.
pub(crate) type SharedRun<T> = Shared<Scoped<BoxFuture<'static, T>>>;

/// Hands `task` to the host to finish after the answer, still on `platform`.
pub(crate) fn background(platform: &Arc<dyn Platform>, task: BoxFuture<'static, ()>) {
    platform.wait_until(Box::pin(scope(platform.clone(), task)));
}

impl<W: Future + Unpin> Future for Scoped<W> {
    type Output = W::Output;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<W::Output> {
        let Scoped { platform, work } = self.get_mut();
        let _turn = Turn::new(platform);
        work.as_mut().map_or(Poll::Pending, |work| Pin::new(work).poll(cx))
    }
}

impl<W: Stream + Unpin> Stream for Scoped<W> {
    type Item = W::Item;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<W::Item>> {
        let Scoped { platform, work } = self.get_mut();
        let _turn = Turn::new(platform);
        work.as_mut().map_or(Poll::Ready(None), |work| Pin::new(work).poll_next(cx))
    }
}

/// A host without its visitor: what names one, or leads to one (`as_any`), has the trait's empty default.
struct Unvisited(Arc<dyn Platform>);

impl Platform for Unvisited {
    fn env(&self, name: &str) -> Option<String> {
        self.0.env(name)
    }
    fn env_var(&self, name: &str) -> crate::Value {
        self.0.env_var(name)
    }
    fn env_value(&self) -> crate::Value {
        self.0.env_value()
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.0.wait_until(task);
    }
    fn timer(&self, ms: u64, task: BoxFuture<'static, ()>) -> Option<Cancel> {
        self.0.timer(ms, task)
    }
    fn io_per_request(&self) -> bool {
        self.0.io_per_request()
    }
    fn now_ms(&self) -> f64 {
        self.0.now_ms()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.0.sleep(ms)
    }
    fn block(&self, quick: &AtomicU32, call: &mut dyn FnMut()) {
        self.0.block(quick, call);
    }
    fn fetch(&self, request: crate::fetch::Request) -> BoxFuture<'static, Result<crate::fetch::Exchange, String>> {
        self.0.fetch(request)
    }
    fn bindings(&self) -> Option<&dyn Bindings> {
        self.0.bindings()
    }
    fn without_visitor(&self) -> Slot {
        Some(Arc::new(Unvisited(self.0.clone())))
    }
}

/// `platform` without its visitor, for work that is for nobody in particular: a copy cached for everyone, a job.
pub(crate) fn unvisited(platform: &Arc<dyn Platform>) -> Arc<dyn Platform> {
    platform.without_visitor().unwrap_or_else(|| Arc::new(Unvisited(platform.clone())))
}

#[cfg(not(target_arch = "wasm32"))]
static PROCESS: std::sync::RwLock<Slot> = std::sync::RwLock::new(None);
#[cfg(target_arch = "wasm32")]
thread_local! {
    static PROCESS: RefCell<Slot> = const { RefCell::new(None) };
}

/// Sets the process's platform: what [`current`] gives outside every request (in `init`, or a task or thread the app
/// starts itself). Its environment, time, timers, `fetch` and bindings are used; what it says of a visitor is left
/// out. A server sets its own when it starts, and a request never replaces it.
pub fn set_current(platform: Arc<dyn Platform>) {
    let platform = Some(unvisited(&platform));
    #[cfg(not(target_arch = "wasm32"))]
    if let Ok(mut process) = PROCESS.write() {
        *process = platform;
    }
    #[cfg(target_arch = "wasm32")]
    PROCESS.with(|process| *process.borrow_mut() = platform);
}

fn process() -> Slot {
    #[cfg(not(target_arch = "wasm32"))]
    {
        PROCESS.read().ok().and_then(|process| process.clone())
    }
    #[cfg(target_arch = "wasm32")]
    {
        PROCESS.with(|process| process.borrow().clone())
    }
}

/// On a host that never called [`set_current`], the process's platform is that of its first request (its visitor left
/// out).
pub(crate) fn adopt(platform: &Arc<dyn Platform>) {
    static FIRST: Once = Once::new();
    FIRST.call_once(|| {
        if process().is_none() {
            set_current(platform.clone());
        }
    });
}

/// The platform of the request (or job, or channel connection) whose code runs now; outside of them, the process's
/// ([`set_current`]).
pub fn current() -> Option<Arc<dyn Platform>> {
    running().or_else(process)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_poll_that_never_ends_leaves_nobody_behind_once_forgotten() {
        let mut platform: Slot = Some(Arc::new(crate::TestPlatform::default()));
        // What a trap leaves on Wasm: the turn began, and nothing ends it.
        std::mem::forget(Turn::new(&mut platform));
        assert!(running().is_some());
        forget_running();
        assert!(running().is_none());
    }
}
