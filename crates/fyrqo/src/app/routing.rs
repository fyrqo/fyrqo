//! What answers a request, like `packages/fyrqo/src/server/routing.ts`: a realtime channel, a built-in page, the
//! endpoint of the version the request names (`api.version`, RFC 0019 §5), or the route of its path, when this
//! deployment serves it.

use super::{Inner, Route};
use crate::defaults as d;
use crate::realtime::Channel;
use crate::router::{MalformedUri, Params, decode_uri_component};
use crate::{Ctx, Platform};
use http::Method;
use std::sync::{Arc, Mutex};

/// The route that answers a request.
pub(crate) struct Found {
    pub route: Arc<Route>,
    pub params: Params,
    /// The path of the version that answers (`/v2/users`), when the request asked for `/users` and its version header
    /// (or `api.version.default`) picked it. What the config says by path holds for a request when it names either.
    pub versioned: Option<String>,
}

type Finding = Result<Option<Found>, MalformedUri>;

impl Inner {
    /// The realtime channel at `path`, and its name, when this deployment serves it. A malformed escape names none:
    /// `find_route` answers it.
    pub(super) fn channel_at(&self, path: &str, platform: &dyn Platform) -> Option<(String, Arc<Channel>)> {
        let name = path.strip_prefix(d::CHANNEL_PREFIX)?;
        let name = decode_uri_component(name).unwrap_or_else(|_| name.to_string());
        let channel = self.channels.as_ref()?.get(&name)?.clone();
        self.served(&channel_id(&name), platform).then_some((name, channel))
    }

    /// The built-in page a GET at `path` gets.
    pub(super) fn builtin_at(&self, method: &Method, path: &str) -> Option<&crate::spec::Builtin> {
        let served = cfg!(feature = "openapi") || cfg!(feature = "api-docs");
        let get = method == Method::GET || method == Method::HEAD;
        self.options.builtins.iter().find(|b| served && get && b.path == path)
    }

    /// `api.version`: the served endpoint of the version that `header` (the version header's value, if any) or the
    /// default names at `path`; `None` when there is none, and `path` is routed as it is.
    fn version_at<'h>(
        &self,
        path: &str,
        header: impl FnOnce(&str) -> Option<&'h str>,
        platform: &dyn Platform,
    ) -> Finding {
        let rule = self.options.api.as_ref().and_then(|a| a.version.as_ref());
        let named = rule.and_then(|r| crate::api_rules::versioned_path(r, path, header(&r.header)));
        let Some(versioned) = named else { return Ok(None) };
        let found = self.matcher.find(&versioned)?;
        let found = found.filter(|(r, _)| r.endpoint.is_some() && self.served(&versioned, platform));
        Ok(found.map(|(route, params)| Found { route: route.clone(), params, versioned: Some(versioned) }))
    }

    /// The route of a request for `path`, served or not.
    pub(super) fn route_at<'h>(
        &self,
        path: &str,
        header: impl FnOnce(&str) -> Option<&'h str>,
        platform: &dyn Platform,
    ) -> Finding {
        if let Some(found) = self.version_at(path, header, platform)? {
            return Ok(Some(found));
        }
        Ok(self.matcher.find(path)?.map(|(route, params)| Found { route: route.clone(), params, versioned: None }))
    }

    /// The route that answers a request: the one found ahead for `handle`, else looked up. `None` for a 404.
    pub(super) fn find_route(&self, ctx: &Ctx) -> Finding {
        let ahead = ctx.ahead.lock().ok().and_then(|mut found| found.take());
        ahead.map_or_else(|| self.look_up(ctx), |found| Ok(Some(found)))
    }

    fn look_up(&self, ctx: &Ctx) -> Finding {
        let asked = ctx.url.pathname.as_str();
        if let Some(found) = self.version_at(asked, |h| ctx.header(h), &*ctx.platform)? {
            return Ok(Some(found));
        }
        let path = ctx.path();
        let Some((route, params)) = self.matcher.find(path)?.filter(|_| self.served(path, &*ctx.platform)) else {
            return Ok(None);
        };
        // `/es-xx/…`, a locale the app doesn't have: not the source's page under another URL.
        let first = |p: &str| p.split('/').nth(1).map(str::to_string);
        let elsewhere = ctx.resolution.as_ref().is_some_and(|l| l.not_found) && first(&route.pattern) != first(asked);
        Ok((!elsewhere).then(|| Found { route: route.clone(), params, versioned: None }))
    }

    /// `ctx.route.id` for `handle`, which runs before the request is routed: the route that will answer, as the hooks
    /// after it see it. `None` where no route does.
    pub(super) fn look_ahead(&self, ctx: &mut Ctx) {
        let path = ctx.url.pathname.as_str();
        if let Some((name, _)) = self.channel_at(path, &*ctx.platform) {
            ctx.route_id = Some(channel_id(&name));
        } else if self.builtin_at(&ctx.method, path).is_none()
            && let Ok(Some(found)) = self.look_up(ctx)
        {
            ctx.route_id = Some(Arc::from(found.route.pattern.as_str()));
            ctx.ahead = Mutex::new(Some(found));
        }
    }
}

