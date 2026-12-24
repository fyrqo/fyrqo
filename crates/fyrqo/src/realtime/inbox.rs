//! What a client sent and no handler has taken yet, in its order. The TypeScript side is `Session` in
//! `packages/fyrqo/src/realtime/server.ts`.

use crate::BoxFuture;
use crate::cache::locked;
use crate::defaults::REALTIME_MESSAGE_COST;
use futures_util::future::{FutureExt, Shared};
use futures_util::task::AtomicWaker;
use std::collections::VecDeque;
use std::sync::Mutex;
use std::task::{Context, Poll, ready};

/// The work on what waits. Everyone who waits for it does it, so it goes on when one of them is dropped.
pub(super) type Work = Shared<BoxFuture<'static, ()>>;

#[derive(Default)]
struct Waiting {
    /// Oldest first, each with the size that was allowed when it came.
    texts: VecDeque<(String, usize)>,
    /// How much of the limit they take.
    size: usize,
    /// There from the first message until none waits and none is worked on.
    work: Option<Work>,
}

/// The messages of one connection.
pub(super) struct Inbox {
    limit: usize,
    waiting: Mutex<Waiting>,
    /// The host's task that would read on.
    reader: AtomicWaker,
}

/// How much of the limit a message takes.
fn cost(text: &str) -> usize {
    text.len().saturating_add(usize::try_from(REALTIME_MESSAGE_COST).unwrap_or(0))
}

impl Inbox {
    pub fn new(limit: usize) -> Self {
        Inbox { limit, waiting: Mutex::default(), reader: AtomicWaker::new() }
    }

    /// Whether these may wait for the handler that runs. What waits is limited as what is sent is, or a client could
    /// fill the memory; a message on its own always may.
    pub fn takes(&self, texts: &[&str]) -> bool {
        let waiting = locked(&self.waiting);
        let more = texts.iter().fold(waiting.size, |sum, text| sum.saturating_add(cost(text)));
        more <= self.limit || (texts.len() == 1 && waiting.texts.is_empty())
    }

    /// More waits than may.
    pub fn full(&self) -> bool {
        locked(&self.waiting).size > self.limit
    }

    /// Ready when less waits: for a host that reads the next message only then.
    pub fn poll_room(&self, cx: &mut Context<'_>) -> Poll<()> {
        if self.full() {
            self.reader.register(cx.waker());
            if self.full() {
                return Poll::Pending;
            }
        }
        Poll::Ready(())
    }

    /// A message takes its place. The work that comes to it, and whether that is new: made by `begin`, for none ran.
    pub fn push(&self, text: &str, max: usize, begin: impl FnOnce() -> BoxFuture<'static, ()>) -> (Work, bool) {
        let mut waiting = locked(&self.waiting);
        waiting.size += cost(text);
        waiting.texts.push_back((text.to_string(), max));
        let new = waiting.work.is_none();
        (waiting.work.get_or_insert_with(|| begin().shared()).clone(), new)
    }

    /// The next message, for the work, when there is `room` for its answer. `None`: that is over, and a message that
    /// comes now begins another.
    pub fn poll_next(&self, room: impl FnOnce() -> Poll<()>) -> Poll<Option<(String, usize)>> {
        let next = {
            let mut waiting = locked(&self.waiting);
            if !waiting.texts.is_empty() {
                ready!(room());
            }
            let next = waiting.texts.pop_front();
            match &next {
                Some((text, _)) => waiting.size -= cost(text),
                None => waiting.work = None,
            }
            next
        };
        self.reader.wake();
        Poll::Ready(next)
    }

    /// The work, and how many messages wait behind the one it is at.
    pub fn work(&self) -> Option<(Work, usize)> {
        let waiting = locked(&self.waiting);
        waiting.work.clone().map(|work| (work, waiting.texts.len()))
    }

    /// Lets go of all that waits. The handler that runs goes on.
    pub fn clear(&self) {
        let mut waiting = locked(&self.waiting);
        waiting.texts.clear();
        waiting.size = 0;
    }

    /// The same as [`Inbox::work`], and lets go of both.
    pub fn give_up(&self) -> Option<(Work, usize)> {
        let waiting = std::mem::take(&mut *locked(&self.waiting));
        waiting.work.map(|work| (work, waiting.texts.len()))
    }
}
