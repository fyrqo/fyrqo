//! Cross-origin access (CORS), identical to `@fyrqo/server` `cors.ts`.

use crate::defaults::{CORS_MAX_AGE, CORS_METHODS};
use crate::{Platform, Response};
use http::{HeaderMap, HeaderValue, Method, StatusCode};
use std::borrow::Cow;

pub use crate::spec::CorsOptions;

impl CorsOptions {
    /// Fails on a configuration browsers would reject.
    pub fn check(&self) -> Result<(), String> {
        if self.origins.is_empty() && self.origins_env.is_none() {
            return Err("[fyrqo] cors.origins must list at least one origin (or \"*\").".into());
        }
        self.check_origins(&self.origins, "cors")?;
        // What the process has is looked at now: a server whose list is wrong does not start.
        self.origins_named(None).map(drop)
    }

    fn check_origins(&self, origins: &[String], place: &str) -> Result<(), String> {
        if self.credentials && origins.iter().any(|o| o == "*") {
            return Err(format!(
                "[fyrqo] {place}: \"*\" cannot be combined with credentials; list the origins instead."
            ));
        }
        for o in origins {
            let ok = o == "*"
                || o.split_once("://").is_some_and(|(scheme, host)| {
                    scheme.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
                        && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
                        && !host.is_empty()
                        && !host.contains('/')
                });
            if !ok {
                return Err(format!("[fyrqo] {place}: \"{o}\" is not an origin (scheme://host[:port], no path)."));
            }
        }
        Ok(())
    }

    /// What the host's variable `originsEnv` says, where it is named and set.
    fn origins_named(&self, platform: Option<&dyn Platform>) -> Result<Option<Vec<String>>, String> {
        let Some(name) = &self.origins_env else { return Ok(None) };
        let said = match platform {
            Some(host) => host.env(name),
            #[cfg(not(target_arch = "wasm32"))]
            None => std::env::var(name).ok(),
            #[cfg(target_arch = "wasm32")]
            None => None,
        };
        let split = |c: char| c == ',' || c.is_whitespace();
        let own: Vec<String> =
            said.iter().flat_map(|s| s.split(split)).filter(|o| !o.is_empty()).map(str::to_string).collect();
        self.check_origins(&own, &format!("cors: {name}"))?;
        Ok((!own.is_empty()).then_some(own))
    }

    /// The origins allowed on this host: those of its variable `originsEnv` where that is set, else `origins`.
    #[must_use]
    pub fn origins_on(&self, platform: Option<&dyn Platform>) -> Cow<'_, [String]> {
        match self.origins_named(platform) {
            Ok(None) => Cow::Borrowed(&self.origins),
            Ok(Some(own)) => Cow::Owned(own),
            // A Worker has no start that could refuse it: nobody is let in, and the log says why.
            Err(reason) => {
                eprintln!("{reason}");
                Cow::Owned(Vec::new())
            }
        }
    }

    /// The origin to echo, or `None`.
    pub fn allowed_origin(&self, headers: &HeaderMap, platform: Option<&dyn Platform>) -> Option<String> {
        let origin = headers.get("origin")?.to_str().ok()?;
        let origins = self.origins_on(platform);
        if origins.iter().any(|o| o == origin) {
            return Some(origin.to_string());
        }
        origins.iter().any(|o| o == "*").then(|| "*".to_string())
    }
}

pub fn is_preflight(method: &Method, headers: &HeaderMap) -> bool {
    method == Method::OPTIONS && headers.contains_key("origin") && headers.contains_key("access-control-request-method")
}

fn set(r: &mut Response, k: &'static str, v: &str) {
    if let Ok(v) = HeaderValue::from_str(v) {
        r.headers_mut().insert(k, v);
    }
}

pub fn preflight(headers: &HeaderMap, cors: &CorsOptions, platform: Option<&dyn Platform>) -> Response {
    let Some(origin) = cors.allowed_origin(headers, platform) else {
        let mut r = crate::response::empty(403);
        set(&mut r, "vary", "origin");
        return r;
    };
    let mut r = crate::response::empty(204);
    set(&mut r, "access-control-allow-origin", &origin);
    let methods = cors.methods.clone().unwrap_or_else(|| CORS_METHODS.iter().map(|s| (*s).to_string()).collect());
    set(&mut r, "access-control-allow-methods", &methods.join(", "));
    set(&mut r, "access-control-max-age", &cors.max_age.unwrap_or(CORS_MAX_AGE).to_string());
    set(&mut r, "vary", "origin, access-control-request-method, access-control-request-headers");
    let asked = headers.get("access-control-request-headers").and_then(|v| v.to_str().ok());
    let allow = cors.headers.as_ref().map(|h| h.join(", ")).or_else(|| asked.map(str::to_string));
    if let Some(a) = allow.filter(|a| !a.is_empty()) {
        set(&mut r, "access-control-allow-headers", &a);
    }
    if cors.credentials {
        set(&mut r, "access-control-allow-credentials", "true");
    }
    r
}

/// Adds CORS headers to an actual (non-preflight) response. A WebSocket takes none: browsers do not look at them.
pub fn with_cors(
    headers: &HeaderMap,
    mut r: Response,
    cors: &CorsOptions,
    platform: Option<&dyn Platform>,
) -> Response {
    if r.status() == StatusCode::SWITCHING_PROTOCOLS {
        return r;
    }
    crate::http_rules::add_vary(r.headers_mut(), "origin");
    let Some(origin) = cors.allowed_origin(headers, platform) else { return r };
    set(&mut r, "access-control-allow-origin", &origin);
    if cors.credentials {
        set(&mut r, "access-control-allow-credentials", "true");
    }
    if let Some(e) = cors.expose_headers.as_ref().filter(|e| !e.is_empty()) {
        set(&mut r, "access-control-expose-headers", &e.join(", "));
    }
    r
}
