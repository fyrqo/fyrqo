//! Who sees what a folder's layouts show, like `packages/fyrqo/src/server/access.ts`. A layout that keeps something (a
//! loader, a guard, `before` hooks) is drawn only for a request that was let in: by what comes before the layouts
//! (`handle`, the plugins, the app's `before` hooks), and by the checks of that layout and those around it. A route
//! asks before it renders. An error page asks what a page in its folder would be asked, unless the request was.

use super::{BeforeFn, Inner, LayoutModule, LoadFn};
use crate::router::Params;
use crate::{Ctx, Error, Response};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
#[cfg(feature = "renderer")]
use {
    super::{AnsweredBy, Boundary, Fallback, Leaf, Route, before_result, race, wants_page},
    crate::answers::decision,
    crate::js::Value,
    crate::router::PrefixMatcher,
    crate::spec::{RouteRuleSet, RouteRules},
    std::future::Future,
};

/// One thing a request is asked: a guard, or a `before` hook, which may also add to `ctx.locals`.
pub(super) enum Check {
    Guard(LoadFn),
    Before(BeforeFn),
}

/// What is asked on the way through these layouts to a page or endpoint, whose `guard` and `before` come last. From the
/// outside in: the app's `before` hooks, then each layout's guard and its hooks. So each finds on `ctx.locals` what the
/// hooks around it put there, and nothing of a folder runs before the guard of that folder.
pub(super) fn checks_of(
    app: &[BeforeFn],
    layouts: &[Arc<LayoutModule>],
    guard: Option<&LoadFn>,
    before: &[BeforeFn],
) -> Vec<Check> {
    let mut checks: Vec<Check> = app.iter().cloned().map(Check::Before).collect();
    let mut add = |guard: Option<&LoadFn>, before: &[BeforeFn]| {
        checks.extend(guard.cloned().map(Check::Guard));
        checks.extend(before.iter().cloned().map(Check::Before));
    };
    for l in layouts {
        add(l.guard.as_ref(), &l.before);
    }
    add(guard, before);
    checks
}

/// How far a request came through what its route asks. An error page shows no more than that allows.
#[derive(Default)]
pub(crate) struct Access {
    /// What comes before the checks (the plugins) let it in.
    entered: AtomicBool,
    asked: AtomicUsize,
    /// One fewer than `asked` while a check runs, and once one refused or failed.
    passed: AtomicUsize,
    /// Its time is up (`timeout`), or a rule refused it: nothing more is asked.
    over: AtomicBool,
    /// What the checks said about each folder (`ctx.route.id`), from the first error page on.
    #[cfg(feature = "renderer")]
    said: Mutex<Option<Vec<Said>>>,
    /// The rate limits counted at an address without a route.
    #[cfg(feature = "renderer")]
    counted: Mutex<Vec<String>>,
}

/// What a check, by its address, said about a folder.
#[cfg(feature = "renderer")]
struct Said {
    folder: Option<Arc<str>>,
    check: usize,
    passed: bool,
}

impl Access {
    /// The request is about to meet the checks.
    pub(crate) fn enter(&self) {
        self.entered.store(true, Relaxed);
    }
    /// A check is asked.
    pub(crate) fn ask(&self) {
        self.asked.fetch_add(1, Relaxed);
    }
    /// It let the request in.
    pub(crate) fn pass(&self) {
        self.passed.fetch_add(1, Relaxed);
    }
    /// The request's time is up: one still at its checks was not let in.
    pub(crate) fn end(&self) {
        self.over.store(true, Relaxed);
    }
}

impl Inner {
    /// The answer at an address without a route, where nothing was asked yet: `e` says why there is none. With plugins
    /// the request was not let in either: they run for routes only, and any of them may refuse a request.
    pub(super) async fn answer_elsewhere(self: &Arc<Self>, e: Error, base: Arc<Ctx>) -> Response {
        // Who else has the request goes on with what is left on it.
        let others = (Arc::strong_count(&base) > 1).then(|| base.clone());
        let ctx = base.into_routed(Params::new(), None);
        if self.plugins.is_empty() {
            ctx.access.enter();
        }
        let mut answer = self.from_thrown(e, &ctx, None).await;
        kept_nowhere(&mut answer);
        if let Some(others) = &others {
            hand_back(&ctx, others);
        }
        answer
    }
}

