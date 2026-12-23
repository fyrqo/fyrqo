//! Workers KV takes one write (or delete) per second to a key and refuses the others, with "429 Too Many Requests" in
//! the error's message. What must be written comes again a second later; what need not is left out. The TypeScript side
//! is `packages/fyrqo/src/data/pace.ts`.

use crate::defaults as d;

/// Whether a store refused a write because the last one to that key was less than a second ago.
pub(crate) fn too_soon(error: &crate::Error) -> bool {
    error.to_string().split(|c: char| !c.is_alphanumeric()).any(|word| word == "429")
}

/// Runs `write`, and again a second later when it fails for what `soon` calls too soon.
pub(crate) async fn paced<T, E, W>(soon: impl Fn(&E) -> bool, mut write: impl FnMut() -> W) -> Result<T, E>
where
    W: Future<Output = Result<T, E>>,
{
    for _ in 1..d::KV_WRITE_TRIES {
        let done = write().await;
        let platform = crate::platform::current().filter(|_| done.as_ref().is_err_and(&soon));
        let Some(platform) = platform else { return done };
        platform.sleep(d::CACHE_WRITE_INTERVAL).await;
    }
    write().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BoxFuture, Platform, error::other, platform::scope};
    use futures_executor::block_on;
    use std::cell::Cell;
    use std::sync::Arc;

    /// A host whose timers ring at once.
    struct Hurried;

    impl Platform for Hurried {
        fn env(&self, _name: &str) -> Option<String> {
            None
        }
        fn wait_until(&self, _task: BoxFuture<'static, ()>) {}
        fn now_ms(&self) -> f64 {
            0.0
        }
        fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
            assert_eq!(ms, 1000);
            Box::pin(std::future::ready(()))
        }
    }

    /// How often a write is tried that fails with `message` for its first `refused` times, and whether it worked.
    fn tries(message: &str, refused: u32) -> (u32, bool) {
        let tried = Cell::new(0);
        let write = || {
            tried.set(tried.get() + 1);
            std::future::ready(if tried.get() > refused { Ok(()) } else { Err(other(message)) })
        };
        let worked = block_on(scope(Arc::new(Hurried), std::pin::pin!(paced(too_soon, write)))).is_ok();
        (tried.get(), worked)
    }

    #[test]
    fn only_what_came_too_soon_is_written_again_and_three_times_at_most() {
        let refused = "JsError: Error: KV PUT failed: 429 Too Many Requests";
        assert_eq!(tries(refused, 0), (1, true));
        assert_eq!(tries(refused, 2), (3, true));
        assert_eq!(tries(refused, 3), (3, false));
        assert_eq!(tries("KV PUT failed: 500 Internal Server Error (ray 4291)", 1), (1, false));
    }
}
