//! Which steps of `app/serve.rs` have work for a route.

use super::access::checks_of;
use super::{Inner, Leaf, Route, answers};
use crate::spec::RouteRules;

/// Which steps have work for a route's page or method. What the build and the config know of it decides, so it is found
/// once: a request goes past the others without a look.
#[derive(Clone, Copy, Default)]
pub(crate) struct Way {
    /// Its query has a schema.
    pub(super) search: bool,
    /// Something may refuse the request before the handler: a rate limit, a credential to show, a size, a plugin, a
    /// guard, a `before` hook.
    pub(super) asks: bool,
    /// The handler's input or answer is looked at: a schema, codecs, `cache`.
    pub(super) checks: bool,
    /// Something is done with the answer: an `after` hook, a plugin, a header that says what it depends on.
    pub(super) ends: bool,
    /// It is an endpoint's handler and nothing else: none of the others, no copy kept, no page beside it.
    pub(super) alone: bool,
    /// Its rules put nothing on the answer.
    pub(super) silent: bool,
}

impl Inner {
    /// The [`Way`] of a route's page (`page`), or of one of its methods, with these rules.
    pub(super) fn way(&self, route: &Route, page: bool, method: &str, rules: &RouteRules) -> Way {
        let op = self.operations.get(method, route).filter(|_| answers(route, method));
        let limits = rules.rate_limit.is_some() || self.options.rate_limit.as_ref().is_some_and(|all| !all.is_empty());
        let asked = |page: bool| {
            let Leaf { guard, before, .. } = Leaf::of(route, page);
            !checks_of(&self.before, &route.layouts, guard, before).is_empty()
        };
        let after = |page: bool| !Leaf::of(route, page).after.is_empty();
        let both = |has: &dyn Fn(bool) -> bool| has(true) || has(false);
        #[cfg(feature = "security-headers")]
        let watched = self.monitor.is_some();
        #[cfg(not(feature = "security-headers"))]
        let watched = false;
        let mut way = Way {
            search: self.operations.get("SEARCH", route).is_some(),
            asks: limits
                || rules.body_limit.is_some()
                || !self.plugins.is_empty()
                || (!page && self.credentials_of(route, method).is_some())
                || both(&asked),
            checks: op.is_some() || self.codecs.is_some() || rules.cache.is_some(),
            ends: !self.after.is_empty()
                || route.layouts.iter().any(|l| !l.after.is_empty())
                || both(&after)
                || !self.plugins.is_empty()
                || op.is_some_and(|op| op.op.deprecation.is_some() || op.op.sunset.is_some())
                || self.options.api.as_ref().is_some_and(|api| api.version.is_some())
                || (route.page.is_some() && (self.i18n.is_some() || answers(route, "GET")))
                || watched,
            alone: false,
            silent: rules.cors.is_none() && rules.headers.is_none() && super::ruled::kept_from_caches(rules).is_none(),
        };
        way.alone = answers(route, method)
            && route.page.is_none()
            && !(way.search || way.asks || way.checks)
            && rules.revalidate.is_none()
            && Leaf::of(route, false).idempotent.is_none();
        way
    }
}

#[cfg(test)]
mod tests {
    use super::Way;
    use crate::app::{App, AppBuilder, Before, BeforeFn, EndpointModule, LayoutModule, PageModule, Route, rule_set};
    use crate::js::Value;
    use std::sync::Arc;

