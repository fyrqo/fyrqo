//! An error page shows no more than the guards and hooks around it allow: a layout with a loader, a guard or `before`
//! hooks is drawn, and its loader runs, only for a request that it and all before it let in. The TS runtime's are in
//! `packages/fyrqo/test/server/error-page-access.test.ts`.

use futures_executor::block_on;
use fyrqo::answers::caught;
use fyrqo::app::{Before, LayoutModule, RenderFn, after_fn, before_fn, error_fn, load_fn, rule_set};
use fyrqo::plugin::Plugin;
use fyrqo::{
    App, Body, Boundary, BoxFuture, Ctx, Fallback, PageModule, Platform, Response, Route, TestPlatform, Value, error,
    not_found, other, redirect,
};
use std::sync::{Arc, Mutex};

/// What the admin layout loads, and the team's.
const SECRETS: [&str; 2] = ["numbers-of-the-admins", "names-of-the-team"];

/// What a check says of a request, or a loader gives it.
type Say = fn(&Ctx) -> fyrqo::Result<Value>;

fn is_admin(ctx: &Ctx) -> bool {
    ctx.header("x-user") == Some("admin")
}
const ADMINS: Say = |ctx| Ok(Value::Bool(is_admin(ctx)));
const NOBODY: Say = |_| Ok(Value::Bool(false));
const GO_ON: Say = |_| Ok(Value::Undefined);
const ADA: Say = |_| Ok(Value::object([("locals", Value::object([("user", Value::str("Ada"))]))]));
const CLOSED: Say = |ctx| if ctx.url.pathname == "/" { GO_ON(ctx) } else { Err(error(403, "Closed")) };

/// English and Spanish, and the admins' pages in English only.
const TRANSLATED: &str = r#"{"i18n":{"source":"en","routing":"prefix-except-source","queryParam":"lang","cookie":false,
  "detect":["url"],"catalogs":{"en":[],"es":[]},"pages":[{"path":"/admin/**","locales":["en"]}],"locales":[
  {"code":"en","name":"English","dir":"ltr","og":"en_US","plural":{"categories":["other"],"expr":"0"}},
  {"code":"es","name":"Español","dir":"ltr","og":"es_ES","plural":{"categories":["other"],"expr":"0"}}]}}"#;

/// The ways a check refuses everybody but the admins with an error page.
const REFUSALS: [(Say, u16); 3] = [
    (|ctx| if is_admin(ctx) { GO_ON(ctx) } else { NOBODY(ctx) }, 403),
    (|ctx| if is_admin(ctx) { GO_ON(ctx) } else { Err(error(403, "Admins only")) }, 403),
    (|ctx| if is_admin(ctx) { GO_ON(ctx) } else { Ok(caught(error(401, "Sign in"))) }, 401),
];
const TO_LOGIN: Say = |ctx| if is_admin(ctx) { GO_ON(ctx) } else { Err(redirect("/login", 303)) };

/// One folder's layout: what it asks, and whether it loads nothing.
#[derive(Clone, Copy, Default)]
struct Folder {
    guard: Option<Say>,
    before: Option<Say>,
    markup: bool,
}

#[derive(Clone, Copy, Default)]
struct Parts {
    root: Folder,
    admin: Folder,
    team: Folder,
    /// The guard and the loader of `/admin/users`, and a guard that never answers.
    page: Option<Say>,
    load: Option<Say>,
    hangs: bool,
    /// What comes before the layouts: `handle`, a plugin, the app's `before`.
    handle: Option<Say>,
    plugin: Option<Say>,
    before: Option<Say>,
    /// The app's `after` hook tells what it finds: `locals.user`, and the body.
    after: bool,
    /// With the options of [`TRANSLATED`].
    translated: bool,
    /// No error page at the root.
    bare: bool,
    /// The URL of the admin folder.
    folder: Option<&'static str>,
}

struct Gate(Say);
impl Plugin for Gate {
    fn name(&self) -> &str {
        "gate"
    }
    fn before<'a>(&'a self, ctx: &'a Arc<Ctx>, _rule: &'a Value) -> BoxFuture<'a, fyrqo::Result<Before>> {
        Box::pin(async { (self.0)(ctx).map(Before::Next) })
    }
}

