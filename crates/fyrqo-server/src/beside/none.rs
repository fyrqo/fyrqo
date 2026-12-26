//! In place of `beside` where there are no Unix sockets, and without its feature: an app with JavaScript beside it does
//! not start.

use fyrqo::BoxFuture;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;

pub(crate) enum Beside {
    None,
}

#[cfg(unix)]
const NOT_HERE: &str = "[fyrqo] Some code of this app is JavaScript, and this server was built without the feature `beside`. `fyrqo build` turns it on.";
#[cfg(not(unix))]
const NOT_HERE: &str = "[fyrqo] Some code of this app is JavaScript, which runs in Bun beside the server on Linux and macOS only. Run the app there, or set `backend.runtime` to `ts`.";

impl Beside {
    pub fn new(_file: &str, _bun: Option<String>, _pause: Duration, _processes: usize) -> Arc<Beside> {
        Arc::new(Beside::None)
    }
    pub async fn start(self: &Arc<Self>) -> Result<(), String> {
        Err(NOT_HERE.into())
    }
    pub fn runs(&self) -> bool {
        false
    }
    pub fn call(self: &Arc<Self>, _id: &'static str, _payload: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        Box::pin(async { Err(fyrqo::error::other(NOT_HERE)) })
    }
    pub fn route(self: &Arc<Self>, _payload: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<fyrqo::beside::Line>> {
        Box::pin(async { Err(fyrqo::error::other(NOT_HERE)) })
    }
    pub async fn stop(&self, _deadline: Instant) {}
}