    struct Quiet;
    impl crate::plugin::Plugin for Quiet {
        fn name(&self) -> &'static str {
            "quiet"
        }
    }

    fn endpoint() -> EndpointModule {
        let mut module = EndpointModule::default();
        let answer: crate::app::HandlerFn = Arc::new(|_| Box::pin(async { Ok(crate::text("ok", 200)) }));
        module.handlers.insert("GET".into(), answer);
        module
    }

    fn page() -> PageModule {
        PageModule::new(Arc::new(|_, _| Box::pin(async { Ok(Value::Null) })))
    }

    fn layout() -> LayoutModule {
        LayoutModule {
            render: page().render,
            load: None,
            head: None,
            guard: None,
            before: Vec::new(),
            after: Vec::new(),
        }
    }

    fn guard() -> crate::app::LoadFn {
        Arc::new(|_| Box::pin(async { Ok(Value::Null) }))
    }

    fn before() -> BeforeFn {
        Arc::new(|_| Box::pin(async { Ok(Before::Next(Value::Null)) }))
    }

    fn after() -> crate::app::AfterFn {
        Arc::new(|_, answer| Box::pin(async { Ok(answer) }))
    }

    /// `/r` with this change to its route and to its app.
    fn way(asked: bool, route: impl FnOnce(&mut Route), app: impl FnOnce(AppBuilder) -> AppBuilder) -> Way {
        let mut r = Route::new("/r");
        route(&mut r);
        let inner = app(App::builder().route(r)).build().expect("an app").inner;
        let (route, _) = inner.matcher.find("/r").expect("a path").expect("a route");
        // As `answer_by` finds them for a request.
        let rules = inner.rules_at(Some(route), asked, "GET", "/r".into());
        inner.way(route, asked, "GET", &rules)
    }

    fn of_endpoint(change: impl FnOnce(&mut EndpointModule)) -> Way {
        let set = |r: &mut Route| {
            let mut module = endpoint();
            change(&mut module);
            r.endpoint = Some(module);
        };
        way(false, set, |app| app)
    }

    fn of_page(change: impl FnOnce(&mut PageModule)) -> Way {
        let set = |r: &mut Route| {
            let mut module = page();
            change(&mut module);
            r.page = Some(module);
        };
        way(true, set, |app| app)
    }

    fn of_layout(change: impl FnOnce(&mut LayoutModule)) -> Way {
        let set = |r: &mut Route| {
            let mut above = layout();
            change(&mut above);
            r.endpoint = Some(endpoint());
            r.layouts = vec![Arc::new(above)];
        };
        way(false, set, |app| app)
    }

    /// With this rule, as the build writes it for the route.
    fn of_rule(key: &str, json: &str) -> Way {
        let set = |r: &mut Route| {
            r.endpoint = Some(endpoint());
            let rule = format!(r#"{{"{key}":{json},"from":{{"{key}":"r/+server"}}}}"#);
            r.rules = rule_set(&format!(r#"{{"methods":{{"GET":{rule}}}}}"#));
        };
        way(false, set, |app| app)
    }

    fn of_app(change: impl FnOnce(AppBuilder) -> AppBuilder) -> Way {
        way(false, |r| r.endpoint = Some(endpoint()), change)
    }

    fn of_options(json: &str) -> Way {
        of_app(|app| app.options(serde_json::from_str(json).expect("options")))
    }

    fn of_operation(method: &str, json: &str) -> Way {
        let operation = serde_json::from_str(json).expect("an operation");
        of_app(|app| app.operations([(format!("{method} /r"), operation)].into()))
    }

    const I18N: &str = r#"{"i18n":{"source":"en","routing":"query","queryParam":"lang","cookie":false,
        "detect":["url"],"catalogs":{"en":[]},"locales":[{"code":"en","name":"English","dir":"ltr","plural":{"categories":["other"],"expr":"0"}}]}}"#;

    #[cfg(feature = "security-headers")]
    const WATCHED: &str = r#"{"securityReport":{"inventory":{"version":1,"build":"b","reasons":{},"routes":{},"headers":[],
        "unlisted":[]}}}"#;

    /// The steps with work, in one word each.
    fn steps(way: Way) -> String {
        let Way { search, asks, checks, ends, .. } = way;
        let all = [("search", search), ("asks", asks), ("checks", checks), ("ends", ends)];
        all.iter().filter(|(_, has)| *has).map(|(name, _)| *name).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn a_route_with_nothing_but_a_handler_passes_every_step_by() {
        let plain = of_app(|app| app);
        assert!(plain.alone && plain.silent);
        assert_eq!(steps(plain), "");
        let page = of_page(|_| {});
        assert!(!page.alone && page.silent);
        assert_eq!(steps(page), "");
        assert_eq!(steps(of_layout(|_| {})), "");
    }

    /// Every reason a request may be refused, its input read or its answer changed, each as the only one of its route.
    /// A new one belongs here and in [`super::Inner::way`]: a reason missing there is never asked.
    #[test]
    fn each_reason_alone_keeps_its_step() {
        let limit = || serde_json::from_str(r#"{"limit":1,"window":60}"#).expect("a limit");
        let reasons: Vec<(&str, Way, &str)> = vec![
            ("rateLimit of the config", of_options(r#"{"rateLimit":{"/*":{"limit":1,"window":60}}}"#), "asks"),
            ("rateLimit of the endpoint", of_endpoint(|e| e.rate_limit = Some(limit())), "asks"),
            ("rateLimit of the page", of_page(|p| p.rate_limit = Some(limit())), "asks"),
            ("rateLimit of the build's rules", of_rule("rateLimit", r#"{"rule":{"limit":1,"window":60}}"#), "asks"),
            ("bodyLimit", of_rule("bodyLimit", r#"1"#), "asks"),
            ("api.defaultSecurity", of_options(r#"{"api":{"defaultSecurity":["key"]}}"#), "asks"),
            ("security of the operation", of_operation("GET", r#"{"security":["key"]}"#), "asks checks"),
            ("a plugin", of_app(|app| app.plugin(Arc::new(Quiet))), "asks ends"),
            ("guard of the page", of_page(|p| p.guard = Some(guard())), "asks"),
            ("guard of the endpoint", of_endpoint(|e| e.guard = Some(guard())), "asks"),
            ("guard of a layout", of_layout(|l| l.guard = Some(guard())), "asks"),
            ("before of the page", of_page(|p| p.before.push(before())), "asks"),
            ("before of the endpoint", of_endpoint(|e| e.before.push(before())), "asks"),
            ("before of a layout", of_layout(|l| l.before.push(before())), "asks"),
            ("before of the app", of_app(|app| app.before(before())), "asks"),
            ("a schema", of_operation("GET", "{}"), "checks"),
            ("a schema of the query", of_operation("SEARCH", "{}"), "search"),
            ("codecs", of_app(|app| app.codecs(Vec::new())), "checks"),
            ("cache", of_endpoint(|e| e.cache = Some("no-store".into())), "checks"),
            ("after of the page", of_page(|p| p.after.push(after())), "ends"),
            ("after of the endpoint", of_endpoint(|e| e.after.push(after())), "ends"),
            ("after of a layout", of_layout(|l| l.after.push(after())), "ends"),
            ("after of the app", of_app(|app| app.after(after())), "ends"),
            ("deprecation", of_operation("GET", r#"{"deprecation":"@1"}"#), "checks ends"),
            ("sunset", of_operation("GET", r#"{"sunset":"Sat, 01 Jan 2028 00:00:00 GMT"}"#), "checks ends"),
            ("api.version", of_options(r#"{"api":{"version":{"header":"Api-Version"}}}"#), "ends"),
            #[cfg(feature = "security-headers")]
            ("security.report", of_options(WATCHED), "ends"),
            (
                "a page in more languages",
                way(true, |r| r.page = Some(page()), |app| app.options(serde_json::from_str(I18N).expect("options"))),
                "ends",
            ),
            (
                "a page and an endpoint at one address",
                way(
                    false,
                    |r| {
                        r.page = Some(page());
                        r.endpoint = Some(endpoint());
                    },
                    |app| app,
                ),
                "ends",
            ),
        ];
        for (reason, way, expected) in reasons {
            assert_eq!(steps(way), expected, "{reason}");
            // `ends` is asked of every way; the others only where the handler is not all there is.
            assert!(!way.alone || expected == "ends", "{reason}");
        }
    }

    /// The page's own hooks run for its endpoint's visitors who want the page, and the other way round.
    #[test]
    fn a_page_beside_an_endpoint_is_asked_by_the_checks_of_both() {
        for asked in [true, false] {
            let of = |change: &dyn Fn(&mut Route)| {
                let both = |r: &mut Route| {
                    r.page = Some(page());
                    r.endpoint = Some(endpoint());
                    change(r);
                };
                way(asked, both, |app| app)
            };
            assert!(!of(&|_| {}).asks);
            assert!(of(&|r| r.page.as_mut().expect("a page").guard = Some(guard())).asks);
            assert!(of(&|r| r.endpoint.as_mut().expect("an endpoint").guard = Some(guard())).asks);
        }
    }

    #[test]
    fn what_a_handler_alone_does_not_do_is_not_passed_by() {
        assert!(!of_endpoint(|e| e.idempotent = Some(60)).alone);
        assert!(!of_rule("revalidate", r#"{"after":1,"tags":[]}"#).alone);
        assert!(!of_rule("cors", r#"{"origins":["*"]}"#).silent);
        assert!(!of_rule("headers", r#"{"set":{"x-a":"b"}}"#).silent);
        assert!(!of_options(r#"{"cors":{"origins":["*"]}}"#).silent);
        assert!(!of_rule("cache", r#""no-store""#).silent);
        assert!(of_rule("cache", r#""public, max-age=60""#).silent);
    }
}
