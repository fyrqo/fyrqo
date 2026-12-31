//! The platform `fyrqo-server` gives apps: what `ctx.platform` is on the native server.

use crate::capacity::Capacity;
use fyrqo::platform::{Place, inherit};
use fyrqo::{BoxFuture, Platform};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::AtomicU32;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

/// The platform `fyrqo-server` gives apps: process env plus `env` bindings, tokio tasks.
pub struct ServerPlatform {
    /// What is the same for all requests of the server.
    pub host: Arc<Host>,
    pub client: Option<String>,
    /// This request's id (`requestId`), when the server makes them.
    pub request_id: Option<String>,
    /// The request's trace, with `telemetry` on.
    pub trace: Option<Arc<fyrqo::trace::TraceContext>>,
    /// What the server wants told of this request (the matched route, the phases).
    pub observe: fyrqo::timing::Observe,
    /// A mutual-TLS connection's verified client certificate (`ctx.tls.peer`).
    pub peer: Option<Arc<fyrqo::spec::TlsPeer>>,
    /// Cancelled when the visitor of a request that goes on without them has left (`ctx.request.signal`).
    pub gone: Option<CancellationToken>,
}

/// The server's side of [`ServerPlatform`].
#[derive(Clone)]
pub struct Host {
    pub env: Arc<HashMap<String, String>>,
    pub tasks: TaskTracker,
    /// The process's HTTP client, behind `fetch` in compiled TS (RFC 0025): one for every request.
    pub outbound: Arc<crate::outbound::Client>,
    /// Whether the server writes its log as JSON.
    pub json_log: bool,
    /// The JavaScript that runs beside the app, when it has some.
    pub(crate) beside: Option<Arc<crate::beside::Beside>>,
    /// The program with the app's functions of another language.
    pub(crate) program: Option<Arc<crate::beside::Turns>>,
    /// The threads for work that holds one.
    pub(crate) apart: Arc<crate::apart::Apart>,
    /// What lets requests in.
    pub(crate) capacity: Option<Arc<Capacity>>,
    /// What `env` says of the routes to serve, once a request has asked.
    pub(crate) routes: Arc<std::sync::OnceLock<Option<Arc<fyrqo::spec::RouteLists>>>>,
}

impl Host {
    pub fn new(env: Arc<HashMap<String, String>>, tasks: TaskTracker, outbound: Arc<crate::outbound::Client>) -> Host {
        Host {
            env,
            tasks,
            outbound,
            json_log: false,
            beside: None,
            program: None,
            apart: Arc::default(),
            capacity: None,
            routes: Arc::default(),
        }
    }
}

impl ServerPlatform {
    /// The same for an app that does not serve the route at `path`.
    pub(crate) fn without(&self, path: &str) -> ServerPlatform {
        let mut env = HashMap::clone(&self.host.env);
        env.insert(fyrqo::defaults::ENV_ROUTES_EXCLUDE.to_string(), path.to_string());
        ServerPlatform::of(Arc::new(Host { env: Arc::new(env), routes: Arc::default(), ..Host::clone(&self.host) }))
    }

    /// A platform for work outside a request (`init`, prerendering): the server's `env`, no client address or ids.
    pub fn background(
        env: Arc<HashMap<String, String>>,
        tasks: TaskTracker,
        outbound: Arc<crate::outbound::Client>,
    ) -> Self {
        ServerPlatform::of(Arc::new(Host::new(env, tasks, outbound)))
    }

    /// [`ServerPlatform::background`] on `host`.
    pub fn of(host: Arc<Host>) -> Self {
        ServerPlatform {
            host,
            client: None,
            request_id: None,
            trace: None,
            observe: fyrqo::timing::Observe::default(),
            peer: None,
            gone: None,
        }
    }
}

