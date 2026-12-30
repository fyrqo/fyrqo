//! Calls of a whole route: many frames each way (`fyrqo::beside::endpoint` and `load` say what is in them).

use super::Beside;
use super::runner::{AtWork, Calls, Frame};
use fyrqo::BoxFuture;
use fyrqo::beside::{Carrier, Feed, Frames};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::mpsc;

/// The bit that the number of a route's call has.
pub(super) const ROUTE: u32 = 1 << 31;

/// Where the frames of the calls at work go.
#[derive(Default)]
pub(super) struct Open {
    last: u32,
    frames: HashMap<u32, Feed>,
}

impl Open {
    pub(super) fn begin(&mut self) -> (u32, Frames) {
        let mut call = self.last.wrapping_add(1) | ROUTE;
        while self.frames.contains_key(&call) {
            call = call.wrapping_add(1) | ROUTE;
        }
        self.last = call;
        let (feed, frames) = Feed::new();
        self.frames.insert(call, feed);
        (call, frames)
    }

    pub(super) fn frame(&mut self, call: u32, payload: Vec<u8>) {
        if let Some(feed) = self.frames.get(&call) {
            feed.frame(payload);
        }
    }

    /// The process has ended, and with it every call.
    pub(super) fn end(&mut self) {
        self.frames.clear();
    }
}

/// The way to the JavaScript for one call. The number is free again when the last user of this lets go.
struct Way {
    call: u32,
    calls: Arc<Calls>,
    frames: mpsc::Sender<Frame>,
    _at_work: AtWork,
}

impl Carrier for Way {
    fn send(&self, payload: Vec<u8>) -> BoxFuture<'static, ()> {
        let (call, frames) = (self.call, self.frames.clone());
        Box::pin(async move {
            // It fails when the process has ended, which the call hears of from its frames.
            let _ = frames.send(Frame { call, payload: payload.into() }).await;
        })
    }
}

impl Drop for Way {
    fn drop(&mut self) {
        self.calls.open().routes.frames.remove(&self.call);
    }
}

impl Beside {
    /// Begins the call of a route with its first frame. It is never sent twice.
    pub fn route(
        self: &Arc<Self>,
        id: &'static str,
        payload: Vec<u8>,
    ) -> BoxFuture<'static, fyrqo::Result<fyrqo::beside::Line>> {
        let beside = self.clone();
        Box::pin(async move {
            loop {
                let (line, at_work, trial) = beside.line(id)?;
                let Some(place) = line.place(trial).await else { continue };
                let Some((call, frames)) = line.calls.open().begin_route() else { continue };
                place.send(Frame { call, payload: payload.into() });
                let to = Way { call, calls: line.calls.clone(), frames: line.frames.clone(), _at_work: at_work };
                return Ok(fyrqo::beside::Line { to: Arc::new(to), frames });
            }
        })
    }
}