/// A platform whose timers are over at once.
struct Late;
impl Platform for Late {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, _task: BoxFuture<'static, ()>) {}
    fn now_ms(&self) -> f64 {
        0.0
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
}

/// `{"org":"acme"}` as `org=acme`.
fn params(v: &Value) -> String {
    v.entries().iter().map(|(k, v)| format!("{k}={}", v.to_js_string())).collect::<Vec<_>>().join(",")
}

/// An app with a page in `admin`, one in `admin/team` and one at the root, each folder with a layout, `+error` and
/// `+404`: put together as the build does, with one `Arc` per layout and error page. `calls`: what ran, in order.
fn site(parts: Parts, calls: &Arc<Mutex<Vec<String>>>) -> App {
    let noted = |name: String, say: Say| {
        let calls = calls.clone();
        move |ctx: &Ctx| {
            calls.lock().unwrap().push(name.clone());
            say(ctx)
        }
    };
    let check = |name: String, say: Say| {
        let run = noted(name, say);
        before_fn(move |ctx: Arc<Ctx>| {
            let out = run(&ctx).map(Before::Next);
            async move { out }
        })
    };
    let load = |name: String, say: Say| {
        let run = noted(name, say);
        load_fn(move |ctx: Arc<Ctx>| {
            let out = run(&ctx);
            async move { out }
        })
    };
    let layout = |name: &'static str, of: Folder, data: &'static str| {
        let calls = calls.clone();
        let loader = load_fn(move |ctx: Arc<Ctx>| {
            calls.lock().unwrap().push(format!("{name} loader"));
            let user = ctx.local("user");
            let user = if user.is_nullish() { String::new() } else { format!(" for {}", user.to_js_string()) };
            let out = format!("{data}{user} [{}]", params(&ctx.to_value().get("params")));
            async move { Ok(Value::str(out)) }
        });
        let render: RenderFn = Arc::new(move |_r, props| {
            let children = fyrqo::html::esc(&props.get("children"));
            let html = format!("<{name}>{}{children}</{name}>", props.get("data").to_js_string());
            Box::pin(async move { Ok(Value::html(html)) })
        });
        Arc::new(LayoutModule {
            render,
            load: (!of.markup).then_some(loader),
            head: None,
            guard: of.guard.map(|say| load(format!("{name} guard"), say)),
            before: of.before.map(|say| check(format!("{name} before"), say)).into_iter().collect(),
            after: vec![],
        })
    };
    let boundary = |label: &'static str, layouts: &[&Arc<LayoutModule>]| {
        let render: RenderFn = Arc::new(move |_r, props| {
            let status = props.get("status").to_js_string();
            let html = format!("<p>{label} {status} ({})</p>", params(&props.get("params")));
            Box::pin(async move { Ok(Value::html(html)) })
        });
        let layouts = layouts.iter().map(|&l| l.clone()).collect();
        Some(Arc::new(Boundary { page: PageModule::new(render), layouts }))
    };
    let root = layout("root", parts.root, "menu");
    let admin = layout("admin", parts.admin, SECRETS[0]);
    let team = layout("team", parts.team, SECRETS[1]);
    let of_root = if parts.bare { [None, None] } else { ["root-error", "root-404"].map(|l| boundary(l, &[&root])) };
    let of_admin = ["admin-error", "admin-404"].map(|label| boundary(label, &[&root, &admin]));
    let of_team = ["team-error", "team-404"].map(|label| boundary(label, &[&root, &admin, &team]));

