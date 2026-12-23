//! Cross-origin access (CORS), identical to `@fyrqo/server` `cors.ts`.

use crate::Response;
use crate::defaults::{CORS_MAX_AGE, CORS_METHODS};
use http::{HeaderMap, HeaderValue, Method, StatusCode};

pub use crate::spec::CorsOptions;

impl CorsOptions {
    /// Fails on a configuration browsers would reject.
    pub fn check(&self) -> Result<(), String> {
        if self.origins.is_empty() {
            return Err("[fyrqo] cors.origins must list at least one origin (or \"*\").".into());
        }
        if self.credentials && self.origins.iter().any(|o| o == "*") {
            return Err("[fyrqo] cors: \"*\" cannot be combined with credentials; list the origins instead.".into());
        }
        for o in &self.origins {
            let ok = o == "*"
                || o.split_once("://").is_some_and(|(scheme, host)| {
                    scheme.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
                        && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
                        && !host.is_empty()
                        && !host.contains('/')
                });
            if !ok {
                return Err(format!("[fyrqo] cors: \"{o}\" is not an origin (scheme://host[:port], no path)."));
            }
        }
        Ok(())
    }

    /// The origin to echo, or `None`.
    pub fn allowed_origin(&self, headers: &HeaderMap) -> Option<String> {
        let origin = headers.get("origin")?.to_str().ok()?;
        if self.origins.iter().any(|o| o == origin) {
            return Some(origin.to_string());
        }
        self.origins.iter().any(|o| o == "*").then(|| "*".to_string())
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

pub fn preflight(headers: &HeaderMap, cors: &CorsOptions) -> Response {
    let Some(origin) = cors.allowed_origin(headers) else {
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
pub fn with_cors(headers: &HeaderMap, mut r: Response, cors: &CorsOptions) -> Response {
    if r.status() == StatusCode::SWITCHING_PROTOCOLS {
        return r;
    }
    let vary = r.headers().get("vary").and_then(|v| v.to_str().ok()).map(str::to_string);
    let varies = vary.as_deref().is_some_and(|v| v.to_lowercase().split(',').any(|p| p.trim() == "origin"));
    let new_vary = vary.as_ref().map_or_else(|| "origin".to_string(), |v| format!("{v}, origin"));
    let Some(origin) = cors.allowed_origin(headers) else {
        if !varies {
            set(&mut r, "vary", &new_vary);
        }
        return r;
    };
    set(&mut r, "access-control-allow-origin", &origin);
    if cors.credentials {
        set(&mut r, "access-control-allow-credentials", "true");
    }
    if let Some(e) = cors.expose_headers.as_ref().filter(|e| !e.is_empty()) {
        set(&mut r, "access-control-expose-headers", &e.join(", "));
    }
    if !varies {
        set(&mut r, "vary", &new_vary);
    }
    r
}
