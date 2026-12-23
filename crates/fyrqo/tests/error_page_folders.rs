//! Which folder's error page a request gets, and what the folder asks of it first. The apps are folders by their path,
//! put together as the build does (`AppBuilder::folder`). What the layouts show to whom is in `error_pages.rs`; the
//! TypeScript runtime's cases are in `packages/fyrqo/test/server/error-page-folders.test.ts`.

use futures_executor::block_on;
use fyrqo::app::{Before, LayoutModule, RenderFn, after_fn, before_fn, error_fn, handler_fn, load_fn, rule_set};
use fyrqo::data::KvStore;
use fyrqo::{
    App, AppBuilder, Body, Boundary, BoxFuture, Ctx, EndpointModule, Fallback, PageModule, Platform, Response, Route,
    Value, error, other,
};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

type Say = fn(Arc<Ctx>) -> BoxFuture<'static, fyrqo::Result<Value>>;
type Calls = Arc<Mutex<Vec<String>>>;

const YES: Say = |_| Box::pin(async { Ok(Value::Bool(true)) });
const NOBODY: Say = |_| Box::pin(async { Ok(Value::Bool(false)) });
const ADMINS: Say = |ctx| Box::pin(async move { Ok(Value::Bool(ctx.header("x-user") == Some("admin"))) });
const HANGS: Say = |_| Box::pin(std::future::pending());
const ADMIN: (&str, &str) = ("x-user", "admin");

/// A folder of `src/routes`: its layout, by the name it is drawn with, and which error pages it has.
#[derive(Clone, Copy, Default)]
struct Dir {
    id: &'static str,
    pattern: &'static str,
    layout: Option<&'static str>,
    guard: Option<Say>,
    before: Option<Say>,
    /// The rules its layout exports, as the build resolved them for a page.
    rules: &'static str,
    error: bool,
    missing: bool,
}

/// What answers in a folder: its path, its URL, and an endpoint or a page with this guard and loader.
#[derive(Clone, Copy, Default)]
struct Leaf {
    id: &'static str,
    pattern: &'static str,
    endpoint: bool,
    guard: Option<Say>,
    load: Option<Say>,
    rules: &'static str,
}

/// A clock that stands still, and timers that are over at once or never.
struct Host {
    late: bool,
}
impl Platform for Host {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, _task: BoxFuture<'static, ()>) {}
    fn now_ms(&self) -> f64 {
        0.0
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        if self.late { Box::pin(async {}) } else { Box::pin(std::future::pending()) }
    }
}

fn noted(
    calls: &Calls,
    name: String,
    say: Say,
) -> impl Fn(Arc<Ctx>) -> BoxFuture<'static, fyrqo::Result<Value>> + use<> {
    let calls = calls.clone();
    move |ctx| {
        calls.lock().unwrap().push(name.clone());
        say(ctx)
    }
}

/// A layout that shows its name, its params and what the hooks left, and is not for everybody: it has a loader.
fn layout(name: &'static str, dir: &Dir, calls: &Calls) -> Arc<LayoutModule> {
    let show: Say = |ctx| {
        let params: Vec<_> = ctx.params.iter().map(|(k, v)| format!("{k}={v}")).collect();
        let user = ctx.local("user");
        let user = if user.is_nullish() { "nobody".into() } else { user.to_js_string() };
        let typed = ctx.extensions.lock().unwrap().get::<&str>().copied().unwrap_or("nobody");
        let out = format!("[{}] {user} {typed}", params.join(","));
        Box::pin(async move { Ok(Value::str(out)) })
    };
    let render: RenderFn = Arc::new(move |_r, props| {
        let children = fyrqo::html::esc(&props.get("children"));
        let html = format!("<{name}>{}{children}</{name}>", props.get("data").to_js_string());
        Box::pin(async move { Ok(Value::html(html)) })
    });
    let hook = |say: Say| {
        let run = noted(calls, format!("{name} before"), say);
        before_fn(move |ctx: Arc<Ctx>| {
            let out = run(ctx);
            async move { out.await.map(Before::Next) }
        })
    };
    Arc::new(LayoutModule {
        render,
        load: Some(load_fn(noted(calls, format!("{name} loader"), show))),
        head: None,
        guard: dir.guard.map(|say| load_fn(noted(calls, format!("{name} guard"), say))),
        before: dir.before.map(hook).into_iter().collect(),
        after: vec![],
    })
}

