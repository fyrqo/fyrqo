//! Rust endpoints (`#[fyrqo::api]`) with the request they answer (RFC 0045 §8). The Rust server hands a function the
//! request's own context. Behind the TypeScript server the request comes as JSON, and what the function did to it (a
//! header, a cookie, the session, `ctx.locals`, an audit event) goes back, where `packages/fyrqo/src/server/
//! rust-endpoint.ts` does it to the real one. What cannot cross is an error that says so, never an empty value.

use crate::error::unless_panic;
use crate::hook_bridge::{ctx_from_json, header_pairs, thrown_json};
use crate::js::{Object, Value, arguments};
use crate::platform::{Bindings, Cancel, scope};
use crate::response::{Buffered, header_value, latin1};
use crate::{BoxFuture, Ctx, Error, Platform, Response, Result};
use http::header::SET_COOKIE;
use serde_json::{Map, Value as Json, json};
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex, PoisonError};

/// The wrapper `#[fyrqo::api]` adds to a function: its context, and its arguments as JSON.
pub type Endpoint = for<'a> fn(&'a Ctx, Vec<Json>) -> BoxFuture<'a, Result<Json>>;

/// What the wrapper makes of a text that says what went wrong: a 500, and a line in the log.
pub fn text(message: String) -> Error {
    Error::Other(message)
}

/// The `Err` of an endpoint.
pub struct Failed<E>(pub E);

impl Failed<Error> {
    /// It is an answer (`error()`, `redirect()`) or knows how it is told: it stays what it is.
    ///
    /// # Errors
    /// Never: the type is the one of [`NotAnAnswer::answer`].
    pub fn answer(self) -> std::result::Result<Error, Error> {
        Ok(self.0)
    }
}

/// The `Err` of any other type. The method of [`Failed<Error>`] goes before this one.
pub trait NotAnAnswer<E> {
    /// # Errors
    /// Always: what the function gave.
    fn answer(self) -> std::result::Result<Error, E>;
}

impl<E> NotAnAnswer<E> for Failed<E> {
    fn answer(self) -> std::result::Result<Error, E> {
        Err(self.0)
    }
}

/// Calls the endpoint `name` on the Rust server, in the request it answers. An `Err` is thrown as it is, so the rules of
/// `error()` and `redirect()` hold for it. A panic is an error with its text.
///
/// # Errors
/// What the function gave, and a `TypeError` for an argument that JSON has no form for.
pub async fn call(name: &str, endpoint: Endpoint, ctx: &Ctx, args: &[Value]) -> Result<Value> {
    let json = arguments(name, args)?;
    unless_panic("a Rust function", async { endpoint(ctx, json).await.map(Value::from) }).await
}

/// Calls an endpoint for the TypeScript server. The first of `args` is the request (`null` for a function that does not
/// take it), the others are the function's. Gives `{ value }` or `{ thrown }`, and in `calls` what the function did to
/// the request.
///
/// # Errors
/// When there is no JSON for what the function left on `ctx.locals`.
pub async fn answer(mut args: Vec<Json>, endpoint: Endpoint) -> std::result::Result<Json, String> {
    // The TypeScript server tags what is `buffered`.
    crate::response::mark_whole();
    let request = if args.is_empty() { Json::Null } else { args.remove(0) };
    let ctx = if request.is_null() { Ctx::detached() } else { ctx_of(&request) };
    let run = unless_panic("a Rust function", async { endpoint(&ctx, args).await });
    let out = scope(ctx.platform.clone(), std::pin::pin!(run)).await;
    let mut reply = Map::new();
    if let Some(crossing) = &ctx.crossing {
        let calls = crossing.made(&ctx).map_err(|e| e.to_string())?;
        if !calls.is_empty() {
            reply.insert("calls".into(), Json::Array(calls));
        }
    }
    match out {
        Ok(value) => reply.insert("value".into(), value),
        Err(e) => reply.insert("thrown".into(), thrown(e).await?),
    };
    Ok(Json::Object(reply))
}

/// The `Err` of an endpoint, for the TypeScript server to throw: `{ response }`, `{ status, message }` or `{ message }`.
async fn thrown(e: Error) -> std::result::Result<Json, String> {
    match e {
        Error::Response(r) => Ok(json!({ "response": response(r).await? })),
        e => thrown_json(e).await,
    }
}

