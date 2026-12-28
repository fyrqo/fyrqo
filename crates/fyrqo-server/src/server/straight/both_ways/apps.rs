//! The apps of the comparison: a handler, a guard, a hook or a plugin for each thing that an answer may go by.

use super::ROUTES;
use bytes::Bytes;
use fyrqo::app::{Before, EndpointModule, PageModule, before_fn, handler_fn, load_fn, render_fn, rule_set};
use fyrqo::plugin::Plugin;
use fyrqo::{App, Body, BoxFuture, Ctx, Error, Response, Route, Value};
use std::sync::Arc;

pub(super) type Answer = Result<Response, Error>;

pub(super) fn text(text: impl Into<String>) -> Answer {
    Ok(fyrqo::text(text.into(), 200))
}

/// Tells all that the app is given of a request.
async fn tell(ctx: Arc<Ctx>) -> Answer {
    let body = ctx.text().await?;
    ctx.set_header("x-seen", "1");
    let headers: Vec<String> = ctx.headers.iter().map(|(name, value)| format!("{name}: {value:?}")).collect();
    let (url, path, id) = (ctx.url.href(), ctx.path(), ctx.route_id());
    let of = (ctx.platform.client_address(), ctx.cookie("a"), ctx.param("name"), &ctx.locale, ctx.derived("tenant"));
    text(format!("{} {url} {path} {id:?} {of:?}\n{body:?}\n{}", ctx.method, headers.join("\n")))
}

/// Lets in who has the cookie `a`.
fn guard() -> fyrqo::app::LoadFn {
    load_fn(|ctx: Arc<Ctx>| async move {
        ctx.cookie("a").map(|_| Value::Undefined).ok_or_else(|| fyrqo::error(401, "who is it"))
    })
}

/// Goes by the cookie without a word to the context, as a library for sign-ins does.
fn silent_guard() -> fyrqo::app::LoadFn {
    load_fn(|ctx: Arc<Ctx>| async move {
        let known = ctx.headers.contains_key("cookie");
        if known { Ok(Value::Undefined) } else { Err(fyrqo::redirect("/in", 302)) }
    })
}

/// What a plugin does, in one word: `derives`, `refuses` or `answers`.
pub(super) struct Does(pub &'static str);

impl Plugin for Does {
    fn name(&self) -> &str {
        self.0
    }
    fn derive<'a>(&'a self, ctx: &'a Arc<Ctx>) -> BoxFuture<'a, Result<Value, Error>> {
        Box::pin(async {
            let tenant = Value::str(format!("tenant of {} {:?}", ctx.url.host, ctx.cookie("b")));
            Ok(if self.0 == "derives" { Value::object([("tenant", tenant)]) } else { Value::Undefined })
        })
    }
    fn before<'a>(&'a self, ctx: &'a Arc<Ctx>, _: &'a Value) -> BoxFuture<'a, Result<Before, Error>> {
        Box::pin(async {
            Ok(match ctx.header("range") {
                Some(_) if self.0 == "refuses" => Before::Answer(fyrqo::text("refused", 403)),
                _ => Before::Next(Value::Undefined),
            })
        })
    }
    fn after<'a>(&'a self, _: &'a Arc<Ctx>, _: &'a Value, mut r: Response) -> BoxFuture<'a, Result<Response, Error>> {
        Box::pin(async {
            if self.0 == "answers" {
                r.headers_mut().insert("x-answered", "1".parse().unwrap());
                *r.status_mut() = http::StatusCode::ACCEPTED;
            }
            Ok(r)
        })
    }
}

/// Opens a WebSocket for whoever asks.
async fn socket(ctx: Arc<Ctx>) -> Answer {
    let app = App::builder().channel(fyrqo::realtime::Channel::new("test")).build().unwrap();
    let request = http::Request::get("http://site.test/_fyrqo/ch/test").header("upgrade", "websocket");
    Ok(app.fetch(request.body(Body::Empty).unwrap(), ctx.platform.clone()).await)
}

/// Its pieces come one after the other.
async fn pieces(_: Arc<Ctx>) -> Answer {
    let all = ["a", "b", "c"].map(|piece| Ok(Bytes::from(piece)));
    Ok(Response::new(Body::stream(futures_util::stream::iter(all))))
}