/// `ctx.route.id` of a channel connection: the channel's path.
pub(super) fn channel_id(name: &str) -> Arc<str> {
    Arc::from(format!("{}{name}", d::CHANNEL_PREFIX))
}

impl Ctx {
    /// [`Ctx::routed`] of a request that nothing else has: itself, not a copy.
    pub(crate) fn into_routed(mut self: Arc<Ctx>, params: Params, route_id: Option<Arc<str>>) -> Arc<Ctx> {
        let Some(own) = Arc::get_mut(&mut self) else { return self.routed(params, route_id) };
        own.params = params;
        own.route_id = route_id;
        own.ahead = Mutex::default();
        self
    }

    /// The same request past routing: the route's params and `ctx.route.id`.
    pub(crate) fn routed(&self, params: Params, route_id: Option<Arc<str>>) -> Arc<Ctx> {
        Arc::new(Ctx {
            method: self.method.clone(),
            url: self.url.clone(),
            asked: self.asked.clone(),
            sent: self.sent.clone(),
            headers: self.headers.clone(),
            params,
            route_id,
            platform: self.platform.clone(),
            body: Mutex::new(self.body.lock().ok().and_then(|mut b| b.take())),
            ahead: Mutex::default(),
            answered_by: self.answered_by.clone(),
            cdn: self.cdn.clone(),
            locals: Mutex::new(self.locals.lock().map(|l| l.clone()).unwrap_or_default()),
            derived: Mutex::new(self.derived.lock().map(|l| l.clone()).unwrap_or_default()),
            plugins_entered: Mutex::new(Vec::new()),
            access: super::Access::default(),
            extensions: Mutex::new(self.extensions.lock().map(|e| e.clone()).unwrap_or_default()),
            out_headers: self.out_headers.clone(),
            own: self.own.clone(),
            store: self.store.clone(),
            regenerating: self.regenerating.clone(),
            cache_index: self.cache_index.clone(),
            kv: self.kv.clone(),
            db: self.db.clone(),
            files: self.files.clone(),
            named: self.named.clone(),
            jobs: self.jobs.clone(),
            channels: self.channels.clone(),
            job: self.job.clone(),
            input: self.input.clone(),
            search: self.search.clone(),
            locale: self.locale.clone(),
            resolution: self.resolution.clone(),
            session: self.session.clone(),
            stores: self.stores.clone(),
            session_error: self.session_error.clone(),
            nonce: self.nonce.clone(),
            request_id: self.request_id.clone(),
            audit_sink: self.audit_sink.clone(),
            on_error: self.on_error.clone(),
            defer_max: self.defer_max,
            observed: self.observed.clone(),
            codecs: self.codecs.clone(),
            crossing: None,
        })
    }
}
