//! What the server runs: an app with its hooks, its jobs and its channels, or a plain function.

use fyrqo::paths::PageFile;
use fyrqo::{BoxFuture, Platform, Request, Response};
use std::collections::HashMap;
use std::sync::Arc;

/// Reads a variable of the server's `env`, or else of the process.
type ReadEnv<'a> = &'a (dyn Fn(&str) -> Option<String> + Sync);

/// Anything that answers requests: a [`fyrqo::App`], or a plain async function.
pub trait Fetch: Send + Sync + 'static {
    fn fetch(&self, request: Request, platform: Arc<dyn Platform>) -> BoxFuture<'static, Response>;
    /// The same for a request that the server has read: with one line for each header (`http_rules::one_line_each`).
    #[doc(hidden)]
    fn fetch_read(&self, request: Request, platform: Arc<dyn Platform>) -> BoxFuture<'static, Response> {
        self.fetch(request, platform)
    }
    /// Whether the app runs something before it answers requests (`init` in `src/hooks.ts`).
    /// The routes whose requests go straight to them, for a server on `platform`; `None` while the app has none to tell.
    #[doc(hidden)]
    fn straight(&self, _platform: &dyn Platform) -> Option<fyrqo::app::Straight> {
        None
    }
    fn has_init(&self) -> bool {
        false
    }
    /// Runs that once with the server's `env` bindings; every call awaits the same run.
    fn init(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
    /// Whether the app has a `ready` in `src/hooks.ts`, which the readiness check asks.
    fn has_ready(&self) -> bool {
        false
    }
    /// Runs it: an `Err` while the app is not ready, with the reason.
    fn ready(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
    /// Whether this deployment serves the page at `path` (its route lists): a prerendered page it doesn't is no file.
    fn served(&self, _path: &str, _env: ReadEnv<'_>) -> bool {
        true
    }
    /// What the app knows of the prerendered page at `address`, before its file is sent: `None`, and the app answers.
    fn page(&self, _request: &http::request::Parts, address: &str, env: ReadEnv<'_>) -> Option<PageFile> {
        self.served(address, env).then(|| PageFile { path: address.to_string(), ..PageFile::default() })
    }
    /// `onStart` of the app's plugins and hooks (RFC 0031 §5): run before the server accepts connections.
    fn on_start(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
    /// `onStop`, last first: run once the server has stopped accepting.
    fn on_stop(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
    /// The file with the app's JavaScript, which the server runs in Bun beside itself (RFC 0046 §4).
    fn beside(&self) -> Option<&str> {
        None
    }
    /// How many Bun processes run it, when the app says so.
    fn beside_processes(&self) -> Option<usize> {
        None
    }
    /// The program with the app's functions of another language, which the server runs beside itself (RFC 0046).
    fn program(&self) -> Option<&fyrqo::program::Program> {
        None
    }
    /// The app's jobs (`src/jobs`): the server runs them.
    fn jobs(&self) -> Option<Arc<fyrqo::jobs::Jobs>> {
        None
    }
    /// Ends the connections to the app's channels, each with its `leave`: a stop begins with it.
    fn close_channels(&self) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

/// What the app's hooks get as `env`: the server's own over the variables of the process.
fn env_value(env: &HashMap<String, String>) -> fyrqo::Value {
    let own = env.iter().map(|(name, value)| (name.clone(), fyrqo::Value::str(value.as_str())));
    fyrqo::Value::object(fyrqo::platform::process_env().chain(own))
}

impl Fetch for fyrqo::App {
    fn fetch(&self, mut request: Request, platform: Arc<dyn Platform>) -> BoxFuture<'static, Response> {
        fyrqo::http_rules::one_line_each(request.headers_mut());
        self.fetch_read(request, platform)
    }
    fn fetch_read(&self, request: Request, platform: Arc<dyn Platform>) -> BoxFuture<'static, Response> {
        Box::pin(self.clone().fetch_owned(request, platform))
    }
    fn straight(&self, platform: &dyn Platform) -> Option<fyrqo::app::Straight> {
        fyrqo::App::straight(self, platform)
    }
    fn has_init(&self) -> bool {
        fyrqo::App::has_init(self)
    }
    fn init(&self, env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(fyrqo::App::init(self, env_value(env)))
    }
    fn has_ready(&self) -> bool {
        fyrqo::App::has_ready(self)
    }
    fn ready(&self, env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        fyrqo::App::ready(self, env_value(env))
    }
    fn served(&self, path: &str, env: ReadEnv<'_>) -> bool {
        self.served_with(path, env)
    }
    fn page(&self, request: &http::request::Parts, address: &str, env: ReadEnv<'_>) -> Option<PageFile> {
        self.page_file(request, address, env)
    }
    fn on_start(&self, env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(fyrqo::App::start(self, env_value(env)))
    }
    fn on_stop(&self, env: &HashMap<String, String>) -> BoxFuture<'static, ()> {
        let app = self.clone();
        let env = env_value(env);
        Box::pin(async move { app.stop(env).await })
    }
    fn beside(&self) -> Option<&str> {
        fyrqo::App::beside(self)
    }
    fn beside_processes(&self) -> Option<usize> {
        fyrqo::App::beside_processes(self)
    }
    fn program(&self) -> Option<&fyrqo::program::Program> {
        fyrqo::App::program(self)
    }
    fn jobs(&self) -> Option<Arc<fyrqo::jobs::Jobs>> {
        fyrqo::App::jobs(self).cloned()
    }
    fn close_channels(&self) -> BoxFuture<'_, ()> {
        Box::pin(fyrqo::App::close_channels(self))
    }
}

/// Wraps an async function as a [`Fetch`] app.
pub struct FetchFn<F>(pub F);

impl<F, Fut> Fetch for FetchFn<F>
where
    F: Fn(Request, Arc<dyn Platform>) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = Response> + Send + 'static,
{
    fn fetch(&self, request: Request, platform: Arc<dyn Platform>) -> BoxFuture<'static, Response> {
        Box::pin((self.0)(request, platform))
    }
}
