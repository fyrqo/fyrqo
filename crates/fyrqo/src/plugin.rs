//! Plugins (RFC 0031 §1): the Rust half of a plugin the app lists in `plugins`, with the same hooks and lifecycle as
//! the TypeScript `definePlugin()`. A crate makes one with a `#[fyrqo::plugin]` function, which the generated app
//! calls with the plugin's options (`rust.options`, JSON):
//!
//! ```ignore
//! #[fyrqo::plugin]
//! pub fn tenant(options: TenantOptions) -> Tenant { Tenant { header: options.header } }
//! impl fyrqo::Plugin for Tenant {
//!     fn name(&self) -> &str { "tenant" }
//!     fn derive<'a>(&'a self, ctx: &'a Arc<Ctx>) -> BoxFuture<'a, Result<Value>> { … }
//! }
//! ```
//!
//! Order: `derive` and `before` run in the list's order, `after` in reverse; the guards, `src/hooks.ts`, the layouts,
//! routes and methods run inside. They enter after what refuses a request on its headers alone (429, 401, the CSRF
//! 403, 413), so a refused request runs nothing of theirs. A plugin's rule (its key in `rules`) is the most specific
//! level's value, over the four levels of the route rules (config paths, layouts, the route, the method): `Undefined`
//! when no level sets it; `null` turns its `before` and `after` off for that request (its `derive` still runs).

use crate::answers::unless_error;
pub use crate::app::Before;
use crate::app::HandlerFn;
use crate::error::unless_panic;
use crate::jobs::JobFn;
use crate::js::Value;
use crate::{BoxFuture, Ctx, MaybeSend, MaybeSync, Response, Result};
use std::sync::{Arc, Mutex};

/// The app as `on_start` and `on_stop` see it: the host's environment and the app's stores.
pub struct RunningApp {
    /// `{ NAME: value }`: the server's environment bindings.
    pub env: Value,
    pub kv: Arc<dyn crate::data::KvStore>,
    pub db: Option<Arc<dyn crate::data::Database>>,
    pub files: Option<Arc<dyn crate::data::FileStore>>,
    /// The named stores (`data.kvs`, `data.dbs`).
    pub named: Arc<crate::data::Named>,
}

impl RunningApp {
    /// Runs `onStart`, `onStop` or `ready` of `src/hooks.ts`: with `{ env }`, and a context of no request that holds the stores.
    pub(crate) fn run(&self, hook: &JobFn) -> BoxFuture<'static, Result<Value>> {
        let mut ctx = Ctx::detached();
        ctx.kv = Some(self.kv.clone());
        ctx.db.clone_from(&self.db);
        ctx.files.clone_from(&self.files);
        ctx.named = self.named.clone();
        hook(Arc::new(ctx), Value::object([("env", self.env.clone())]))
    }
}

/// A plugin's route: its URL pattern and its handlers by method (`GET` also answers `HEAD`).
pub struct PluginRoute {
    pub pattern: String,
    pub handlers: Vec<(String, HandlerFn)>,
}

/// A plugin on the Rust runtime. Every hook has a default that does nothing, so a plugin writes only its own.
pub trait Plugin: MaybeSend + MaybeSync + 'static {
    /// Its name: its key in `rules`, the same as its TypeScript half's.
    fn name(&self) -> &str;
    /// Values put on `ctx` (`ctx.tenant`): an object, or `Undefined` for none. Runs before its `before`.
    fn derive<'a>(&'a self, _ctx: &'a Arc<Ctx>) -> BoxFuture<'a, Result<Value>> {
        Box::pin(async { Ok(Value::Undefined) })
    }
    /// After routing, before what is inside: go on (`Before::Next`, with `{ locals }` to add), or answer. A plugin with
    /// one may refuse a request, so only this server keeps the copies of the routes it runs for (`revalidate`).
    fn before<'a>(&'a self, _ctx: &'a Arc<Ctx>, _rule: &'a Value) -> BoxFuture<'a, Result<Before>> {
        Box::pin(NoBefore)
    }
    /// On the response, plugins last first: gives back the one to send.
    fn after<'a>(
        &'a self,
        _ctx: &'a Arc<Ctx>,
        _rule: &'a Value,
        response: Response,
    ) -> BoxFuture<'a, Result<Response>> {
        Box::pin(async move { Ok(response) })
    }
    /// Routes it serves.
    fn routes(&self) -> Vec<PluginRoute> {
        Vec::new()
    }
    /// Before the server accepts connections, in the list's order; an `Err` stops the start.
    fn on_start<'a>(&'a self, _app: &'a RunningApp) -> BoxFuture<'a, Result<()>> {
        Box::pin(async { Ok(()) })
    }
    /// After the server stops accepting, in reverse order, within `server.shutdown.timeout`.
    fn on_stop<'a>(&'a self, _app: &'a RunningApp) -> BoxFuture<'a, Result<()>> {
        Box::pin(async { Ok(()) })
    }
}

