//! What waits to be sent to a client. While that is much, the client's own next message waits too, so its calls never
//! fill the queue, however many it sends at once. The TypeScript side is `packages/fyrqo/src/realtime/way.ts`.

use futures_util::task::AtomicWaker;
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::task::{Context, Poll};

/// The bytes that wait for a client whose host says when some have gone. For the others it stays at zero.
pub(super) struct Outgoing {
    bytes: AtomicUsize,
    /// How many may wait when the client's next message gets its turn.
    most: usize,
    /// The work on the client's messages.
    work: AtomicWaker,
}

impl Outgoing {
    pub fn new(most: usize) -> Self {
        Outgoing { bytes: AtomicUsize::new(0), most, work: AtomicWaker::new() }
    }

    pub fn bytes(&self) -> usize {
        self.bytes.load(SeqCst)
    }

    pub fn add(&self, bytes: usize) {
        self.bytes.fetch_add(bytes, SeqCst);
    }

    /// So many have gone.
    pub fn release(&self, bytes: usize) {
        let mut before = self.bytes();
        let mut left = before.saturating_sub(bytes);
        while let Err(now) = self.bytes.compare_exchange_weak(before, left, SeqCst, SeqCst) {
            before = now;
            left = before.saturating_sub(bytes);
        }
        if left <= self.most {
            self.work.wake();
        }
    }

    /// The client takes nothing from here on, so nothing waits for that.
    pub fn end(&self) {
        self.bytes.store(0, SeqCst);
        self.work.wake();
    }

    /// Ready when there is room for an answer to the client's next message.
    pub fn poll_room(&self, cx: &mut Context<'_>) -> Poll<()> {
        if self.bytes() > self.most {
            self.work.register(cx.waker());
            if self.bytes() > self.most {
                return Poll::Pending;
            }
        }
        Poll::Ready(())
    }
}
