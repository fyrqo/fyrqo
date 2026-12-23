//! Change reporting (RFC 0018, PCI DSS 11.6.1): a page whose scripts or security headers differ from the build's
//! inventory (`security/scripts.json`) is reported, once per route and difference per process. It runs after the
//! response is made and never changes what it sends. The TS runtime does the same (`server/inventory.ts`), with the
//! same report.

use crate::body::{Body, BoxError};
use crate::defaults as d;
use crate::js::Value;
use crate::spec::{ReportedHeader, ReportedScript, ScriptInventory, SecurityReport, SecurityReportOptions};
use crate::{Platform, Response, Result};
use bytes::Bytes;
use futures_util::Stream;
use http::HeaderMap;
use regex_lite::Regex;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::task::{Context, Poll};

/// The route id of pages no route matched, and of routes the inventory doesn't list.
pub const ANY_ROUTE: &str = "*";

/// The route a response answered (a response extension), for the report.
#[derive(Clone, Debug)]
pub struct Routed(pub Arc<str>);

/// A script a page holds: an inline one's text, or a file's URL (a `<script src>`, an island's module).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PageScript {
    pub text: Option<String>,
    pub src: Option<String>,
    pub integrity: Option<String>,
}

// The patterns are the TS runtime's: whitespace is HTML's (ASCII).
/// The start of a `<script>` or `<fyrqo-island>` tag; the rest is read by a forward scan (as in the TS runtime).
static OPEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<(script|fyrqo-island)[\t\n\x0C\r />]").unwrap_or_else(|_| unreachable!()));
/// The end of a script, as the HTML parser finds it.
static CLOSE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)</script[\t\n\x0C\r />]").unwrap_or_else(|_| unreachable!()));
static ATTRS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"([^\t\n\x0C\r "'>/=]+)(?:[\t\n\x0C\r ]*=[\t\n\x0C\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\x0C\r "'=<>`]+)))?"#,
    )
    .unwrap_or_else(|_| unreachable!())
});
static RUNS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(|module|importmap|speculationrules|(text|application)/(x-)?(java|ecma)script|text/javascript1\.[0-5]|text/(jscript|livescript))$",
    )
    .unwrap_or_else(|_| unreachable!())
});
static NONCES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"'nonce-[^']*'").unwrap_or_else(|_| unreachable!()));

fn unescape(v: &str) -> String {
    if !v.contains('&') {
        return v.to_string();
    }
    v.replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

/// A tag's attributes by lower-case name; the first of a name wins, as in the HTML parser.
fn attributes(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for c in ATTRS.captures_iter(text) {
        let name = c.get(1).map_or("", |m| m.as_str()).to_ascii_lowercase();
        let value = c.get(2).or_else(|| c.get(3)).or_else(|| c.get(4)).map_or("", |m| m.as_str());
        out.entry(name).or_insert_with(|| unescape(value));
    }
    out
}

const HTML_SPACE: [char; 5] = ['\t', '\n', '\x0C', '\r', ' '];

/// The scripts in a page: each `<script>` a browser runs (data blocks such as the state handoff are left out) and each
/// island's module and catalog (`<fyrqo-island data-c data-l>`), which the loader imports.
pub fn page_scripts(html: &str) -> Vec<PageScript> {
    let mut out = Vec::new();
    // Each position is read once, and an unclosed tag or script ends the scan: the HTML parser reads the rest of the
    // page as part of it, so nothing after it runs.
    let mut at = 0;
    while let Some(m) = OPEN.captures_at(html, at) {
        let Some(name) = m.get(1) else { break };
        // The lookahead character is part of the match here; the attributes start right after the name.
        let attrs_from = name.end();
        let Some(gt) = html[attrs_from..].find('>').map(|i| attrs_from + i) else { break };
        let a = attributes(&html[attrs_from..gt]);
        if name.as_str().eq_ignore_ascii_case("fyrqo-island") {
            for key in ["data-c", "data-l"] {
                if let Some(src) = a.get(key).filter(|s| !s.is_empty()) {
                    out.push(PageScript { src: Some(src.clone()), ..Default::default() });
                }
            }
            at = gt + 1;
            continue;
        }
        let Some(end) = CLOSE.find_at(html, gt + 1) else { break };
        at = end.end();
        let kind = a.get("type").map_or("", |t| t.trim_matches(HTML_SPACE)).to_lowercase();
        if !RUNS.is_match(&kind) {
            continue;
        }
        match a.get("src") {
            None => out.push(PageScript { text: Some(html[gt + 1..end.start()].to_string()), ..Default::default() }),
            Some(src) => {
                out.push(PageScript { src: Some(src.clone()), integrity: a.get("integrity").cloned(), text: None })
            }
        }
    }
    out
}

/// `sha256-…` of a script's text, as a CSP lists it (`scriptHash` in TS, without the quotes).
pub fn script_hash(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    let mut s = crate::session::b64url(&digest).replace('-', "+").replace('_', "/");
    while !s.len().is_multiple_of(4) {
        s.push('=');
    }
    format!("sha256-{s}")
}

/// What a route's pages may run: inline scripts by hash, files by URL (→ their hash).
#[derive(Default)]
struct Allowed {
    hashes: HashSet<String>,
    files: HashMap<String, Option<String>>,
}

/// The inventory, each route's allowed scripts and the headers its rules name made once, and where reports go.
pub struct Monitor {
    pub options: SecurityReportOptions,
    allowed: HashMap<String, Allowed>,
    headers: Vec<String>,
    hook: Option<crate::app::AuditFn>,
}

impl Monitor {
    pub fn new(options: SecurityReportOptions, hook: Option<crate::app::AuditFn>) -> Monitor {
        let allowed = options
            .inventory
            .routes
            .iter()
            .map(|(route, scripts)| {
                let mut a = Allowed::default();
                for s in scripts {
                    match (&s.src, &s.hash) {
                        (Some(src), hash) => {
                            a.files.insert(src.clone(), hash.clone());
                        }
                        (None, Some(hash)) => {
                            a.hashes.insert(hash.clone());
                        }
                        (None, None) => {}
                    }
                }
                (route.clone(), a)
            })
            .collect();
        let mut headers: Vec<String> = Vec::new();
        for rule in &options.inventory.headers {
            for name in rule.set.keys().chain(rule.remove.iter()) {
                let name = name.to_ascii_lowercase();
                if !headers.contains(&name) {
                    headers.push(name);
                }
            }
        }
        Monitor { options, allowed, headers, hook }
    }

    fn inventory(&self) -> &ScriptInventory {
        &self.options.inventory
    }

    /// The scripts of a page its route doesn't list: an inline one by the hash of its text, a file by its URL or by an
    /// `integrity` other than the file's. A script the route lists but the page lacks is no difference.
    pub fn script_differences(&self, route: &str, scripts: &[PageScript]) -> Vec<ReportedScript> {
        let empty = Allowed::default();
        let ok = self.allowed.get(route).or_else(|| self.allowed.get(ANY_ROUTE)).unwrap_or(&empty);
        let mut found: Vec<ReportedScript> = Vec::new();
        for s in scripts {
            let r = match &s.src {
                None => {
                    let hash = script_hash(s.text.as_deref().unwrap_or_default());
                    (!ok.hashes.contains(&hash)).then(|| ReportedScript { hash: Some(hash), ..Default::default() })
                }
                Some(src) => {
                    let listed = ok.files.get(src);
                    let other = matches!((&s.integrity, listed), (Some(i), Some(Some(h))) if i != h);
                    (listed.is_none() || other).then(|| ReportedScript {
                        hash: None,
                        src: Some(src.clone()),
                        integrity: s.integrity.clone(),
                    })
                }
            };
            if let Some(r) = r
                && !found.iter().any(|f| script_key(f) == script_key(&r))
            {
                found.push(r);
            }
        }
        found
    }

    /// The headers of a response that differ from what the inventory's rules give its path (nonces aside): each
    /// header the rules name, in the order they first name it. One they set elsewhere but not for this path is
    /// expected absent.
    pub fn header_differences(&self, path: &str, headers: &HeaderMap) -> Vec<ReportedHeader> {
        let expected = crate::headers::resolve_headers(&self.inventory().headers, path);
        let mut changed = Vec::new();
        for name in &self.headers {
            let want = expected.iter().find(|(n, _)| n == name).and_then(|(_, v)| v.clone());
            let has = headers
                .get(name.as_str())
                .map(|v| NONCES.replace_all(&String::from_utf8_lossy(v.as_bytes()), d::CSP_NONCE_SOURCE).into_owned());
            if want != has {
                changed.push(ReportedHeader { name: name.clone(), expected: want, actual: has });
            }
        }
        changed
    }
}

fn script_key(r: &ReportedScript) -> String {
    match &r.hash {
        Some(h) => format!("s {h}"),
        None => format!("f {} {}", r.src.as_deref().unwrap_or_default(), r.integrity.as_deref().unwrap_or_default()),
    }
}

/// Differences already reported, per process: `build route difference`.
static REPORTED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
static WARNED_FULL: AtomicBool = AtomicBool::new(false);

/// The differences not reported yet, now remembered as reported. Past `max` remembered (`security.reportMaxEntries`),
/// none (said once).
pub fn unreported(
    build: &str,
    route: &str,
    scripts: Vec<ReportedScript>,
    headers: Vec<ReportedHeader>,
    max: u64,
) -> (Vec<ReportedScript>, Vec<ReportedHeader>) {
    let Ok(mut seen) = REPORTED.lock() else { return (Vec::new(), Vec::new()) };
    let max = usize::try_from(max).unwrap_or(usize::MAX);
    let mut fresh = |key: String| {
        let k = format!("{build}\n{route}\n{key}");
        if seen.contains(&k) {
            return false;
        }
        if seen.len() >= max {
            if !WARNED_FULL.swap(true, Ordering::Relaxed) {
                eprintln!(
                    "[fyrqo] security.report: {max} differences reported; this process reports no new ones (security.reportMaxEntries)."
                );
            }
            return false;
        }
        seen.insert(k)
    };
    let scripts: Vec<_> = scripts.into_iter().filter(|s| fresh(script_key(s))).collect();
    let headers: Vec<_> = headers
        .into_iter()
        .filter(|h| fresh(format!("h {} {}", h.name, h.actual.as_deref().unwrap_or_default())))
        .collect();
    (scripts, headers)
}

/// Sends a report to the hook and the URL, or else to the log, where one that either did not take goes too.
fn deliver(monitor: &Monitor, report: &SecurityReport, platform: &Arc<dyn Platform>) {
    let line: Arc<str> = serde_json::json!({ "securityReport": report }).to_string().into();
    let lost = || {
        let line = line.clone();
        move || eprintln!("{line}")
    };
    if let Some(hook) = &monitor.hook {
        crate::background::run(platform, "security.report", || hook(Value::from_serde(report)), lost());
    }
    if let Some(url) = &monitor.options.url {
        let sent = post(platform.clone(), url.clone(), serde_json::to_string(report).unwrap_or_default());
        crate::background::run(platform, "security.report", || Box::pin(sent), lost());
    }
    if monitor.hook.is_none() && monitor.options.url.is_none() {
        eprintln!("{line}");
    }
}

/// Posts a report. An answer that is no success is a failure: the report did not arrive.
async fn post(platform: Arc<dyn Platform>, url: String, report: String) -> Result<Value> {
    let init = Value::object([
        ("method", Value::str("POST")),
        ("headers", Value::object([("content-type", Value::str("application/json"))])),
        ("body", Value::str(report)),
    ]);
    let limits = crate::fetch::limits();
    let answer = crate::fetch::fetch_on(platform, &limits, &Value::str(url), &init, &Value::Undefined).await?;
    let status = answer.get("status").to_number();
    if (200.0..300.0).contains(&status) {
        return Ok(Value::Undefined);
    }
    Err(crate::other(format!("the URL answered {status}")))
}

/// Compares a page's text with the inventory and reports what is new.
fn check(
    monitor: &Monitor,
    route: &str,
    path: &str,
    html: Option<&str>,
    headers: Vec<ReportedHeader>,
    platform: &Arc<dyn Platform>,
) {
    let scripts = html.map_or_else(Vec::new, |h| monitor.script_differences(route, &page_scripts(h)));
    let build = &monitor.inventory().build;
    let max = monitor.options.max_entries.unwrap_or(d::SECURITY_REPORT_MAX_ENTRIES);
    let (scripts, headers) = unreported(build, route, scripts, headers, max);
    if scripts.is_empty() && headers.is_empty() {
        return;
    }
    let report = SecurityReport {
        build: build.clone(),
        route: route.to_string(),
        path: path.to_string(),
        at: crate::js::iso_string(platform.now_ms()),
        scripts,
        headers,
    };
    deliver(monitor, &report, platform);
}

#[cfg(not(target_arch = "wasm32"))]
type Done = Box<dyn FnOnce(Vec<u8>) + Send>;
#[cfg(target_arch = "wasm32")]
type Done = Box<dyn FnOnce(Vec<u8>)>;

/// A streamed body passed on as it is, its bytes kept to compare once it ends.
struct Tee<S> {
    inner: S,
    seen: Vec<u8>,
    done: Option<Done>,
}

impl<S: Stream<Item = Result<Bytes, BoxError>> + Unpin> Stream for Tee<S> {
    type Item = Result<Bytes, BoxError>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        let next = Pin::new(&mut this.inner).poll_next(cx);
        match &next {
            Poll::Ready(Some(Ok(chunk))) => this.seen.extend_from_slice(chunk),
            Poll::Ready(None) => {
                if let Some(done) = this.done.take() {
                    done(std::mem::take(&mut this.seen));
                }
            }
            _ => {}
        }
        next
    }
}

/// Compares an HTML response with the inventory after it is made, in the background (`wait_until`): the headers now,
/// the text from the body as it is (a whole body), or as it streams past. The bytes sent are the same.
pub fn watch(monitor: &Arc<Monitor>, path: &str, response: Response, platform: Arc<dyn Platform>) -> Response {
    let html = response
        .headers()
        .get(http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|c| c.starts_with("text/html"));
    if !html {
        return response;
    }
    let route: Arc<str> = response.extensions().get::<Routed>().map_or_else(|| Arc::from(ANY_ROUTE), |r| r.0.clone());
    let headers = monitor.header_differences(path, response.headers());
    let (parts, body) = response.into_parts();
    let (m, path) = (monitor.clone(), path.to_string());
    let body = match body {
        Body::Stream(s) => {
            let done: Done = Box::new(move |bytes: Vec<u8>| {
                let p = platform.clone();
                let task = Box::pin(async move {
                    check(&m, &route, &path, Some(&crate::body::utf8(&bytes)), headers, &p);
                });
                crate::platform::background(&platform, task);
            });
            Body::stream(Tee { inner: s, seen: Vec::new(), done: Some(done) })
        }
        other => {
            let text = match &other {
                Body::Full(b) => Some(crate::body::utf8(b)),
                _ => None,
            };
            let p = platform.clone();
            let task = Box::pin(async move {
                check(&m, &route, &path, text.as_deref(), headers, &p);
            });
            crate::platform::background(&platform, task);
            other
        }
    };
    http::Response::from_parts(parts, body)
}