/// An answer at an address without a route may be for a built file of the release that another instance runs. A cache in
/// front of the app would keep its 404 for minutes, also once this instance has the file.
pub(super) fn kept_nowhere(answer: &mut Response) {
    answer.headers_mut().insert(http::header::CACHE_CONTROL, http::HeaderValue::from_static("no-store"));
}

/// Whether a layout has something that is not for everybody. One without any of these is markup.
#[cfg(feature = "renderer")]
fn keeps(l: &LayoutModule) -> bool {
    l.load.is_some() || l.guard.is_some() || !l.before.is_empty()
}

#[cfg(feature = "renderer")]
impl Check {
    /// Its address: the layouts of a route and those of the error pages around it are the same `Arc`s.
    fn key(&self) -> usize {
        match self {
            Check::Guard(f) => Arc::as_ptr(f).cast::<()>().addr(),
            Check::Before(f) => Arc::as_ptr(f).cast::<()>().addr(),
        }
    }
}

/// A folder of `src/routes` with the error pages it has: its own, or the nearest above it.
#[cfg(feature = "renderer")]
pub(super) struct Folder {
    /// Its path under `src/routes`, as a route's id; `/` for the root.
    id: String,
    test: PrefixMatcher,
    /// Those its layouts give a page in it.
    rules: RouteRuleSet,
    pages: Fallback,
}

#[cfg(feature = "renderer")]
impl Folder {
    pub(super) fn new((id, rules, pages): (Option<String>, RouteRuleSet, Fallback)) -> Self {
        // Without one, the path its pattern says.
        let path = id.as_ref().unwrap_or(&pages.pattern).trim_start_matches('/');
        let id = if path.is_empty() { "/" } else { path }.to_string();
        Folder { id, test: PrefixMatcher::new(&pages.pattern), rules, pages }
    }

    /// The folders a route is in, its own first. By their files: a group's URL is that of the folder around it.
    pub(super) fn of<'a>(route: &Route, all: &'a [Folder]) -> Vec<&'a Folder> {
        let path = route.id.trim_start_matches('/');
        let inside = |f: &&Folder| {
            f.id == "/" || path.strip_prefix(f.id.as_str()).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        };
        let mut folders: Vec<&Folder> = all.iter().filter(inside).collect();
        folders.sort_by_key(|f| std::cmp::Reverse(f.id.len()));
        folders
    }

    /// The folders an address without a route falls under, nearest first.
    pub(super) fn at<'a>(path: &str, all: &'a [Folder]) -> Vec<&'a Folder> {
        all.iter().filter(|f| f.test.params(path).is_some()).collect()
    }
}

/// The error pages to draw for a request, nearest first and each once, with the folder it is in: the outermost that has
/// it. `own`: the route's, which an app without folders has alone.
#[cfg(feature = "renderer")]
pub(super) fn pages_of<'a>(
    own: Option<&Arc<Boundary>>,
    folders: &[&'a Folder],
    pick: impl Fn(&Fallback) -> Option<Arc<Boundary>>,
) -> Vec<(Arc<Boundary>, Option<&'a Folder>)> {
    let mut found: Vec<(Arc<Boundary>, Option<&Folder>)> = own.map(|page| (page.clone(), None)).into_iter().collect();
    for folder in folders {
        let Some(page) = pick(&folder.pages) else { continue };
        match found.iter_mut().find(|(known, _)| Arc::ptr_eq(known, &page)) {
            Some((_, home)) if home.is_none_or(|h| folder.id.len() < h.id.len()) => *home = Some(folder),
            Some(_) => {}
            None => found.push((page, Some(folder))),
        }
    }
    found
}

/// The error page at the root, if one of these folders is it.
#[cfg(feature = "renderer")]
pub(super) fn root_of(folders: &[&Folder], pick: impl Fn(&Fallback) -> Option<Arc<Boundary>>) -> Option<Arc<Boundary>> {
    folders.iter().find(|f| f.id == "/").and_then(|f| pick(&f.pages))
}