/// `{ status, headers, body }`. `binary`: the body has a character for each byte, as it is no text. `buffered`: a
/// conditional request can be answered from its tag.
async fn response(r: Response) -> std::result::Result<Json, String> {
    let mut out = json!({ "status": r.status().as_u16(), "headers": header_pairs(r.headers()), "body": null });
    if r.extensions().get::<Buffered>().is_some() {
        out["buffered"] = true.into();
    }
    let bytes = r.into_body().bytes(None).await.map_err(|e| e.to_string())?;
    if let Ok(text) = std::str::from_utf8(&bytes) {
        if !text.is_empty() {
            out["body"] = text.into();
        }
    } else {
        out["body"] = latin1(&bytes).into();
        out["binary"] = true.into();
    }
    Ok(out)
}

/// A request that came from the TypeScript server.
pub(crate) struct Crossing {
    /// `ctx.locals.<name>` and `ctx.<name>` that JSON has no form for, and what each is.
    lost: Map<String, Json>,
    /// `ctx.locals` as they came.
    locals: Map<String, Json>,
    /// How many cookies the request had set before the function ran.
    cookies: usize,
    /// What the function did, in order: `[what, …]`.
    calls: Mutex<Vec<Json>>,
}

impl Crossing {
    /// For the TypeScript server to do.
    pub(crate) fn call(&self, call: Json) {
        self.calls.lock().unwrap_or_else(PoisonError::into_inner).push(call);
    }

    /// Stops the function when it reads a value that did not cross. `undefined` would say that there is none, and a
    /// check of it would decide by that.
    pub(crate) fn assert_came(&self, holder: &str, name: &str) {
        let what = self.lost.get(&format!("{holder}.{name}")).and_then(Json::as_str);
        assert!(
            what.is_none(),
            "{holder}.{name} {} and cannot go from the TypeScript server to Rust: put what the function needs of it on \
             ctx.locals as plain data, in a `before` hook",
            what.unwrap_or_default()
        );
    }

    /// All the function did, with what the context itself holds of it.
    fn made(&self, ctx: &Ctx) -> Result<Vec<Json>> {
        let mut calls = Vec::new();
        if ctx.shared.own.load(Relaxed) {
            calls.push(json!(["cookies"]));
        }
        if let Some(session) = &ctx.session
            && session.lock().unwrap_or_else(PoisonError::into_inner).used
        {
            calls.push(json!(["session"]));
        }
        let headers = ctx.shared.out_headers.lock().map(|h| h.clone()).unwrap_or_default();
        let mut before = self.cookies;
        for (name, value) in &headers {
            if name == SET_COOKIE && before > 0 {
                before -= 1;
                continue;
            }
            calls.push(json!(["header", name.as_str(), latin1(value.as_bytes())]));
        }
        calls.append(&mut self.calls.lock().unwrap_or_else(PoisonError::into_inner));
        // What it did to `ctx.locals` without `set_local`.
        let mut told = self.locals.clone();
        for call in calls.iter().filter(|call| call[0] == "local") {
            if let Some(name) = call[1].as_str() {
                told.insert(name.into(), call[2].clone());
            }
        }
        let locals = ctx.locals.lock().map(|l| l.clone()).unwrap_or_default();
        for name in told.keys().filter(|name| !locals.contains_key(name)) {
            calls.push(json!(["local", name]));
        }
        for (name, value) in locals.iter() {
            let value = value.json_tree()?;
            if told.get(name.as_str()) != Some(&value) {
                calls.push(json!(["local", name.as_str(), value]));
            }
        }
        Ok(calls)
    }
}

/// The error of something that only JavaScript has behind the TypeScript server.
pub(crate) fn elsewhere(what: &str) -> Error {
    Error::Other(format!(
        "{what} is not there for a Rust endpoint behind the TypeScript server, where it is JavaScript: read what the \
         function needs in a `before` hook and put it on ctx.locals, or call the function from a +server.ts as an \
         #[fyrqo::export]"
    ))
}

/// The body of a request, which `ctx` does not have behind the TypeScript server.
pub(crate) fn no_body() -> Error {
    Error::Other(
        "The body of a request does not come with the ctx of a Rust endpoint behind the TypeScript server: take it as \
         the argument `body`"
            .into(),
    )
}

/// The body of a request that `route()` read, asked for again: an error, as it is in TypeScript.
pub(crate) fn read_already() -> Error {
    Error::Other("The body of this request is read already: it is the `body` that route() hands on".into())
}