/// The `before` of a plugin without one. It holds nothing of the request, which its size (0) says: no future that
/// looks at one is that small.
struct NoBefore;

impl Future for NoBefore {
    type Output = Result<Before>;
    fn poll(self: std::pin::Pin<&mut Self>, _cx: &mut std::task::Context<'_>) -> std::task::Poll<Self::Output> {
        std::task::Poll::Ready(Ok(Before::Next(Value::Undefined)))
    }
}

/// Each plugin's rule for a request, in the plugins' order: its key in the request's effective rules (the config's
/// path rules, the layouts, the route, the method), `Undefined` where no level sets it.
#[must_use]
pub fn rule_values(plugins: &[Arc<dyn Plugin>], rules: &crate::spec::RouteRules) -> Vec<Value> {
    plugins.iter().map(|p| rules.plugins.get(p.name()).map_or(Value::Undefined, |v| Value::from(v.clone()))).collect()
}

/// Adds what a plugin's `derive` gave to `ctx`. An answer in its place is thrown; a key the context already has (its
/// own, or another plugin's) is an error, never overwritten.
fn add_derived(ctx: &Ctx, name: &str, given: Value) -> Result<()> {
    let out = crate::answers::data_of(given)?;
    let Value::Object(values) = out else {
        return match out {
            Value::Undefined => Ok(()),
            _ => Err(crate::Error::Other(format!("plugin {name}: `derive` returns an object of values"))),
        };
    };
    let own = ctx.to_value();
    let mut derived = ctx.derived.lock().map_err(|_| crate::Error::Other("ctx poisoned".into()))?;
    for (k, v) in values.iter() {
        if !matches!(own.get(k), Value::Undefined) || CTX_KEYS.contains(&k.as_str()) {
            return Err(crate::Error::Other(format!(
                "plugin {name}: `derive` returned `{k}`, which `ctx` already has"
            )));
        }
        derived.insert(k.clone(), v.clone());
    }
    Ok(())
}

/// The keys of the TypeScript `ctx` that `to_value` doesn't list: a plugin may not take them on either runtime.
const CTX_KEYS: &[&str] = &[
    "request",
    "platform",
    "requestId",
    "audit",
    "nonce",
    "defer",
    "setHeader",
    "kv",
    "db",
    "files",
    "kvs",
    "dbs",
    "jobs",
    "cookies",
    "session",
];

/// Runs each plugin's `derive` alone: for the render `revalidate` shares, which no hook runs for.
pub(crate) async fn derive(plugins: &[Arc<dyn Plugin>], ctx: &Arc<Ctx>) -> Result<()> {
    for plugin in plugins {
        add_derived(ctx, plugin.name(), crate::answers::data_of(plugin.derive(ctx).await?)?)?;
    }
    Ok(())
}

/// What the plugins made of a request.
#[derive(Default)]
pub(crate) struct Entered {
    /// The answer of a `before` that answered.
    pub answer: Option<Response>,
    /// Whether a plugin's `before` ran, which may refuse a request.
    pub asked: bool,
}

/// Runs each plugin's `derive` and `before` in order, adding to the request's `plugins_entered` the plugins whose
/// `after` runs (a throw keeps those entered before it).
pub(crate) async fn enter(plugins: &[Arc<dyn Plugin>], rules: &[Value], ctx: &Arc<Ctx>) -> Result<Entered> {
    let mut asked = false;
    for (i, plugin) in plugins.iter().enumerate() {
        add_derived(ctx, plugin.name(), plugin.derive(ctx).await?)?;
        let rule = rules.get(i).unwrap_or(&Value::Undefined);
        if matches!(rule, Value::Null) {
            continue;
        }
        if let Ok(mut entered) = ctx.plugins_entered.lock() {
            entered.push(i);
        }
        let before = plugin.before(ctx, rule);
        asked |= std::mem::size_of_val(&*before) > 0;
        if let Some(r) = crate::app::before_result(before.await?, ctx).await? {
            return Ok(Entered { answer: Some(r), asked });
        }
    }
    Ok(Entered { answer: None, asked })
}

