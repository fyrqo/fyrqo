//! Purging the host's CDN by tag (RFC 0019 §7), as `packages/fyrqo/src/server/cdn.ts` does it: `revalidateTag()`
//! drops the server's copies and, with `app.cdn`, the CDN's too, through the host's purge API. The answers of routes
//! with `revalidate.tags` carry the host's tag header. The credentials come from the environment, named by
//! `app.cdn.env` or the defaults. A failed purge is logged, never an error of the request.

use crate::defaults as d;
use crate::spec::{CdnHost, CdnOptions};
use crate::{Platform, Value};
use std::sync::Arc;

/// The header that tags an answer in the host's CDN.
#[must_use]
pub fn tag_header(cdn: &CdnOptions) -> &str {
    if let Some(h) = &cdn.tag_header {
        return h;
    }
    match cdn.host {
        CdnHost::Vercel => d::CDN_VERCEL_TAG_HEADER,
        CdnHost::Netlify => d::CDN_NETLIFY_TAG_HEADER,
        CdnHost::Cloudflare => d::CDN_CLOUDFLARE_TAG_HEADER,
    }
}

/// The purge call for `tags`: its URL, token and JSON body; `Err` names the variables that are not set.
pub fn purge_request(
    cdn: &CdnOptions,
    tags: &[String],
    env: impl Fn(&str) -> Option<String>,
) -> Result<(String, String, serde_json::Value), Vec<String>> {
    let mut missing = Vec::new();
    let mut need = |own: &Option<String>, fallback: &str| -> String {
        let name = own.clone().unwrap_or_else(|| fallback.to_string());
        let value = env(&name).filter(|v| !v.is_empty());
        if value.is_none() {
            missing.push(name);
        }
        value.unwrap_or_default()
    };
    let e = &cdn.env;
    let call = match cdn.host {
        CdnHost::Vercel => {
            let token = need(&e.token, d::CDN_VERCEL_TOKEN_ENV);
            let project = need(&e.project, d::CDN_VERCEL_PROJECT_ENV);
            // A personal account has no team.
            let team = env(e.team.as_deref().unwrap_or(d::CDN_VERCEL_TEAM_ENV)).filter(|t| !t.is_empty());
            let mut url = url::Url::parse(d::CDN_PURGE_VERCEL).map_err(|_| vec![d::CDN_PURGE_VERCEL.to_string()])?;
            url.query_pairs_mut().append_pair("projectIdOrName", &project);
            if let Some(t) = team {
                url.query_pairs_mut().append_pair("teamId", &t);
            }
            (url.to_string(), token, serde_json::json!({ "tags": tags }))
        }
        CdnHost::Netlify => {
            let token = need(&e.token, d::CDN_NETLIFY_TOKEN_ENV);
            let site = need(&e.site, d::CDN_NETLIFY_SITE_ENV);
            (d::CDN_PURGE_NETLIFY.to_string(), token, serde_json::json!({ "site_id": site, "cache_tags": tags }))
        }
        CdnHost::Cloudflare => {
            let token = need(&e.token, d::CDN_CLOUDFLARE_TOKEN_ENV);
            let zone = need(&e.zone, d::CDN_CLOUDFLARE_ZONE_ENV);
            let zone: String = url::form_urlencoded::byte_serialize(zone.as_bytes()).collect();
            (d::CDN_PURGE_CLOUDFLARE.replace("{zone}", &zone), token, serde_json::json!({ "tags": tags }))
        }
    };
    if missing.is_empty() { Ok(call) } else { Err(missing) }
}

/// Purges `tags` from the host's CDN through `fetch` (the app's outbound limits). Never fails: a missing
/// credential or a failed call is logged.
pub async fn purge(cdn: &CdnOptions, tags: &[String], platform: Arc<dyn Platform>) {
    if tags.is_empty() {
        return;
    }
    let host = serde_json::to_value(cdn.host).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
    let (url, token, body) = match purge_request(cdn, tags, |n| platform.env(n)) {
        Ok(call) => call,
        Err(missing) => {
            eprintln!("[fyrqo] CDN purge ({host}) skipped: set {}", missing.join(" and "));
            return;
        }
    };
    let init = Value::object([
        ("method", Value::str("POST")),
        (
            "headers",
            Value::object([
                ("authorization", Value::str(format!("Bearer {token}"))),
                ("content-type", Value::str("application/json")),
            ]),
        ),
        ("body", Value::str(body.to_string())),
    ]);
    let which = tags.join(", ");
    match crate::fetch::fetch_on(platform, &crate::fetch::limits(), &Value::str(url), &init, &Value::Undefined).await {
        Ok(res) => {
            let status = res.get("status").to_number();
            if !(200.0..300.0).contains(&status) {
                let text = crate::fetch::text(&res).await.map(|t| t.to_js_string()).unwrap_or_default();
                eprintln!("[fyrqo] CDN purge ({host}) of {which} failed: {status} {text}");
            }
        }
        Err(e) => eprintln!("[fyrqo] CDN purge ({host}) of {which} failed: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cdn(host: CdnHost) -> CdnOptions {
        CdnOptions { host, tag_header: None, env: crate::spec::CdnOptionsEnv::default() }
    }

    #[test]
    fn each_host_has_its_call_and_header() {
        let env = |n: &str| Some(format!("<{n}>"));
        let tags = vec!["blog".to_string()];
        let (url, token, body) = purge_request(&cdn(CdnHost::Cloudflare), &tags, env).unwrap();
        assert_eq!(url, "https://api.cloudflare.com/client/v4/zones/%3CCLOUDFLARE_ZONE_ID%3E/purge_cache");
        assert_eq!(token, "<CLOUDFLARE_API_TOKEN>");
        assert_eq!(body, serde_json::json!({ "tags": ["blog"] }));
        let (url, _, body) = purge_request(&cdn(CdnHost::Netlify), &tags, env).unwrap();
        assert_eq!(url, d::CDN_PURGE_NETLIFY);
        assert_eq!(body, serde_json::json!({ "site_id": "<NETLIFY_SITE_ID>", "cache_tags": ["blog"] }));
        let (url, _, _) = purge_request(&cdn(CdnHost::Vercel), &tags, env).unwrap();
        assert!(url.starts_with(
            "https://api.vercel.com/v1/edge-cache/invalidate-by-tags?projectIdOrName=%3CVERCEL_PROJECT_ID%3E&teamId="
        ));
        assert_eq!(tag_header(&cdn(CdnHost::Vercel)), "Vercel-Cache-Tag");
        assert_eq!(purge_request(&cdn(CdnHost::Cloudflare), &tags, |_| None).unwrap_err().len(), 2);
    }
}
