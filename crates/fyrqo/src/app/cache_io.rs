//! Reads and writes of the response cache's store, like `server/cache-io.ts`. A cache is a help, never a condition: a
//! store that does not answer in time costs a render and one line in the log, never the visitor's answer. Nobody waits
//! for a write.

use super::cached::Cached;
use super::{Inner, race};
use crate::cache::{CacheEntry, Indexes, Writing, locked};
use crate::defaults as d;
use crate::{BoxFuture, Ctx};
use futures_util::future::poll_immediate;
use std::sync::Arc;
use std::sync::atomic::Ordering::Relaxed;

#[allow(clippy::cast_precision_loss)]
const INTERVAL: f64 = d::CACHE_WRITE_INTERVAL as f64;
/// How long the work on one write can take (ms): its turn, the write, and a delete after it.
#[allow(clippy::cast_precision_loss)]
const WORK: f64 = (d::CACHE_WRITE_INTERVAL + 2 * d::CACHE_WRITE_TIMEOUT) as f64;
#[allow(clippy::cast_precision_loss)]
const TTL_MAX: f64 = d::CACHE_TTL_MAX as f64;

/// What the cache asks of its store.
#[derive(Clone, Copy)]
enum Ask {
    Read,
    Write,
}

impl Inner {
    /// The stored copy: this instance's own while it is on its way into the store, else the store's.
    pub(super) async fn stored(&self, c: &Cached) -> Option<CacheEntry> {
        if let Some(own) = self.own(c) {
            return own;
        }
        let mut get = self.store.get(&c.key);
        // In memory it is there at once.
        if let Some(found) = poll_immediate(&mut get).await {
            return found;
        }
        let found = self.in_time(Ask::Read, get, &c.ctx).await.flatten();
        // One made while the store was reading is newer than what it found.
        let found = self.own(c).unwrap_or(found)?;
        // Another server's copy is newer than the build's too.
        if let Some(path) = c.built() {
            locked(&self.index).seed.remove(path.as_ref());
        }
        Some(found)
    }

    /// The copy on its way into the store: `Some(None)` once an invalidation dropped it.
    fn own(&self, c: &Cached) -> Option<Option<CacheEntry>> {
        if self.writing.load(Relaxed) == 0 {
            return None;
        }
        let index = locked(&self.index);
        index.writes.get(&c.key).filter(|w| c.ctx.platform.now_ms() < w.until).map(|w| w.entry.clone())
    }

    /// Stores the copy render `id` made, behind the answer; `false` when an invalidation came while it rendered.
    pub(super) async fn write(self: &Arc<Self>, c: &Cached, id: u64, entry: &CacheEntry) -> bool {
        let (key, now) = (c.key.as_str(), c.ctx.platform.now_ms());
        // Kept while it can still be served: fresh, then stale while it regenerates.
        let ttl = c.rule.fresh + c.rule.stale;
        let begins = {
            // In one step, so that an invalidation either took the render out before it or finds its copy here.
            let renders = locked(&self.regenerating);
            if renders.get(key).is_none_or(|render| id < render.since) {
                return false;
            }
            let mut index = locked(&self.index);
            if let Some(path) = c.built() {
                index.seed.remove(path.as_ref());
            }
            // Those whose host ended the work before it was done.
            index.writes.retain(|_, w| now < w.until);
            let waiting = index.writes.len();
            let copy = Some(entry.clone());
            let begins = match index.writes.get_mut(key) {
                // The work on the copy before it goes on with this one.
                Some(w) => {
                    (w.entry, w.id, w.ttl) = (copy, id, ttl);
                    false
                }
                None if waiting <= self.max_entries => {
                    let writing = Writing { entry: copy, id, ttl, dropped: false, until: now + WORK };
                    index.writes.insert(key.to_string(), writing);
                    true
                }
                // As many copies as the cache may hold wait for a slow store: this one is not kept.
                None => false,
            };
            self.writing.store(index.writes.len(), Relaxed);
            begins
        };
        if begins {
            self.begin_writing(c).await;
        }
        true
    }

    /// Takes a copy out of the store, behind the answers: from here on this instance does not serve it any more.
    /// `id`: the render that found the page gone.
    pub(super) async fn drop_copy(self: &Arc<Self>, c: &Cached, id: u64) {
        let begins = {
            let mut index = locked(&self.index);
            if let Some(path) = c.built() {
                index.seed.remove(path.as_ref());
            }
            // The work on the copy before it goes on with this.
            let begins = !index.writes.contains_key(&c.key);
            let until = c.ctx.platform.now_ms() + WORK;
            index.writes.insert(c.key.clone(), Writing { entry: None, id, ttl: 0.0, dropped: true, until });
            self.writing.store(index.writes.len(), Relaxed);
            begins
        };
        if begins {
            self.begin_writing(c).await;
        }
    }