/// Runs the `after` hooks of the plugins entered, last first.
pub(crate) async fn leave(
    plugins: &[Arc<dyn Plugin>],
    rules: &[Value],
    ctx: &Arc<Ctx>,
    entered: &[usize],
    response: Response,
) -> Result<Response> {
    let mut r = response;
    for &i in entered.iter().rev() {
        if let Some(plugin) = plugins.get(i) {
            r = plugin.after(ctx, rules.get(i).unwrap_or(&Value::Undefined), r).await?;
        }
    }
    Ok(r)
}

/// What starts and stops with the server: the plugins in order, then `onStart` / `onStop` of `src/hooks.ts`.
pub(crate) struct Lifecycle {
    pub plugins: Vec<Arc<dyn Plugin>>,
    pub on_start: Option<JobFn>,
    pub on_stop: Option<JobFn>,
    /// How many plugins have started (and must stop), and whether the hooks' `onStart` ran.
    started: Mutex<(usize, bool)>,
}

impl Lifecycle {
    pub fn new(plugins: Vec<Arc<dyn Plugin>>, on_start: Option<JobFn>, on_stop: Option<JobFn>) -> Self {
        Lifecycle { plugins, on_start, on_stop, started: Mutex::new((0, false)) }
    }

    /// Whether anything starts or stops.
    pub fn any(&self) -> bool {
        !self.plugins.is_empty() || self.on_start.is_some() || self.on_stop.is_some()
    }

    fn set(&self, plugins: usize, hooks: bool) {
        if let Ok(mut s) = self.started.lock() {
            *s = (plugins, hooks);
        }
    }

    /// `on_start` of each plugin, then the hooks'; on a failure, what started stops again, and the error names it.
    pub async fn start(&self, app: &RunningApp) -> std::result::Result<(), String> {
        for (i, plugin) in self.plugins.iter().enumerate() {
            if let Err(e) = unless_panic("it", async { plugin.on_start(app).await }).await {
                self.set(i, false);
                self.stop(app).await;
                return Err(format!("[fyrqo] onStart of plugin {} failed: {e}", plugin.name()));
            }
        }
        self.set(self.plugins.len(), false);
        if let Some(hook) = &self.on_start
            && let Err(e) = unless_panic("it", async { app.run(hook).await }).await.and_then(unless_error)
        {
            self.stop(app).await;
            return Err(format!("[fyrqo] onStart of src/hooks.ts failed: {e}"));
        }
        self.set(self.plugins.len(), true);
        Ok(())
    }

    /// `on_stop` of the hooks, then of the plugins started, last first; each failure is logged, and the rest run.
    pub async fn stop(&self, app: &RunningApp) {
        let (plugins, hooks) = self.started.lock().map(|mut s| std::mem::take(&mut *s)).unwrap_or_default();
        if hooks
            && let Some(hook) = &self.on_stop
            && let Err(e) = unless_panic("it", async { app.run(hook).await }).await.and_then(unless_error)
        {
            eprintln!("[fyrqo] onStop of src/hooks.ts failed: {e}");
        }
        for plugin in self.plugins.iter().take(plugins).rev() {
            if let Err(e) = unless_panic("it", async { plugin.on_stop(app).await }).await {
                eprintln!("[fyrqo] onStop of plugin {} failed: {e}", plugin.name());
            }
        }
    }
}

/// The plugins' routes, added to the app's; a name listed twice or a built-in rule key, or a URL a route already has, is
/// an error.
pub(crate) fn add_routes(
    plugins: &[Arc<dyn Plugin>],
    routes: &mut Vec<crate::Route>,
) -> std::result::Result<(), String> {
    let mut names = std::collections::HashSet::new();
    for plugin in plugins {
        if !names.insert(plugin.name().to_string()) {
            return Err(format!("plugin {} is listed twice in `plugins`", plugin.name()));
        }
        // Its name is its key in `rules`: a built-in key is the route rules' own (RFC 0019 §7).
        if crate::rules::KEYS.contains(&plugin.name()) {
            return Err(format!(
                "plugin {}: its name is a built-in key of `rules`: name the plugin otherwise",
                plugin.name()
            ));
        }
        if crate::builtins::reserved(plugin.name()) {
            return Err(format!("plugin {}: this name belongs to a built-in plugin", plugin.name()));
        }
        for r in plugin.routes() {
            if let Some(taken) = routes.iter().find(|t| t.pattern == r.pattern) {
                return Err(format!("plugin {}: route {} is {}'s already", plugin.name(), r.pattern, taken.id));
            }
            let mut route = crate::Route::new(&r.pattern);
            route.id = format!("{}:{}", plugin.name(), r.pattern);
            let mut endpoint = crate::EndpointModule::default();
            endpoint.handlers.extend(r.handlers);
            route.endpoint = Some(endpoint);
            routes.push(route);
        }
    }
    Ok(())
}