/// An app of these folders and what answers in them. One `Arc` for each layout and error page, as the build writes it.
fn site(dirs: &[Dir], leaves: &[Leaf], calls: &Calls, more: impl FnOnce(AppBuilder) -> AppBuilder) -> App {
    let around = |id: &str| -> Vec<&Dir> {
        let inside =
            |d: &&Dir| d.id == "/" || id.strip_prefix(d.id).is_some_and(|r| r.is_empty() || r.starts_with('/'));
        let mut found: Vec<&Dir> = dirs.iter().filter(inside).collect();
        found.sort_by_key(|d| d.id.trim_matches('/').len());
        found
    };
    let layouts: HashMap<&str, Arc<LayoutModule>> =
        dirs.iter().filter_map(|d| Some((d.id, layout(d.layout?, d, calls)))).collect();
    let chain = |id: &str| -> Vec<_> { around(id).iter().filter_map(|d| layouts.get(d.id).cloned()).collect() };
    let page = |label: String| -> PageModule {
        PageModule::new(Arc::new(move |_r, props| {
            let html = format!("<p>{label} {}</p>", props.get("status").to_js_string());
            Box::pin(async move { Ok(Value::html(html)) })
        }))
    };
    let mut pages = HashMap::new();
    for dir in dirs {
        for (file, has) in [("+error", dir.error), ("+404", dir.missing)] {
            let label = format!("{}/{file}", dir.id.trim_matches('/')).trim_start_matches('/').to_string();
            let boundary = Boundary { page: page(label), layouts: chain(dir.id) };
            pages.extend(has.then(|| ((dir.id, file), Arc::new(boundary))));
        }
    }
    let nearest =
        |id: &str, file: &'static str| around(id).iter().rev().find_map(|d| pages.get(&(d.id, file)).cloned());
    let mut b = App::builder().audit(error_fn(|_| async { Ok(Value::Undefined) }));
    for leaf in leaves {
        let mut route = Route::new(leaf.pattern);
        route.id = leaf.id.to_string();
        route.rules = rule_set(leaf.rules);
        (route.error, route.not_found) = (nearest(leaf.id, "+error"), nearest(leaf.id, "+404"));
        let guard = leaf.guard.map(|say| load_fn(noted(calls, "page guard".into(), say)));
        if leaf.endpoint {
            let get = handler_fn(|_ctx: Arc<Ctx>| async { Ok(Response::new(Body::from("[]"))) });
            route.endpoint =
                Some(EndpointModule { handlers: [("GET".to_string(), get)].into(), guard, ..Default::default() });
        } else {
            let mut module = PageModule::new(Arc::new(|_r, _p| Box::pin(async { Ok(Value::html("<p>the page</p>")) })));
            module.action = Some(load_fn(|_ctx: Arc<Ctx>| async { Ok(Value::Undefined) }));
            module.load = leaf.load.map(load_fn);
            module.guard = guard;
            route.page = Some(module);
            route.layouts = chain(leaf.id);
        }
        b = b.route(route);
    }
    for dir in dirs {
        let (error, not_found) = (nearest(dir.id, "+error"), nearest(dir.id, "+404"));
        let rules = rule_set(dir.rules);
        b = b.folder(dir.id, rules, Fallback { pattern: dir.pattern.into(), error, not_found });
    }
    more(b).build().unwrap()
}

struct Seen {
    status: u16,
    limit: String,
    after: String,
    body: String,
    /// The error page, and the layouts around it: `root > admin > admin/+error 403`.
    shown: String,
}

fn send(app: &App, late: bool, method: &str, path: &str, headers: &[(&str, &str)], body: &'static str) -> Seen {
    let mut request = fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{path}"));
    for (name, value) in [("accept", "text/html")].iter().chain(headers) {
        request = request.header(*name, *value);
    }
    block_on(async {
        let r = app.fetch(request.body(Body::from(body)).unwrap(), Arc::new(Host { late })).await;
        let header = |name: &str| r.headers().get(name).map_or("", |v| v.to_str().unwrap()).to_string();
        let (status, limit, after) = (r.status().as_u16(), header("ratelimit"), header("x-after"));
        let body = String::from_utf8(r.into_body().bytes(None).await.unwrap().to_vec()).unwrap();
        let names = ["root", "admin", "team", "org"].into_iter().filter(|n| body.contains(&format!("<{n}>")));
        let page = body.split_once("<p>").and_then(|(_, rest)| rest.split_once("</p>")).map(|(page, _)| page);
        let page = page.filter(|page| page.ends_with(&format!(" {status}")));
        let page = page.map_or_else(|| format!("{status} plain"), String::from);
        let shown = names.map(String::from).chain([page]).collect::<Vec<_>>().join(" > ");
        Seen { status, limit, after, body, shown }
    })
}
fn ask(app: &App, path: &str, headers: &[(&str, &str)]) -> Seen {
    send(app, false, "GET", path, headers, "")
}
fn take(calls: &Calls) -> Vec<String> {
    std::mem::take(&mut calls.lock().unwrap())
}

