//! Apply country preferences to the final response, outside the route cache.
use super::{I18nOptions, Resolution, crawler_among, has_code, read_cookie, unlocalized};
use crate::http_rules::{is_cookie_name, media_type, negotiate};
use crate::{Ctx, Method, Response};
use http::{HeaderValue, StatusCode, header};
use std::sync::Arc;

#[derive(Clone)]
struct Visit {
    result: Arc<Resolution>,
    cookie: Option<HeaderValue>,
}

fn preference(o: &I18nOptions, ctx: &Ctx, result: &Resolution) -> Option<HeaderValue> {
    if !o.persist_country.unwrap_or(crate::defaults::I18N_PERSIST_COUNTRY)
        || result.matched != "country"
        || ctx.method != Method::GET
        || !ctx.platform.allow_locale_cookie()
        || ctx.header(crate::defaults::PRERENDER_HEADER).is_some()
        || ctx.header("sec-fetch-dest").is_some_and(|s| !s.is_empty() && s != "document")
        || negotiate(ctx.header("accept"), &["text/html", "application/json"]) != Some(0)
        || crawler_among(o.crawlers.as_deref(), ctx.header("user-agent"), Some("*"))
        || ["purpose", "sec-purpose", "x-moz"].iter().filter_map(|key| ctx.header(key)).any(|s| {
            let value = s.to_ascii_lowercase();
            value.contains("prefetch") || value.contains("prerender")
        })
    {
        return None;
    }
    let c = o.cookie.on()?;
    if !is_cookie_name(&c.name)
        || c.max_age == 0
        || c.max_age > 9_007_199_254_740_991
        || result.locale.is_empty()
        || !result.locale.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        || read_cookie(ctx.header("cookie"), &c.name).is_some_and(|saved| has_code(o, &saved))
    {
        return None;
    }
    let secure = if ctx.url.protocol == "https:" { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("{}={}; Path=/; Max-Age={}; SameSite=Lax{secure}", c.name, result.locale, c.max_age))
        .ok()
}

pub(crate) fn mark_page(o: &I18nOptions, ctx: &Ctx, response: &mut Response) {
    let Some(result) = &ctx.resolution else { return };
    if (o.neutral_paths.is_none() && !o.persist_country.unwrap_or(crate::defaults::I18N_PERSIST_COUNTRY))
        || result.vary.is_empty()
        || result.not_found
        || unlocalized(&result.path, &o.unlocalized)
    {
        return;
    }
    // Do not turn the initial document into a 304 before the preference is committed.
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    response.extensions_mut().insert(Visit { result: result.clone(), cookie: preference(o, ctx, result) });
}

pub(crate) fn finish_page(o: &I18nOptions, response: &mut Response) {
    let Some(Visit { result, cookie }) = response.extensions_mut().remove::<Visit>() else { return };
    let status = response.status();
    if status == StatusCode::SWITCHING_PROTOCOLS {
        return;
    }
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    if result.vary.contains(&"*") {
        headers.insert(header::VARY, HeaderValue::from_static("*"));
    }
    let (Some(line), Some(c)) = (cookie, o.cookie.on()) else { return };
    let success = match &result.redirect {
        Some(to) => {
            result.status == Some(status.as_u16())
                && headers.get(header::LOCATION).is_some_and(|v| v.as_bytes() == to.as_bytes())
        }
        None => {
            status == StatusCode::OK
                && headers.get(header::CONTENT_TYPE).is_some_and(|value| media_type(value.to_str().ok()) == "text/html")
        }
    };
    if success
        && !headers
            .get_all(header::SET_COOKIE)
            .iter()
            .any(|value| value.to_str().ok().and_then(|v| v.split_once('=')).is_some_and(|(name, _)| name == c.name))
    {
        headers.append(header::SET_COOKIE, line);
    }
}