    let folder = parts.folder.unwrap_or("/admin");
    let route = |pattern: &str, layouts: &[&Arc<LayoutModule>], [error, not_found]: &[Option<Arc<Boundary>>; 2]| {
        let mut route = Route::new(pattern);
        route.page = Some(PageModule::new(Arc::new(|_r, _p| Box::pin(async { Ok(Value::html("<p>the page</p>")) }))));
        route.layouts = layouts.iter().map(|&l| l.clone()).collect();
        (route.error, route.not_found) = (error.clone(), not_found.clone());
        route
    };
    let mut users = route(&format!("{folder}/users"), &[&root, &admin], &of_admin);
    if let Some(page) = &mut users.page {
        page.guard = parts.page.map(|say| load("page guard".into(), say));
        page.load = parts.load.map(|say| load("page loader".into(), say));
        page.action = Some(load("page action".into(), GO_ON));
        if parts.hangs {
            page.guard = Some(load_fn(|_ctx: Arc<Ctx>| std::future::pending::<fyrqo::Result<Value>>()));
        }
    }
    if parts.hangs {
        users.rules = rule_set(r#"{"page":{"timeout":5,"from":{"timeout":"page"}},"methods":{}}"#);
    }
    let fallback = |pattern: &str, [error, not_found]: &[Option<Arc<Boundary>>; 2]| Fallback {
        pattern: pattern.into(),
        error: error.clone(),
        not_found: not_found.clone(),
    };
    let reported = calls.clone();
    let mut b = App::builder()
        .route(route("/", &[&root], &of_root))
        .route(users)
        .route(route(&format!("{folder}/team/list"), &[&root, &admin, &team], &of_team))
        .fallback(fallback(&format!("{folder}/team"), &of_team))
        .fallback(fallback(folder, &of_admin))
        .fallback(fallback("/", &of_root))
        .audit(error_fn(|_| async { Ok(Value::Undefined) }))
        .on_error(error_fn(move |v| {
            let line = format!("{} {}", v.get("where").to_js_string(), v.get("status").to_js_string());
            reported.lock().unwrap().push(line);
            async { Ok(Value::Undefined) }
        }));
    if let Some(say) = parts.handle {
        b = b.hooks(Arc::new(move |ctx, next| {
            Box::pin(async move {
                say(&ctx)?;
                Ok(next.resolve(ctx).await)
            })
        }));
    }
    if let Some(say) = parts.plugin {
        b = b.plugin(Arc::new(Gate(say)));
    }
    if let Some(say) = parts.before {
        b = b.before(check("app before".into(), say));
    }
    if parts.translated {
        b = b.options(fyrqo::serde_json::from_str(TRANSLATED).unwrap());
    }
    if parts.after {
        b = b.after(after_fn(|ctx: Arc<Ctx>, mut r: Response| async move {
            let found = format!("{} sent {}", ctx.local("user").to_js_string(), ctx.text().await?);
            r.headers_mut().insert("x-after", found.parse().unwrap());
            Ok(r)
        }));
    }
    b.build().unwrap()
}

struct Seen {
    status: u16,
    location: Option<String>,
    cache: Option<String>,
    body: String,
    calls: Vec<String>,
}

impl Seen {
    /// The error page it is (`admin-error 403`), and the layouts drawn around it.
    fn shown(&self) -> String {
        let Some((label, status)) = self.body.split_once("<p>").and_then(|(_, page)| page.split_once(' ')) else {
            return format!("{} plain", self.status);
        };
        assert!(status.starts_with(&self.status.to_string()), "{}", self.body);
        let around = ["root", "admin", "team"].into_iter().filter(|name| self.body.contains(&format!("<{name}>")));
        around.map(String::from).chain([format!("{label} {}", self.status)]).collect::<Vec<_>>().join(" > ")
    }