const ROOT: Dir = Dir {
    id: "/",
    pattern: "/",
    layout: Some("root"),
    error: true,
    missing: true,
    guard: None,
    before: None,
    rules: "{}",
};

#[test]
fn the_folders_of_a_route_are_those_of_its_file() {
    let locked: Say = |_| Box::pin(async { Err(error(409, "Locked")) });
    let vault = Dir { id: "(vault)", layout: Some("admin"), guard: Some(ADMINS), error: true, ..Dir::default() };
    let desk = Dir { id: "(desk)", error: true, ..Dir::default() };
    // A group's URL is that of the folder around it: here all three are at `/`.
    let [vault, desk] = [vault, desk].map(|dir| Dir { pattern: "/", rules: "{}", ..dir });
    let leaves = [Leaf { id: "(vault)/vault", pattern: "/vault", load: Some(locked), rules: "{}", ..Leaf::default() }];
    let app = site(&[desk, vault, Dir { missing: false, ..ROOT }], &leaves, &Calls::default(), |b| b);
    assert_eq!(ask(&app, "/vault", &[]).shown, "root > +error 403");
    assert_eq!(ask(&app, "/vault", &[ADMIN]).shown, "root > admin > (vault)/+error 409");
    // Nor is another group's error page the one at the root, which is drawn on its own.
    let bare = Dir { error: false, missing: false, ..ROOT };
    let app = site(&[desk, vault, bare], &leaves, &Calls::default(), |b| b);
    assert_eq!(ask(&app, "/vault", &[]).shown, "403 plain");
}

#[test]
fn an_endpoint_at_another_url_has_the_error_pages_of_its_folders() {
    let org = Dir { id: "orgs/[org]", pattern: "/orgs/[org]", layout: Some("org"), error: true, ..Dir::default() };
    let team = Dir { id: "orgs/[org]/team", pattern: "/orgs/[org]/team", error: true, ..Dir::default() };
    let team = Dir { layout: Some("team"), guard: Some(NOBODY), ..team };
    let list = Leaf { id: "orgs/[org]/team/list", pattern: "/orgs/[org]/team/list", ..Leaf::default() };
    // `api.base`: its folder is the page's, its URL is not.
    let export = Leaf { id: "orgs/[org]/team/export", pattern: "/v1/orgs/[org]/team/export", ..Leaf::default() };
    let export = Leaf { endpoint: true, guard: Some(NOBODY), ..export };
    let app = site(&[team, org, Dir { layout: None, ..ROOT }], &[list, export], &Calls::default(), |b| b);
    for path in ["/orgs/a%20b/team/list", "/v1/orgs/a%20b/team/export"] {
        let seen = ask(&app, path, &[]);
        assert_eq!(seen.shown, "org > orgs/[org]/+error 403", "{path}");
        assert!(seen.body.contains("<org>[org=a b]"), "{path}: {}", seen.body);
    }
}

/// The page of a folder with the right password only, a folder in it for nobody, and these rules for its pages.
fn kept(rules: &'static str) -> [Dir; 3] {
    let password: Say = |ctx| Box::pin(async move { Ok(Value::Bool(ctx.header("authorization") == Some("right"))) });
    let admin = Dir { id: "admin", pattern: "/admin", layout: Some("admin"), guard: Some(password), ..ROOT };
    let team = Dir { id: "admin/team", pattern: "/admin/team", layout: Some("team"), guard: Some(NOBODY), ..ROOT };
    [Dir { rules, ..team }, Dir { rules, ..admin }, ROOT]
}
const RIGHT: [(&str, &str); 1] = [("authorization", "right")];
const LIMITED: &str = r#"{"page":{"rateLimit":{"name":"admin/+layout","rule":{"limit":2,"window":60}},
  "from":{"rateLimit":"admin/+layout"}},"methods":{}}"#;