/// `ctx` (or the copy of it the folder before got) as a page in the folder of an error page gets it: that folder's
/// params and pattern. Without a folder, the route's own.
#[cfg(feature = "renderer")]
pub(super) fn at_home(before: &Arc<Ctx>, ctx: &Ctx, folder: Option<&Folder>) -> Arc<Ctx> {
    let Some(f) = folder else { return before.routed(ctx.params.clone(), ctx.route_id.clone()) };
    let params = match ctx.route_id {
        Some(_) => f.test.of(&ctx.params),
        None => f.test.params(ctx.path()).unwrap_or_default(),
    };
    before.routed(params, Some(Arc::from(f.pages.pattern.as_str())))
}

fn copy<T: Clone>(from: &Mutex<T>, to: &Mutex<T>) {
    if !std::ptr::eq(from, to)
        && let (Ok(from), Ok(mut to)) = (from.lock(), to.lock())
    {
        to.clone_from(&from);
    }
}

/// Gives the request what the hooks left on a copy of it, and its body back when no hook read it: its `after` hooks,
/// or the rest of `handle`, are still to come.
pub(super) fn hand_back(from: &Ctx, ctx: &Ctx) {
    copy(&from.locals, &ctx.locals);
    copy(&from.derived, &ctx.derived);
    copy(&from.extensions, &ctx.extensions);
    if let (Ok(mut from), Ok(mut to)) = (from.body.lock(), ctx.body.lock()) {
        *to = from.take();
    }
}

/// The context an error page is drawn with: `params`, and what the hooks left on `at`, the copy they ran with.
#[cfg(feature = "renderer")]
pub(super) fn drawn_with(ctx: &Ctx, at: &Arc<Ctx>, params: Params) -> Arc<Ctx> {
    let page = at.routed(params, ctx.route_id.clone());
    hand_back(&page, ctx);
    page
}

/// What a request's checks said, for the error page in place of its answer.
#[cfg(feature = "renderer")]
pub(super) struct Admission<'a> {
    app: &'a Inner,
    ctx: &'a Ctx,
    status: u16,
    /// Whether every check of its route let the request in.
    pub(super) admitted: bool,
    /// The check that refused the request itself, or failed: it is not asked again.
    refused: Option<usize>,
}

#[cfg(feature = "renderer")]
impl<'a> Admission<'a> {
    pub(super) fn of(app: &'a Inner, status: u16, ctx: &'a Ctx, route: Option<&Route>) -> Self {
        let checks: Vec<usize> = route.map_or_else(Vec::new, |r| {
            let Leaf { guard, before, .. } = Leaf::of(r, wants_page(r, ctx));
            checks_of(&app.before, &r.layouts, guard, before).iter().map(Check::key).collect()
        });
        let access = &ctx.access;
        let (asked, passed) = (access.asked.load(Relaxed), access.passed.load(Relaxed));
        if let Ok(mut said) = access.said.lock() {
            // About its own route they were asked on the way.
            said.get_or_insert_with(|| {
                let own = checks.iter().take(passed);
                own.map(|check| Said { folder: ctx.route_id.clone(), check: *check, passed: true }).collect()
            });
        }
        Admission {
            app,
            ctx,
            status,
            admitted: route.is_some() && access.entered.load(Relaxed) && passed >= checks.len(),
            refused: checks.iter().take(asked).nth(passed).copied(),
        }
    }