    /// Nothing of what the guarded layouts load is in the answer, and their loaders did not run.
    fn nothing_of_them(&self) -> &Self {
        assert!(!SECRETS.iter().any(|secret| self.body.contains(secret)), "{}", self.body);
        let ran = self.calls.iter().any(|call| ["admin loader", "team loader"].contains(&call.as_str()));
        assert!(!ran, "{:?}", self.calls);
        self
    }
}

fn ask_on(platform: Arc<dyn Platform>, parts: Parts, path: &str, headers: &[(&str, &str)]) -> Seen {
    let mut request = fyrqo::http::Request::builder().uri(format!("http://site.test{path}"));
    for (name, value) in [("accept", "text/html")].iter().chain(headers) {
        request = request.header(*name, *value);
    }
    ask_with(request, platform, parts)
}

fn ask_with(request: fyrqo::http::request::Builder, platform: Arc<dyn Platform>, parts: Parts) -> Seen {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let app = site(parts, &calls);
    block_on(async {
        let r = app.fetch(request.body(Body::Empty).unwrap(), platform).await;
        let header = |name: &str| r.headers().get(name).map(|v| v.to_str().unwrap().to_string());
        let (status, location, cache) = (r.status().as_u16(), header("location"), header("cache-control"));
        let body = String::from_utf8(r.into_body().bytes(None).await.unwrap().to_vec()).unwrap();
        Seen { status, location, cache, body, calls: calls.lock().unwrap().clone() }
    })
}

/// Asks an app for a page as a visitor's browser does, and as an admin's.
fn visitor(parts: Parts, path: &str) -> Seen {
    ask_on(Arc::new(TestPlatform::default()), parts, path, &[])
}
fn admin(parts: Parts, path: &str) -> Seen {
    ask_on(Arc::new(TestPlatform::default()), parts, path, &[("x-user", "admin")])
}

fn guarded(say: Say) -> Folder {
    Folder { guard: Some(say), ..Folder::default() }
}
fn hooked(say: Say) -> Folder {
    Folder { before: Some(say), ..Folder::default() }
}

#[test]
fn a_refused_visitor_gets_the_error_page_above_the_folder() {
    for (i, (refuse, status)) in REFUSALS.into_iter().enumerate() {
        // `false` refuses from a guard only.
        for folder in [Some(guarded(refuse)), (i > 0).then_some(hooked(refuse))].into_iter().flatten() {
            let parts = Parts { admin: folder, ..Parts::default() };
            let seen = visitor(parts, "/admin/users");
            assert_eq!(seen.nothing_of_them().shown(), format!("root > root-error {status}"));
            assert_eq!(seen.cache.as_deref(), Some("no-store"));
            assert_eq!(seen.calls[1..], ["root loader"]);
            assert_eq!(admin(parts, "/admin/users").status, 200);
        }
    }
    for folder in [guarded(TO_LOGIN), hooked(TO_LOGIN)] {
        let seen = visitor(Parts { admin: folder, ..Parts::default() }, "/admin/users");
        assert_eq!((seen.status, seen.location.as_deref(), seen.body.as_str()), (303, Some("/login"), ""));
        assert_eq!(seen.calls.len(), 1);
    }
}

#[test]
fn an_inner_folder_refuses_the_outer_one_that_let_them_in_answers() {
    let parts = Parts { admin: guarded(ADMINS), team: guarded(NOBODY), ..Parts::default() };
    let inside = admin(parts, "/admin/team/list");
    assert_eq!(inside.shown(), "root > admin > admin-error 403");
    assert!(inside.body.contains(SECRETS[0]) && !inside.body.contains(SECRETS[1]), "{}", inside.body);
    assert_eq!(inside.calls, ["admin guard", "team guard", "admin guard", "root loader", "admin loader"]);
    assert_eq!(visitor(parts, "/admin/team/list").nothing_of_them().shown(), "root > root-error 403");
}

#[test]
fn no_layout_lets_them_in_the_page_at_the_root_on_its_own_else_a_plain_answer() {
    let everywhere = Parts { root: guarded(NOBODY), admin: guarded(NOBODY), ..Parts::default() };
    let seen = visitor(everywhere, "/admin/users");
    assert_eq!((seen.shown().as_str(), seen.calls), ("root-error 403", vec!["root guard".to_string()]));
    let bare = Parts { admin: guarded(NOBODY), bare: true, ..Parts::default() };
    assert_eq!(visitor(bare, "/admin/users").nothing_of_them().shown(), "403 plain");
}

#[test]
fn the_outer_layouts_get_the_params_of_the_folder_the_page_is_in() {
    let parts = Parts { folder: Some("/orgs/[org]"), admin: guarded(NOBODY), ..Parts::default() };
    let refused = visitor(parts, "/orgs/acme/users");
    assert_eq!(refused.shown(), "root > root-error 403");
    // The root layout's loader is not told the org. The page is told its request's params, as ever.
    assert!(refused.body.contains("<root>menu []<p>root-error 403 (org=acme)</p>"), "{}", refused.body);
}

#[test]
fn at_an_address_without_a_route_the_guards_answer_is_not_sent() {
    for refuse in REFUSALS.into_iter().map(|(say, _)| say).chain([TO_LOGIN]) {
        let parts = Parts { admin: guarded(refuse), ..Parts::default() };
        let seen = visitor(parts, "/admin/xyz");
        assert_eq!(seen.nothing_of_them().shown(), "root > root-404 404");
        assert_eq!((&seen.location, seen.cache.as_deref()), (&None, Some("no-store")));
        let seen = admin(parts, "/admin/xyz");
        assert_eq!(seen.shown(), "root > admin > admin-404 404");
        assert!(seen.body.contains(SECRETS[0]));
    }
    // A hook's `locals` are there for the loader.
    let ada: Say = |ctx| TO_LOGIN(ctx).and_then(|_| ADA(ctx));
    let parts = Parts { admin: hooked(ada), ..Parts::default() };
    assert_eq!(visitor(parts, "/admin/xyz").nothing_of_them().shown(), "root > root-404 404");
    assert!(admin(parts, "/admin/xyz").body.contains(&format!("<admin>{} for Ada", SECRETS[0])));
}

#[test]
fn the_headers_and_cookies_a_check_sets_are_sent_whoever_it_lets_in() {
    let says: Say = |ctx| {
        ctx.set_header("x-asked", "yes");
        ctx.set_cookie("seen", "1", &Value::Undefined);
        ADMINS(ctx)
    };
    let app = site(Parts { admin: guarded(says), ..Parts::default() }, &Arc::default());
    for user in ["visitor", "admin"] {
        let request = fyrqo::http::Request::builder().uri("http://site.test/admin/xyz").header("accept", "text/html");
        let request = request.header("x-user", user).body(Body::Empty).unwrap();
        let r = block_on(app.fetch(request, Arc::new(TestPlatform::default())));
        let sent = |name: &str| r.headers().get(name).map_or("", |v| v.to_str().unwrap());
        assert_eq!((r.status().as_u16(), sent("x-asked")), (404, "yes"), "{user}");
        assert!(sent("set-cookie").starts_with("seen=1"), "{user}: {}", sent("set-cookie"));
    }
}

#[test]
fn it_asks_what_a_page_there_would_be_asked_in_its_order_once_for_each_folder() {
    let parts = Parts {
        before: Some(GO_ON),
        root: hooked(GO_ON),
        admin: Folder { guard: Some(ADMINS), before: Some(GO_ON), markup: false },
        team: guarded(NOBODY),
        ..Parts::default()
    };
    let seen = admin(parts, "/admin/team/xyz");
    assert_eq!(seen.shown(), "root > admin > admin-404 404");
    // The team's page first, then the admins' own.
    let way = ["app before", "root before", "admin guard", "admin before"];
    assert_eq!(seen.calls, [&way[..], &["team guard"], &way, &["root loader", "admin loader"]].concat());
    let seen = visitor(parts, "/admin/team/xyz");
    assert_eq!(seen.shown(), "root > root-404 404");
    assert_eq!(seen.calls, [&way[..3], &way[..3], &way[..2], &["root loader"]].concat());
    // On a route: the page's own guard refuses, and what the layouts ask is asked again for its error page.
    let own = Parts { page: Some(NOBODY), team: Folder::default(), ..parts };
    let seen = admin(own, "/admin/users");
    assert_eq!(seen.shown(), "root > admin > admin-error 403");
    assert_eq!(seen.calls, [&way[..], &["page guard"], &way, &["root loader", "admin loader"]].concat());
}

#[test]
fn the_checks_get_the_folder_and_its_params() {
    let acme: Say = |ctx| {
        let v = ctx.to_value();
        let route = v.get("route").get("id").to_js_string();
        Ok(Value::Bool(route == "/orgs/[org]" && ctx.param("org") == Some("a b")))
    };
    let parts = Parts { folder: Some("/orgs/[org]"), admin: guarded(acme), ..Parts::default() };
    let seen = visitor(parts, "/orgs/a%20b/xyz");
    assert_eq!(seen.shown(), "root > admin > admin-404 404");
    assert!(seen.body.contains(&format!("<admin>{} [org=a b]<p>admin-404 404 (org=a b)</p>", SECRETS[0])));
    assert_eq!(visitor(parts, "/orgs/other/xyz").nothing_of_them().shown(), "root > root-404 404");
    // An address the folder cannot read its params from is not in it.
    assert_eq!(visitor(parts, "/orgs/%E0/users").nothing_of_them().shown(), "root > root-error 400");
}

#[test]
fn a_page_that_a_locale_does_not_have_is_an_address_without_a_route() {
    let parts = Parts { admin: guarded(ADMINS), translated: true, ..Parts::default() };
    assert_eq!(admin(parts, "/admin/users").status, 200);
    assert_eq!(visitor(parts, "/es/admin/users").nothing_of_them().shown(), "root > root-404 404");
    let seen = admin(parts, "/es/admin/users");
    assert_eq!(seen.shown(), "root > admin > admin-404 404");
    assert_eq!(seen.calls, ["admin guard", "root loader", "admin loader"]);
}

#[test]
fn a_request_that_was_let_in_gets_the_error_pages_of_its_folder() {
    let folder = Folder { guard: Some(ADMINS), before: Some(GO_ON), markup: false };
    let missing = Parts { admin: folder, load: Some(|_| Err(not_found())), ..Parts::default() };
    let seen = admin(missing, "/admin/users");
    assert_eq!(seen.shown(), "root > admin > admin-404 404");
    assert_eq!(seen.calls.iter().filter(|call| call.ends_with("guard") || call.ends_with("before")).count(), 2);
}

#[test]
fn a_check_that_fails_lets_nobody_in() {
    let broken: Say = |_| Err(other("the database is down"));
    for folder in [guarded(broken), hooked(broken)] {
        let parts = Parts { admin: folder, ..Parts::default() };
        let page = visitor(parts, "/admin/users");
        assert_eq!(page.nothing_of_them().shown(), "root > root-error 500");
        assert!(page.calls.contains(&"request 500".into()), "{:?}", page.calls);
        // Asked for the error page alone, its failure is the error page's: the answer is still the 404.
        let missing = visitor(parts, "/admin/xyz");
        assert_eq!(missing.nothing_of_them().shown(), "root > root-404 404");
        assert!(missing.calls.contains(&"error-page 404".into()), "{:?}", missing.calls);
    }
}

#[test]
fn what_comes_before_the_layouts_refuses_no_layout_that_loads_data_is_drawn() {
    let ways = [
        Parts { handle: Some(CLOSED), ..Parts::default() },
        Parts { before: Some(CLOSED), ..Parts::default() },
        Parts { plugin: Some(CLOSED), ..Parts::default() },
    ];
    let markup = Folder { markup: true, ..Folder::default() };
    for (i, parts) in ways.into_iter().enumerate() {
        for path in ["/admin/users", "/admin/xyz"] {
            let seen = visitor(parts, path);
            assert!(["root-error 403", "root-404 404"].contains(&seen.shown().as_str()), "{i}: {}", seen.body);
            assert!(!seen.calls.iter().any(|call| call.ends_with("loader")), "{i}: {:?}", seen.calls);
        }
        assert!(visitor(parts, "/").body.contains("<root>menu"), "{i}");
        // Layouts of markup alone are drawn as before.
        let seen = visitor(Parts { root: markup, admin: markup, ..parts }, "/admin/users");
        assert_eq!(seen.shown(), "root > admin > admin-error 403", "{i}");
    }
    let open = Parts { before: Some(GO_ON), ..Parts::default() };
    assert_eq!(visitor(open, "/xyz").calls, ["app before", "root loader"]);
    let seen = visitor(Parts { root: markup, admin: markup, ..open }, "/admin/xyz");
    assert_eq!((seen.shown().as_str(), seen.calls.len()), ("root > admin > admin-404 404", 0));
}

/// The `after` hooks run on the refused request's own context, whatever copies the hooks around the page ran with.
#[test]
fn the_after_hooks_find_the_request_as_its_hooks_left_it() {
    let parts = Parts { before: Some(ADA), admin: guarded(NOBODY), after: true, ..Parts::default() };
    let request = fyrqo::http::Request::post("http://site.test/admin/users").header("accept", "text/html");
    let request = request.body(Body::from("a draft")).unwrap();
    let r = block_on(site(parts, &Arc::default()).fetch(request, Arc::new(TestPlatform::default())));
    assert_eq!((r.status().as_u16(), r.headers()["x-after"].to_str().unwrap()), (403, "Ada sent a draft"));
}

#[test]
fn a_timeout_that_ends_a_check_asks_nothing_more() {
    let parts = Parts { before: Some(GO_ON), hangs: true, ..Parts::default() };
    let seen = ask_on(Arc::new(Late), parts, "/admin/users", &[]);
    assert_eq!((seen.shown().as_str(), seen.calls), ("root-error 504", vec!["app before".to_string()]));
}

#[test]
fn a_client_navigation_and_a_prerendered_page_get_the_same() {
    let parts = Parts { admin: guarded(ADMINS), ..Parts::default() };
    for (path, page) in [("/admin/users", "root > root-error 403"), ("/admin/xyz", "root > root-404 404")] {
        let asked =
            || fyrqo::http::Request::builder().uri(format!("http://site.test{path}")).header("accept", "text/html");
        for request in [asked().header(fyrqo::defaults::NAV_HEADER, "1"), asked().extension(fyrqo::ctx::Prerender)] {
            let seen = ask_with(request, Arc::new(TestPlatform::default()), parts);
            assert_eq!(seen.nothing_of_them().shown(), page);
        }
    }
}