#[test]
fn at_an_address_without_a_route_the_rate_limit_of_the_folder_comes_first() {
    let calls = Calls::default();
    let users = Leaf { id: "admin/users", pattern: "/admin/users", rules: LIMITED, ..Leaf::default() };
    let app = site(&kept(LIMITED), &[users], &calls, |b| b);
    assert_eq!(ask(&app, "/admin/a", &[]).shown, "root > +404 404");
    let right = ask(&app, "/admin/b", &RIGHT);
    assert_eq!(
        (right.shown.as_str(), right.limit.as_str()),
        ("root > admin > admin/+404 404", "\"admin/+layout\";r=0;t=60")
    );
    take(&calls);
    // The third: not even the right password is looked at, and the answer does not tell.
    let third = ask(&app, "/admin/c", &RIGHT);
    assert_eq!((third.status, third.shown.as_str(), third.limit.as_str()), (404, "+404 404", ""));
    assert_eq!(take(&calls), Vec::<String>::new());
    // It counts for the routes of the folder as well, and not elsewhere.
    assert_eq!(ask(&app, "/admin/users", &RIGHT).status, 429);
    assert_eq!(ask(&app, "/xyz", &[]).shown, "root > +404 404");
}

#[test]
fn the_limits_of_the_config_are_counted_once_for_all_the_folders_asked() {
    let calls = Calls::default();
    let options = fyrqo::serde_json::from_str(r#"{"rateLimit":{"/admin/**":{"limit":2,"window":60}}}"#).unwrap();
    let app = site(&kept("{}"), &[], &calls, |b| b.options(options));
    for path in ["/admin/team/a", "/admin/team/b"] {
        assert_eq!(ask(&app, path, &RIGHT).shown, "root > admin > admin/+404 404", "{path}");
        assert_eq!(take(&calls), ["admin guard", "team guard", "admin guard", "root loader", "admin loader"]);
    }
    assert_eq!((ask(&app, "/admin/team/c", &RIGHT).shown.as_str(), take(&calls)), ("+404 404", vec![]));
}

#[test]
fn its_body_limit_holds_for_the_length_the_request_names_and_for_what_a_check_reads() {
    let read: Say = |ctx| Box::pin(async move { ctx.text().await.map(|_| Value::Undefined) });
    let calls = Calls::default();
    let rules = r#"{"page":{"bodyLimit":10,"from":{"bodyLimit":"admin/+layout"}},"methods":{}}"#;
    let admin = Dir { id: "admin", pattern: "/admin", layout: Some("admin"), before: Some(read), rules, ..ROOT };
    let app = site(&[admin, Dir { layout: None, ..ROOT }], &[], &calls, |b| b);
    let post = |headers: &[(&str, &str)], body| send(&app, false, "POST", "/admin/a", headers, body);
    assert_eq!(post(&[], "a draft").shown, "admin > admin/+404 404");
    take(&calls);
    let long = "a draft that is too long";
    let named = post(&[("content-length", "24")], long);
    assert_eq!((named.status, named.shown.as_str(), take(&calls)), (404, "+404 404", vec![]));
    let unnamed = post(&[], long);
    assert_eq!((unnamed.status, unnamed.shown.as_str()), (404, "+404 404"));
    assert_eq!(take(&calls), ["admin before"]);
}

#[test]
fn its_timeout_ends_the_asking() {
    let calls = Calls::default();
    let options = r#"{"rules":[{"path":"/admin/**","rules":{"timeout":20,"from":{"timeout":"/admin/**"}}}]}"#;
    let admin = Dir { id: "admin", pattern: "/admin", layout: Some("admin"), guard: Some(HANGS), ..ROOT };
    let dirs = [admin, Dir { guard: Some(YES), ..ROOT }];
    let app = site(&dirs, &[], &calls, |b| b.options(fyrqo::serde_json::from_str(options).unwrap()));
    let seen = send(&app, true, "GET", "/admin/xyz", &[], "");
    assert_eq!((seen.status, seen.shown.as_str()), (404, "+404 404"));
    assert_eq!(take(&calls), ["root guard", "admin guard"]);
}

struct Down;
impl KvStore for Down {
    fn get<'a>(&'a self, _key: &'a str) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async { Err(other("the store is down")) })
    }
    fn set<'a>(&'a self, _k: &'a str, _v: &'a Value, _ttl: Option<f64>) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async { Err(other("the store is down")) })
    }
    fn delete<'a>(&'a self, _key: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async { Ok(()) })
    }
}