    /// Whether the request may see an error page inside `layouts`: when these would let it in to a page in the folder
    /// that `at.route_id` names. They are asked as for a page there, and their answer is not sent. A check may go by the
    /// folder, so what it said counts for that folder alone, and what its hooks put on `locals` goes when the folder is
    /// closed. A check that refused the request itself, or failed, is not asked again, and nothing is asked of a
    /// request refused before any check.
    pub(super) async fn may_show(
        &self,
        layouts: &[Arc<LayoutModule>],
        folder: Option<&Folder>,
        at: &mut Arc<Ctx>,
    ) -> bool {
        if !layouts.iter().any(|l| keeps(l)) {
            return true;
        }
        let access = &self.ctx.access;
        if !access.entered.load(Relaxed) || (!self.admitted && access.over.load(Relaxed)) {
            return false;
        }
        let checks = checks_of(&self.app.before, layouts, None, &[]);
        let said: Vec<Option<bool>> = checks.iter().map(|check| self.said(check.key(), at)).collect();
        // Nothing more is asked for layouts that are closed.
        if said.contains(&Some(false)) {
            return false;
        }
        if !said.contains(&None) {
            return true;
        }
        let mut timeout = None;
        if let Some(folder) = folder.filter(|_| self.ctx.route_id.is_none()) {
            let Some(rules) = self.rules_first(folder, at).await else { return false };
            timeout = rules.timeout;
        }
        let asking = self.ask_all(&checks, at);
        let let_in = match timeout {
            None => asking.await,
            Some(ms) => race(asking, at.platform.sleep(ms)).await.unwrap_or_else(|| {
                access.end();
                false
            }),
        };
        if !let_in {
            copy(&self.ctx.locals, &at.locals);
            copy(&self.ctx.extensions, &at.extensions);
        }
        let_in
    }

    /// At an address without a route, the rules a page in `folder` would have. They come before what is asked for it:
    /// the rate limits, each counted once, and `bodyLimit`. `None` for a request past one of them.
    async fn rules_first(&self, folder: &Folder, at: &mut Arc<Ctx>) -> Option<Arc<RouteRules>> {
        let rules = Arc::new(self.app.rules_in(folder.rules.page.as_ref(), self.ctx.path().into()));
        let mut limits = self.app.limits_of(self.ctx, &rules);
        if let Ok(mut counted) = self.ctx.access.counted.lock() {
            limits.retain(|(name, _)| !counted.contains(name));
            counted.extend(limits.iter().map(|(name, _)| name.clone()));
        }
        let limited = match self.app.rate_limited(&limits, &folder.id, at).await {
            Ok(limited) => limited.is_some(),
            Err(e) => {
                self.report(&e, at);
                true
            }
        };
        if limited || Inner::over_body_limit(&rules, self.ctx) {
            self.ctx.access.end();
            return None;
        }
        // A body without `Content-Length` is cut at the limit when a check reads it.
        if let Some(at) = Arc::get_mut(at) {
            at.answered_as = Some(Arc::new(AnsweredBy::with(rules.clone())));
        }
        Some(rules)
    }

    async fn ask_all(&self, checks: &[Check], at: &Arc<Ctx>) -> bool {
        for check in checks {
            let ask = async {
                Ok(match check {
                    Check::Guard(guard) => !matches!(decision(guard(at.clone()).await?).await?, Value::Bool(false)),
                    Check::Before(hook) => before_result(hook(at.clone()).await?, at).await?.is_none(),
                })
            };
            if !self.passes(check.key(), ask, at).await {
                return false;
            }
        }
        true
    }

    /// What a check said about the folder of `at`, if it was asked.
    fn said(&self, check: usize, at: &Ctx) -> Option<bool> {
        if self.refused == Some(check) {
            return Some(false);
        }
        let said = self.ctx.access.said.lock().ok()?;
        let one = said.iter().flatten().find(|s| s.check == check && s.folder == at.route_id)?;
        Some(one.passed)
    }

    /// What a check said, else what it says now. One that fails, rather than answers, is reported.
    async fn passes(&self, check: usize, ask: impl Future<Output = crate::Result<bool>>, at: &Arc<Ctx>) -> bool {
        if let Some(said) = self.said(check, at) {
            return said;
        }
        let passed = ask.await.unwrap_or_else(|e| {
            self.report(&e, at);
            false
        });
        if let Ok(mut said) = self.ctx.access.said.lock() {
            said.get_or_insert_default().push(Said { folder: at.route_id.clone(), check, passed });
        }
        passed
    }

    fn report(&self, e: &crate::Error, at: &Arc<Ctx>) {
        if e.status().is_none() {
            let label = "a check around the error page failed";
            self.app.report(&e.to_string(), at, "error-page", self.status, label);
        }
    }
}
