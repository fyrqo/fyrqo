//! In place of `beside` where there are no Unix sockets, and without its feature: an app with a program beside it does not
//! start.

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
    pub fn new(
        _file: &str,
        _bun: Option<String>,
        _pause: Duration,
        _processes: (usize, usize),
        _apart: usize,
        _shares: [String; 2],
    ) -> Arc<Beside> {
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
    pub fn route(
        self: &Arc<Self>,
        _id: &'static str,
        _payload: Vec<u8>,
    ) -> BoxFuture<'static, fyrqo::Result<fyrqo::beside::Line>> {
        Box::pin(async { Err(fyrqo::error::other(NOT_HERE)) })
    }
    pub async fn stop(&self, _deadline: Instant) {}
}

/// A program with functions of another language.
pub(crate) enum Turns {
    None,
}

#[cfg(unix)]
const NO_PROGRAM: &str = "[fyrqo] This app calls functions in a program beside the server, and this server was built without the feature `beside`. `fyrqo build` turns it on.";
#[cfg(not(unix))]
const NO_PROGRAM: &str = "[fyrqo] This app calls functions in a program beside the server, which runs on Linux only.";

impl Turns {
    pub fn new(_program: &fyrqo::program::Program, _processes: usize) -> Arc<Turns> {
        Arc::new(Turns::None)
    }
    pub async fn start(self: &Arc<Self>) -> Result<(), String> {
        Err(NO_PROGRAM.into())
    }
    pub fn call(
        self: &Arc<Self>,
        _function: fyrqo::program::Function,
        _payload: Vec<u8>,
    ) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        Box::pin(async { Err(fyrqo::error::other(NO_PROGRAM)) })
    }
    pub async fn stop(&self, _deadline: Instant) {}
}

/// A server in Duoryn in front of this one.
pub(crate) mod front {
    use crate::listen::Address;
    use crate::options::ServeOptions;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use tokio::time::Instant;

    pub(crate) enum Front {}

    impl Front {
        pub fn new(_file: PathBuf, _address: Address, _options: &ServeOptions) -> std::io::Result<Arc<Front>> {
            Err(std::io::Error::other(
                "[fyrqo] This build has a server in Duoryn in front, and this one was built without the feature `beside`. `fyrqo build` turns it on.",
            ))
        }
        pub fn folder(&self) -> &Path {
            match *self {}
        }
        #[cfg(feature = "compression")]
        pub fn copies(&self) -> PathBuf {
            match *self {}
        }
        pub fn socket(&self) -> Address {
            match *self {}
        }
        pub fn port(&self) -> Option<u16> {
            match *self {}
        }
        pub async fn start(self: &Arc<Self>, _spans: Option<Arc<crate::otlp::Exporter>>) -> Result<(), String> {
            match **self {}
        }
        pub async fn stop(&self, _deadline: Instant) {
            match *self {}
        }
    }

    pub(crate) async fn counts(_folder: &Path) -> crate::metrics::Counts {
        crate::metrics::Counts::default()
    }

    pub(crate) fn public_address(list: &[Address], _tls: bool, _proxied: bool) -> Result<Address, String> {
        list.first().cloned().ok_or_else(String::new)
    }

    pub(crate) fn program(dist: &Path) -> Option<PathBuf> {
        Some(dist.join("server").join(fyrqo::defaults::DUORYN_FRONT)).filter(|file| file.exists())
    }
}