#[test]
fn a_limit_whose_store_is_down_is_counted_by_the_server_and_closes_the_folders_past_it() {
    let calls = Calls::default();
    let app = site(&kept(LIMITED), &[], &calls, |b| b.kv(Arc::new(Down)));
    for path in ["/admin/a", "/admin/b"] {
        assert_eq!(ask(&app, path, &RIGHT).shown, "root > admin > admin/+404 404");
    }
    take(&calls);
    assert_eq!((ask(&app, "/admin/c", &RIGHT).shown.as_str(), take(&calls)), ("+404 404", vec![]));
}

#[test]
fn what_the_hooks_of_a_closed_folder_put_on_the_request_goes() {
    let greet: Say = |ctx| {
        ctx.extensions.lock().unwrap().insert("Ada");
        ctx.locals.lock().unwrap().insert("user".into(), Value::str("Ada"));
        Box::pin(async move {
            if ctx.header("x-user") == Some("admin") { Ok(Value::Undefined) } else { Err(error(403, "Admins only")) }
        })
    };
    let admin = Dir { id: "admin", pattern: "/admin", layout: Some("admin"), before: Some(greet), ..ROOT };
    let app = site(&[admin, ROOT], &[], &Calls::default(), |b| b);
    assert!(ask(&app, "/admin/xyz", &[]).body.contains("<root>[] nobody nobody"));
    assert!(ask(&app, "/admin/xyz", &[ADMIN]).body.contains("<admin>[] Ada Ada"));
}

#[test]
fn the_hooks_are_asked_once_also_when_an_after_hook_fails() {
    let calls = Calls::default();
    let hook = noted(&calls, "app before".into(), |_| Box::pin(async { Ok(Value::Undefined) }));
    let admin = Dir { id: "admin", pattern: "/admin", layout: Some("admin"), guard: Some(NOBODY), ..ROOT };
    let users = Leaf { id: "admin/users", pattern: "/admin/users", rules: "{}", ..Leaf::default() };
    let app = site(&[admin, ROOT], &[users], &calls, |b| {
        b.before(before_fn(move |ctx: Arc<Ctx>| {
            let out = hook(ctx);
            async move { out.await.map(Before::Next) }
        }))
        .after(after_fn(|_ctx: Arc<Ctx>, _r: Response| async { Err(other("the after hook")) }))
        .on_error(error_fn(|_| async { Ok(Value::Undefined) }))
    });
    assert_eq!(ask(&app, "/admin/users", &[]).shown, "root > +error 500");
    // Once on the way to the page, and once for the root, whose layout is around both error pages.
    assert_eq!(take(&calls), ["app before", "admin guard", "app before", "root loader", "root loader"]);
}

/// A page its locale does not have is the 404 of an address without a route. The `after` hooks of its route find the
/// request as the hooks around the error page left it.
#[test]
fn the_after_hooks_of_a_page_its_locale_does_not_have_find_the_request() {
    const OPTIONS: &str = r#"{"i18n":{"source":"en","routing":"query","queryParam":"lang","cookie":false,"detect":["url"],
      "catalogs":{"en":[],"es":[]},"pages":[{"path":"/admin/**","locales":["en"]}],"locales":[
      {"code":"en","name":"English","dir":"ltr","og":"en_US","plural":{"categories":["other"],"expr":"0"}},
      {"code":"es","name":"Español","dir":"ltr","og":"es_ES","plural":{"categories":["other"],"expr":"0"}}]}}"#;
    let greet: Say = |ctx| {
        ctx.extensions.lock().unwrap().insert("Ada");
        Box::pin(async { Ok(Value::object([("locals", Value::object([("user", Value::str("Ada"))]))])) })
    };
    let users = Leaf { id: "admin/users", pattern: "/admin/users", rules: "{}", ..Leaf::default() };
    let app = site(&[Dir { before: Some(greet), ..ROOT }], &[users], &Calls::default(), |b| {
        b.options(fyrqo::serde_json::from_str(OPTIONS).unwrap()).after(after_fn(
            |ctx: Arc<Ctx>, mut r: Response| async move {
                let typed = ctx.extensions.lock().unwrap().get::<&str>().copied().unwrap_or("nobody");
                let found = format!("{} ({typed}) sent {}", ctx.local("user").to_js_string(), ctx.text().await?);
                r.headers_mut().insert("x-after", found.parse().unwrap());
                Ok(r)
            },
        ))
    });
    let seen = send(&app, false, "POST", "/admin/users?lang=es", &[], "a draft");
    assert_eq!((seen.shown.as_str(), seen.after.as_str()), ("root > +404 404", "Ada (Ada) sent a draft"));
}
