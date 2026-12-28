//! # Fyrqo Server for Rust
//!
//! Runs a [`fyrqo::App`] — or any fetch-style handler — natively on hyper and tokio, with the
//! same features, options and defaults as `@fyrqo/serve` on Bun, Node and Deno: static files
//! (ranges, ETag/304), brotli/gzip, body limits and timeouts, `trustProxy`, request ids, a
//! health endpoint, access logs, graceful shutdown, a CPU reserve with a bounded queue (RFC 0026), and
//! `--port`/`--host`/`--include`/`--workers` flags.
//!
//! ```no_run
//! # async fn run(app: fyrqo::App) -> std::io::Result<()> {
//! let running = fyrqo_server::serve(std::sync::Arc::new(app), Default::default(), std::env::args().skip(1).collect()).await?;
//! println!("listening on {}", running.url());
//! running.wait().await;
//! # Ok(()) }
//! ```

// Every line this crate prints goes through `fyrqo::log`: one that can't be written is lost and counted, where the
// standard macros of these names panic.
macro_rules! println {
    ($($line:tt)*) => { fyrqo::log::out(format_args!($($line)*)) };
}
macro_rules! eprintln {
    ($($line:tt)*) => { fyrqo::log::err(format_args!($($line)*)) };
}

mod apart;
pub mod args;
#[cfg(all(unix, feature = "beside"))]
mod beside;
#[cfg(not(all(unix, feature = "beside")))]
#[path = "beside/none.rs"]
mod beside;
pub mod capacity;
mod clocks;
#[cfg(feature = "compression")]
pub mod compress;
mod connections;
pub mod deployment;
pub mod file_store;
pub mod files;
#[cfg(feature = "tls")]
pub mod h3;
mod header_timer;
pub mod host;
mod http2;
mod idle;
pub mod jobs;
mod line;
pub mod listen;
pub mod listeners;
mod lookout;
pub mod metrics;
pub mod observe;
mod open_files;
pub mod options;
pub mod otlp;
pub mod outbound;
#[cfg(feature = "fetch")]
mod outbound_body;
#[cfg(feature = "fetch")]
mod outbound_names;
mod places;
pub mod platform;
pub mod profile;
pub mod proxy;
pub mod proxy_protocol;
mod rarely;
pub mod server;
pub mod service;
mod signals;
pub mod spec;
#[cfg(feature = "sqlite")]
pub mod sqlite;
pub mod start;
#[cfg(feature = "test")]
pub mod test_hooks;
#[cfg(feature = "tls")]
pub mod tls;
mod visitor;
pub mod x509;

/// With `memory-profile` (`server.profile: { heap: true }`), every allocation goes through dhat, which counts it by
/// where it was made. Never in a build without it.
#[cfg(feature = "memory-profile")]
#[global_allocator]
static ALLOC: dhat::Alloc = dhat::Alloc;
pub mod trace;
mod turns;
#[cfg(feature = "webrtc")]
pub mod webrtc;
pub mod webtransport;
mod ws;

pub use host::{Running, serve};
pub use options::ServeOptions;
pub use server::{Fetch, FetchFn, LogEntry, Server, ServerPlatform};
pub use service::FetchService;
pub use start::{exit_code, start};

/// Runs `app` until a shutdown signal: reads `server.json` options if given and the process
/// arguments. The usual `main` of a Fyrqo Rust app, with [`exit_code`].
pub fn run(app: impl Fetch, options: ServeOptions) -> std::io::Result<()> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    // `workers` threads (RFC 0026): known before the runtime starts.
    let rt = capacity::runtime(&options, &argv)?;
    rt.block_on(async move {
        serve(std::sync::Arc::new(app), options, argv).await?.run().await;
        Ok(())
    })
}