fn page() -> PageModule {
    PageModule::new(render_fn(|_, _| async { Ok(Value::str("a page")) }))
}

/// An endpoint that answers each of these methods with [`tell`].
fn telling(methods: &[&str]) -> EndpointModule {
    let mut endpoint = EndpointModule::default();
    endpoint.handlers.extend(methods.iter().map(|method| ((*method).to_string(), handler_fn(tell))));
    endpoint
}

fn routes() -> Vec<Route> {
    let mut all: Vec<Route> = Vec::new();
    for &(path, rule) in ROUTES {
        let mut route = Route::new(path);
        let mut endpoint = telling(&["GET", "POST", "PUT", "DELETE"]);
        if path == "/hooked" {
            endpoint.before.push(before_fn(|ctx: Arc<Ctx>| async move {
                ctx.set_header("x-hook", "1");
                Ok(Before::Next(Value::Undefined))
            }));
        }
        route.endpoint = Some(endpoint);
        if let Some(key) = rule.split('"').nth(1) {
            let rule = format!(r#"{{{rule},"from":{{"{key}":"r/+server"}}}}"#);
            let methods = ["GET", "POST", "PUT", "DELETE"].map(|method| format!(r#""{method}":{rule}"#)).join(",");
            route.rules = rule_set(&format!(r#"{{"methods":{{{methods}}}}}"#));
        }
        all.push(route);
    }
    let mut alone = Route::new("/page");
    alone.page = Some(page());
    let mut both = Route::new("/both");
    both.page = Some(page());
    both.endpoint = Some(telling(&["GET"]));
    let mut slow = Route::new("/slow");
    slow.rules = rule_set(r#"{"methods":{"GET":{"timeout":1,"from":{"timeout":"r/+server"}}}}"#);
    let mut endpoint = EndpointModule::default();
    endpoint.handlers.insert("GET".into(), handler_fn(|_| std::future::pending::<Answer>()));
    slow.endpoint = Some(endpoint);
    all.extend([alone, both, slow]);
    // Their handlers do not read the cookie: what keeps the answer private is the guard.
    for (path, guard) in [("/guarded", guard()), ("/guarded/by/[id]", silent_guard())] {
        let mut endpoint = EndpointModule::default();
        let inside = |_: Arc<Ctx>| async { text("inside") };
        endpoint.handlers.extend(["GET", "POST"].map(|method| (method.to_string(), handler_fn(inside))));
        endpoint.guard = Some(guard);
        let mut route = Route::new(path);
        route.endpoint = Some(endpoint);
        all.push(route);
    }
    let mut guarded = Route::new("/guarded/page");
    guarded.page = Some(PageModule { guard: Some(guard()), ..page() });
    all.push(guarded);
    all
}

pub(super) fn app(options: &str) -> fyrqo::app::AppBuilder {
    use fyrqo::Method;
    let own = |_: Arc<Ctx>| async {
        let mut response = fyrqo::text("own", 201);
        response.headers_mut().insert("cache-control", "max-age=9".parse().unwrap());
        response.headers_mut().insert("x-frame-options", "ALLOWALL".parse().unwrap());
        Ok(response)
    };
    let app = App::builder()
        .options(serde_json::from_str(options).unwrap())
        .api(Method::GET, "/", tell)
        .api(Method::GET, "/pieces", pieces)
        .api(Method::GET, "/own", own)
        .api(Method::GET, "/empty", |_| async { Ok(fyrqo::response::empty(204)) })
        .api(Method::GET, "/socket", socket)
        .api(Method::GET, "/away", |_| async { Err::<Response, _>(fyrqo::redirect("/a", 302)) })
        .api(Method::POST, "/away", |_| async { Err::<Response, _>(fyrqo::redirect("https://other.test/", 303)) })
        .api(Method::GET, "/refused", |_| async { Err::<Response, _>(fyrqo::error(418, "no tea")) })
        .api(Method::GET, "/panics", |_| async { panic!("this handler panics") as Answer });
    routes().into_iter().fold(app, fyrqo::app::AppBuilder::route)
}