    /// The work of `write_copies` behind the answer. In memory it is done at once.
    async fn begin_writing(self: &Arc<Self>, c: &Cached) {
        let mut work: BoxFuture<'static, ()> = Box::pin(self.clone().write_copies(c.key.clone(), c.ctx.clone()));
        if poll_immediate(&mut work).await.is_none() {
            c.ctx.platform.wait_until(work);
        }
    }

    /// Gives the store the newest copy of `key`, one a second, until there is no newer one.
    async fn write_copies(self: Arc<Self>, key: String, ctx: Arc<Ctx>) {
        loop {
            let last = locked(&self.index).written.get(&key).copied();
            if let Some(rest) = last.map(|at| at + INTERVAL - ctx.platform.now_ms()).filter(|rest| *rest > 0.0) {
                // Never more than its second, also when the clock was set back.
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                ctx.platform.sleep(rest.min(INTERVAL).ceil() as u64).await;
            }
            let now = ctx.platform.now_ms();
            let Some(next) = self.next_copy(&key, now) else { return };
            let Some((id, entry, ttl)) = next else {
                // Dropped before the store got it: an older one may be there.
                race(self.store.delete(&key), ctx.platform.sleep(d::CACHE_WRITE_TIMEOUT)).await;
                continue;
            };
            let mut set = self.store.set_with_ttl(&key, entry, ttl.min(TTL_MAX));
            if poll_immediate(&mut set).await.is_none() {
                {
                    let written = &mut locked(&self.index).written;
                    written.retain(|_, at| now - *at < INTERVAL);
                    written.insert(key.clone(), now);
                }
                self.in_time(Ask::Write, set, &ctx).await;
            }
            match self.after_write(&key, id) {
                None => return,
                // Dropped while the store was writing: it does not come back.
                Some(true) => {
                    race(self.store.delete(&key), ctx.platform.sleep(d::CACHE_WRITE_TIMEOUT)).await;
                }
                Some(false) => {}
            }
        }
    }

    /// The copy of `key` to write now, with its render and its seconds: `Some(None)` when it was dropped, so that the
    /// store has none to keep; `None` when there is nothing left to do.
    fn next_copy(&self, key: &str, now: f64) -> Option<Option<(u64, CacheEntry, f64)>> {
        let mut index = locked(&self.index);
        let w = index.writes.get_mut(key)?;
        w.until = now + WORK;
        let dropped = std::mem::take(&mut w.dropped);
        let next = w.entry.clone().map(|entry| (w.id, entry, w.ttl));
        if next.is_none() && !dropped {
            self.written(&mut index, key);
            return None;
        }
        Some(next)
    }

    /// After the write of render `id`'s copy: `None` when that was the last, else whether it was dropped meanwhile.
    fn after_write(&self, key: &str, id: u64) -> Option<bool> {
        let mut index = locked(&self.index);
        let w = index.writes.get_mut(key)?;
        if w.id == id && !w.dropped {
            self.written(&mut index, key);
            return None;
        }
        Some(std::mem::take(&mut w.dropped))
    }

    /// The store is done with `key`: it is asked from here on.
    fn written(&self, index: &mut Indexes, key: &str) {
        index.writes.remove(key);
        self.writing.store(index.writes.len(), Relaxed);
    }

    /// What the store answers, or `None` when it takes too long: reported once, until it works again.
    async fn in_time<T>(&self, ask: Ask, answer: BoxFuture<'_, T>, ctx: &Arc<Ctx>) -> Option<T> {
        let (call, does, limit) = match ask {
            Ask::Read => ("get", "read", d::CACHE_READ_TIMEOUT),
            Ask::Write => ("set", "write", d::CACHE_WRITE_TIMEOUT),
        };
        let out = race(answer, ctx.platform.sleep(limit)).await;
        let failing = &self.failing[ask as usize];
        if out.is_some() {
            failing.store(false, Relaxed);
        } else if !failing.swap(true, Relaxed) {
            let label =
                format!("cache.store failed to {does}, so pages are rendered for each request until it works again");
            self.report(&format!("`{call}` took more than {limit} ms"), ctx, "regenerate", 200, &label);
        }
        out
    }
}
