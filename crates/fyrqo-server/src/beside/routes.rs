//! Calls of a whole route: many frames each way (`fyrqo::beside::endpoint` and `load` say what is in them).

use super::{Beside, Calls, Frame, Line, away};
use fyrqo::BoxFuture;
use fyrqo::beside::{Carrier, Feed, Frames};
use std::collections::HashMap;
use std::sync::{Arc, PoisonError};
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
    fn begin(&mut self) -> (u32, Frames) {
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
}

impl Carrier for Way {
    fn send(&self, payload: Vec<u8>) -> BoxFuture<'static, ()> {
        let (call, frames) = (self.call, self.frames.clone());
        Box::pin(async move {
            // It fails when the process has ended, which the call hears of from its frames.
            let _ = frames.send(Frame { call, payload }).await;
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
    pub fn route(&self, payload: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<fyrqo::beside::Line>> {
        let line = self.line.read().unwrap_or_else(PoisonError::into_inner).clone();
        Box::pin(async move {
            let Line { frames, calls } = line.ok_or_else(away)?;
            let place = frames.reserve().await.map_err(|_| away())?;
            let (call, answers) = {
                let mut open = calls.open();
                if open.over {
                    return Err(away());
                }
                open.routes.begin()
            };
            place.send(Frame { call, payload });
            let to = Arc::new(Way { call, calls, frames: frames.clone() });
            Ok(fyrqo::beside::Line { to, frames: answers })
        })
    }
}