/// The request as the TypeScript server sends it: what a hook gets of it, and `client`, `trace`, `peer`, `country`,
/// `path`, `nonce`, `derived`, `cookies` (set so far), `session` and `lost`.
fn ctx_of(v: &Json) -> Ctx {
    let object = |key: &str| v.get(key).and_then(Json::as_object).cloned().unwrap_or_default();
    let text = |key: &str| v.get(key).and_then(Json::as_str).map(str::to_string);
    let mut ctx = ctx_from_json(v);
    if let Ok(mut derived) = ctx.derived.lock() {
        *derived = values(object("derived"));
    }
    if let Some(path) = text("path").filter(|path| *path != ctx.url.pathname) {
        ctx.resolution = Some(Arc::new(crate::i18n::Resolution {
            locale: ctx.locale.clone(),
            matched: "url",
            path,
            redirect: None,
            status: None,
            not_found: false,
            vary: Vec::new(),
        }));
    }
    ctx.nonce = text("nonce").map(Arc::from);
    let mut cookies = 0;
    if let Ok(mut headers) = ctx.shared.out_headers.lock() {
        for line in v.get("cookies").and_then(Json::as_array).into_iter().flatten() {
            if let Some(line) = line.as_str().and_then(header_value) {
                headers.append(SET_COOKIE, line);
                cookies += 1;
            }
        }
    }
    match v.get("session") {
        Some(Json::String(why)) => ctx.session_error = Some(why.as_str().into()),
        Some(Json::Object(session)) => {
            ctx.session = Some(Arc::new(Mutex::new(crate::session::State::given(session))));
        }
        _ => {}
    }
    ctx.platform = Arc::new(Visitor {
        host: ctx.platform.clone(),
        address: text("client"),
        country: text("country"),
        request_id: text("requestId"),
        trace_id: text("trace"),
        peer: v.get("peer").and_then(|p| serde_json::from_value(p.clone()).ok()).map(Arc::new),
    });
    let locals = ctx.locals.lock().map(|l| l.clone()).unwrap_or_default();
    let locals = locals.iter().filter_map(|(name, value)| Some((name.to_string(), value.json_tree().ok()?))).collect();
    ctx.crossing = Some(Box::new(Crossing { lost: object("lost"), locals, cookies, calls: Mutex::default() }));
    ctx
}

fn values(json: Map<String, Json>) -> Object {
    json.into_iter().map(|(name, value)| (name, Value::from(value))).collect()
}

/// The host of the crate's functions, with what the TypeScript server knows of the visitor.
struct Visitor {
    host: Arc<dyn Platform>,
    address: Option<String>,
    country: Option<String>,
    request_id: Option<String>,
    trace_id: Option<String>,
    peer: Option<Arc<crate::spec::TlsPeer>>,
}

impl Platform for Visitor {
    fn env(&self, name: &str) -> Option<String> {
        self.host.env(name)
    }
    fn env_var(&self, name: &str) -> Value {
        self.host.env_var(name)
    }
    fn env_value(&self) -> Value {
        self.host.env_value()
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.host.wait_until(Box::pin(crate::platform::inherit(task)));
    }
    fn timer(&self, ms: u64, task: BoxFuture<'static, ()>) -> Option<Cancel> {
        self.host.timer(ms, task)
    }
    fn io_per_request(&self) -> bool {
        self.host.io_per_request()
    }
    fn now_ms(&self) -> f64 {
        self.host.now_ms()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.host.sleep(ms)
    }
    fn block(&self, quick: &AtomicU32, call: &mut dyn FnMut()) {
        self.host.block(quick, call);
    }
    fn compute(&self, usual: &AtomicU32, longest: &mut u32, call: &mut dyn FnMut() -> bool) {
        self.host.compute(usual, longest, call);
    }
    fn place(&self, usual: &AtomicU32) -> Option<BoxFuture<'static, crate::platform::Place>> {
        self.host.place(usual)
    }
    fn fetch(
        &self,
        request: crate::fetch::Request,
    ) -> BoxFuture<'static, std::result::Result<crate::fetch::Exchange, String>> {
        self.host.fetch(request)
    }
    fn fetch_public(
        &self,
        request: crate::fetch::Request,
    ) -> BoxFuture<'static, std::result::Result<crate::fetch::Exchange, String>> {
        self.host.fetch_public(request)
    }
    fn bindings(&self) -> Option<&dyn Bindings> {
        self.host.bindings()
    }
    fn as_any(&self) -> Option<&dyn std::any::Any> {
        self.host.as_any()
    }
    fn client_address(&self) -> Option<String> {
        self.address.clone()
    }
    fn country(&self) -> Option<String> {
        self.country.clone()
    }
    fn request_id(&self) -> Option<String> {
        self.request_id.clone()
    }
    fn trace_id(&self) -> Option<String> {
        self.trace_id.clone()
    }
    fn tls_peer(&self) -> Option<Arc<crate::spec::TlsPeer>> {
        self.peer.clone()
    }
    fn without_visitor(&self) -> Option<Arc<dyn Platform>> {
        Some(self.host.clone())
    }
}