impl Platform for ServerPlatform {
    fn json_log(&self) -> bool {
        self.host.json_log
    }
    fn env(&self, name: &str) -> Option<String> {
        self.host.env.get(name).cloned().or_else(|| std::env::var(name).ok())
    }
    fn deployed_routes(&self) -> Option<Arc<fyrqo::spec::RouteLists>> {
        let read = || fyrqo::paths::deployed(&|name| self.env(name)).map(Arc::new);
        self.host.routes.get_or_init(read).clone()
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.host.tasks.spawn(inherit(task));
    }
    fn now_ms(&self) -> f64 {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
        // Under `fyrqo/test`, the app's time is the test's: its `clock` moves both.
        #[cfg(feature = "test")]
        let now = now + crate::test_hooks::offset();
        now
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(tokio::time::sleep(std::time::Duration::from_millis(ms)))
    }
    fn block(&self, quick: &AtomicU32, call: &mut dyn FnMut()) {
        crate::lookout::block(quick, call);
    }
    fn compute(&self, usual: &AtomicU32, longest: &mut u32, call: &mut dyn FnMut() -> bool) {
        self.host.apart.compute(usual, longest, call);
    }
    fn place(&self, usual: &AtomicU32) -> Option<BoxFuture<'static, Place>> {
        crate::lookout::computes(usual).then(|| {
            let (aside, place) = (self.host.capacity.as_ref().map(Capacity::aside), self.host.apart.place(usual));
            Box::pin(async move { Box::new((aside, place.await)) as Place }) as BoxFuture<'static, Place>
        })
    }
    fn fetch(&self, request: fyrqo::fetch::Request) -> BoxFuture<'static, Result<fyrqo::fetch::Exchange, String>> {
        self.host.outbound.send(request)
    }
    fn fetch_public(
        &self,
        request: fyrqo::fetch::Request,
    ) -> BoxFuture<'static, Result<fyrqo::fetch::Exchange, String>> {
        self.host.outbound.send_public(request)
    }
    fn beside(&self, id: &'static str, request: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        match &self.host.beside {
            Some(beside) => beside.call(id, request),
            None => fyrqo::beside::none(id),
        }
    }
    fn beside_route(
        &self,
        id: &'static str,
        request: Vec<u8>,
    ) -> BoxFuture<'static, fyrqo::Result<fyrqo::beside::Line>> {
        match &self.host.beside {
            Some(beside) => beside.route(id, request),
            None => fyrqo::beside::no_route(),
        }
    }
    fn program(
        &self,
        function: fyrqo::program::Function,
        request: Vec<u8>,
    ) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        match &self.host.program {
            Some(program) => program.call(function, request),
            None => Box::pin(async move { Err(fyrqo::program::no_program(&function)) }),
        }
    }
    fn apart(&self, most: Option<usize>, work: Box<dyn FnOnce() + Send>) -> BoxFuture<'static, ()> {
        let apart = self.host.apart.clone();
        Box::pin(async move { apart.run(most, work).await })
    }
    fn timer(&self, ms: u64, task: BoxFuture<'static, ()>) -> Option<fyrqo::platform::Cancel> {
        // Detached, not in `tasks`: a shutdown doesn't wait for the next refresh, it ends with the runtime.
        let task = inherit(task);
        let handle = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
            task.await;
        });
        Some(Box::new(move || handle.abort()))
    }
    fn gone(&self) -> BoxFuture<'static, ()> {
        match &self.gone {
            Some(gone) => Box::pin(gone.clone().cancelled_owned()),
            None => Box::pin(futures_util::future::pending()),
        }
    }
    fn client_address(&self) -> Option<String> {
        self.client.clone()
    }
    fn request_id(&self) -> Option<String> {
        self.request_id.clone()
    }
    fn tls_peer(&self) -> Option<Arc<fyrqo::spec::TlsPeer>> {
        self.peer.clone()
    }
    fn trace_id(&self) -> Option<String> {
        self.trace.as_ref().map(|trace| trace.trace_id.clone())
    }
    fn trace(&self) -> Option<Arc<fyrqo::trace::TraceContext>> {
        self.trace.clone()
    }
    fn can_upgrade(&self) -> bool {
        true
    }
    fn observe(&self) -> fyrqo::timing::Observe {
        self.observe
    }
}
