//! Translation (RFC 0007): locale resolution, links, messages and plurals, and reader
//! preferences. The rules are `@fyrqo/i18n`'s, function for function, and both runtimes are
//! checked against the same vectors (`packages/fyrqo/spec/fixtures/i18n.json`), so a page renders the
//! same bytes in every locale on either runtime.

use crate::defaults as d;
use crate::html::escape;
use crate::js::Value;
use crate::paths::PageFile;
use crate::spec::{I18nLocaleDir, I18nOptions, I18nOptionsDetectItem, I18nPage, I18nRouting, PreferencesOptions};
use crate::url::{Url, query_pairs};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

mod visit;
pub(crate) use visit::{finish_page, mark_page};

// ---------------------------------------------------------------------------------------------
// Locale resolution and links.

/// The request, as resolution reads it.
#[derive(Clone, Copy, Debug, Default)]
pub struct LocaleRequest<'a> {
    pub cookie: Option<&'a str>,
    pub accept_language: Option<&'a str>,
    pub user_agent: Option<&'a str>,
}

impl<'a> LocaleRequest<'a> {
    /// Out of a request's headers, one line each (`http_rules::one_line_each`). A cookie beside it may hold UTF-8.
    pub fn of(headers: &'a http::HeaderMap) -> Self {
        let get = |name: &str| headers.get(name).and_then(|v| std::str::from_utf8(v.as_bytes()).ok());
        LocaleRequest { cookie: get("cookie"), accept_language: get("accept-language"), user_agent: get("user-agent") }
    }
}

/// The request's locale and the path its routes are matched against.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Resolution {
    pub locale: String,
    /// The winning detector: url, cookie, header, country or fallback.
    pub matched: &'static str,
    /// The path without its locale prefix.
    pub path: String,
    /// Where a page request goes instead (root-relative), with `status`.
    pub redirect: Option<String>,
    pub status: Option<u16>,
    /// A locale prefix that is not configured (`/es-xx/…`).
    pub not_found: bool,
    /// Request headers the answer depends on (`Vary`).
    pub vary: Vec<&'static str>,
}

impl Resolution {
    /// For a request that sends something: answered where it was sent, in the language of that address, for a
    /// redirect to another one would lose what it sends. Only an address that names no language (`prefix` routing
    /// without its prefix) is answered in the reader's.
    pub(crate) fn answered_here(mut self, o: &I18nOptions) -> Self {
        if self.redirect.take().is_some() {
            self.status = None;
            if o.routing != I18nRouting::Prefix {
                self.locale.clone_from(&o.source);
                self.matched = "url";
                self.vary.clear();
            }
        }
        self
    }
}

fn codes(o: &I18nOptions) -> impl Iterator<Item = &str> {
    o.locales.iter().map(|l| l.code.as_str())
}

fn has_code(o: &I18nOptions, code: &str) -> bool {
    codes(o).any(|c| c == code)
}

/// Whether a path keeps its URL in every locale: Fyrqo's own, the app's API folders (`prefixes`, found by the
/// build) and files, whose last segment ends in an extension: letters and digits after the last dot, not digits
/// alone. `/releases/1.2` and `/blog/node.js-tips` are pages.
pub fn unlocalized(path: &str, prefixes: &[String]) -> bool {
    let under = |p: &str| path == p || path.strip_prefix(p).is_some_and(|rest| rest.starts_with('/'));
    let file = path.rsplit_once('.').is_some_and(|(_, end)| {
        end.trim_start_matches(|c: char| c.is_ascii_digit()).starts_with(|c: char| c.is_ascii_alphabetic())
            && end.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    });
    file || d::I18N_UNLOCALIZED.iter().any(|p| under(p)) || prefixes.iter().any(|p| under(p))
}

/// The locale a path's first segment names (prefix routing) and the path without it.
pub fn split_prefix<'a>(o: &'a I18nOptions, path: &str) -> (Option<&'a str>, String) {
    let end = path.get(1..).and_then(|p| p.find('/')).map(|i| i + 1);
    let segment = path.get(1..end.unwrap_or(path.len())).unwrap_or("");
    match codes(o).find(|c| *c == segment) {
        Some(code) => (Some(code), end.map_or_else(|| "/".to_string(), |e| path[e..].to_string())),
        None => (None, path.to_string()),
    }
}

use crate::url::{search_params, set_param};

fn parse_params(s: &str) -> Vec<(String, String)> {
    query_pairs(s.strip_prefix('?').unwrap_or(s))
}

/// `href` in `target`, from a page in `current`. Only root-relative URLs change; external links,
/// API routes, files and URLs that already name a locale are left alone.
pub fn localize_href(o: &I18nOptions, href: &str, target: &str, current: &str, protocol: &str) -> String {
    localized(o, href, target, current, protocol, false)
}

/// [`localize_href`]; `named`: the link says its language itself (`hreflang`).
fn localized(o: &I18nOptions, href: &str, target: &str, current: &str, protocol: &str, named: bool) -> String {
    let b = href.as_bytes();
    if b.first() != Some(&b'/') || matches!(b.get(1), Some(b'/' | b'\\')) {
        return href.to_string();
    }
    let (path, rest) = href.split_at(href.find(['?', '#']).unwrap_or(href.len()));
    if unlocalized(path, &o.unlocalized) {
        return href.to_string();
    }
    page_address(o, path, rest, target, current, protocol, named)
}

/// Resolve a translated pattern in either direction, preserving the original encoded parameters.
pub(crate) fn spelling<'a>(o: &I18nOptions, path: &'a str, code: &str, reverse: bool) -> std::borrow::Cow<'a, str> {
    if let Some(rules) = o.path_translations.as_ref().and_then(|all| all.get(code)) {
        // The patterns are escaped, as the path of a request is. A link is often written with its letters.
        let asked = crate::router::static_path(path);
        for (from, to) in rules {
            let (a, b) = if reverse { (to, from) } else { (from, to) };
            if let Some(local) = crate::router::rewrite_pattern(&asked, a, b) {
                return local.into();
            }
        }
    }
    path.into()
}

/// [`localized`] for the `path` of a page, whatever it ends in. `rest`: the query and fragment after it.
fn page_address(
    o: &I18nOptions,
    path: &str,
    rest: &str,
    target: &str,
    current: &str,
    protocol: &str,
    named: bool,
) -> String {
    let policy = page_policy(o, path);
    let target = if published(policy, target) {
        target
    } else if published(policy, &o.source) {
        &o.source
    } else {
        codes(o).find(|code| published(policy, code)).unwrap_or(&o.source)
    };
    let local = spelling(o, path, target, false);
    let unchanged = || format!("{path}{rest}");
    match o.routing {
        I18nRouting::Prefix | I18nRouting::PrefixExceptSource => {
            let bare = o.routing != I18nRouting::Prefix && target == o.source && !(named && source_prefixed(o, path));
            if bare || split_prefix(o, path).0.is_some() {
                return unchanged();
            }
            format!("/{target}{}{rest}", if path == "/" { "" } else { &local })
        }
        I18nRouting::Domain => {
            if target == current {
                return format!("{local}{rest}");
            }
            match o.domains.iter().find(|(_, l)| *l == target) {
                Some((host, _)) => format!("{protocol}//{host}{local}{rest}"),
                None => unchanged(),
            }
        }
        I18nRouting::Query => {
            let (query, hash) = rest.split_at(rest.find('#').unwrap_or(rest.len()));
            let mut pairs = parse_params(query);
            set_param(&mut pairs, &o.query_param, target);
            format!("{path}?{}{hash}", search_params(&pairs))
        }
        I18nRouting::None => unchanged(),
    }
}

/// A known crawler, or a client that sends no `Accept-Language` (crawlers don't).
pub fn is_crawler(user_agent: Option<&str>, accept_language: Option<&str>) -> bool {
    crawler_among(None, user_agent, accept_language)
}

/// [`is_crawler`] with the app's own list of crawlers (`i18n.crawlers`, lowercase), when it has one.
fn crawler_among(crawlers: Option<&[String]>, user_agent: Option<&str>, accept_language: Option<&str>) -> bool {
    if accept_language.is_none_or(str::is_empty) {
        return true;
    }
    let ua = user_agent.unwrap_or("").to_lowercase();
    match crawlers {
        Some(list) => list.iter().any(|s| ua.contains(s.as_str())),
        None => d::I18N_CRAWLERS.iter().any(|s| ua.contains(s)),
    }
}

/// `Number(s)` for a `q` value (`NaN` for anything that isn't a decimal number).
fn js_number(s: &str) -> f64 {
    if s.is_empty() {
        return 0.0;
    }
    if s.bytes().any(|c| !(c.is_ascii_digit() || matches!(c, b'.' | b'e' | b'E' | b'+' | b'-'))) {
        return f64::NAN;
    }
    s.parse().unwrap_or(f64::NAN)
}

/// The configured locale that best fits an `Accept-Language` header (`es-AR` → `es`), if any.
pub fn best_fit<'a>(header: &str, codes: &[&'a str]) -> Option<&'a str> {
    match_language(header, codes, None)
}

fn script_of(tag: &str, options: Option<&I18nOptions>) -> Option<String> {
    let hints = options?.scripts.as_ref();
    if let Some(script) = hints.and_then(|map| map.get(tag)) {
        return Some(script.to_ascii_lowercase());
    }
    let mut fields = tag.split('-');
    let base = fields.next()?;
    if let Some(part) = fields.next() {
        if part.len() == 4 {
            return Some(part.to_string());
        }
        if let Some(script) = hints.and_then(|map| map.get(&format!("{base}-{part}"))) {
            return Some(script.to_ascii_lowercase());
        }
    }
    hints?.get(base).map(|s| s.to_ascii_lowercase())
}

fn match_language<'a>(header: &str, codes: &[&'a str], options: Option<&I18nOptions>) -> Option<&'a str> {
    let mut ranges: Vec<(String, f64, usize)> = header
        .split(',')
        .enumerate()
        .filter_map(|(i, part)| {
            let mut it = part.trim().split(';');
            let tag = it.next().unwrap_or("").trim().to_lowercase();
            let q = it.map(str::trim).find(|p| p.starts_with("q=")).map_or(1.0, |p| js_number(&p[2..]));
            (q > 0.0
                && q <= 1.0
                && tag.split('-').enumerate().all(|(k, s)| {
                    if k == 0 {
                        (2..=8).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphabetic())
                    } else {
                        (1..=8).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric())
                    }
                }))
            .then_some((tag, q, i))
        })
        .collect();
    ranges.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.2.cmp(&b.2)));
    let lower: Vec<String> = codes.iter().map(|c| c.to_lowercase()).collect();

    for (tag, _, _) in &ranges {
        if let Some(i) = lower.iter().position(|c| c == tag) {
            return Some(codes[i]);
        }
        if let Some(alias) = options.and_then(|o| o.aliases.as_ref()).and_then(|aliases| aliases.get(tag))
            && let Some(i) = codes.iter().position(|c| *c == alias)
        {
            return Some(codes[i]);
        }
        let base = tag.split('-').next();
        let wanted = script_of(tag, options);
        let mut sibling = None;
        for (i, candidate) in lower.iter().enumerate() {
            if candidate.split('-').next() != base {
                continue;
            }
            if options.and_then(|o| o.cross_script) != Some(true) && wanted != script_of(candidate, options) {
                continue;
            }
            if Some(candidate.as_str()) == base {
                return Some(codes[i]);
            }
            sibling.get_or_insert(codes[i]);
        }
        if sibling.is_some() {
            return sibling;
        }
    }
    None
}

pub use crate::http_rules::read_cookie;

fn locale_like(s: &str) -> bool {
    let Some((a, b)) = s.split_once('-') else { return false };
    (2..=3).contains(&a.len())
        && a.bytes().all(|c| c.is_ascii_alphabetic())
        && (2..=8).contains(&b.len())
        && b.bytes().all(|c| c.is_ascii_alphanumeric())
}

fn hostname(host: &str) -> &str {
    if host.starts_with('[') {
        return host.find(']').map_or(host, |i| &host[..=i]);
    }
    host.rsplit_once(':').map_or(host, |(h, _)| h)
}

/// The locale of a host under domain routing: the entry with its port, else the one without.
fn domain_locale<'a>(o: &'a I18nOptions, host: &str) -> Option<&'a String> {
    o.domains.get(host).or_else(|| o.domains.get(hostname(host)))
}

/// The request's locale and the path its routes are matched against.
pub fn resolve(o: &I18nOptions, url: &Url, req: LocaleRequest<'_>) -> Resolution {
    resolve_with_country(o, url, req, None)
}

fn page_policy<'a>(o: &'a I18nOptions, path: &str) -> Option<&'a I18nPage> {
    o.pages.as_ref()?.iter().find(|p| crate::paths::path_matches(&p.path, path, true))
}

fn published(rule: Option<&I18nPage>, code: &str) -> bool {
    rule.and_then(|p| p.locales.as_ref()).is_none_or(|languages| languages.iter().any(|l| l == code))
}

/// Whether an unprefixed address opens in the reader's language (`prefix-except-source` routing).
fn neutral_path(o: &I18nOptions, path: &str) -> bool {
    !unlocalized(path, &o.unlocalized)
        && match &o.neutral_paths {
            Some(patterns) => patterns.iter().any(|p| crate::paths::path_matches(p, path, true)),
            None => d::I18N_NEUTRAL_PATHS.iter().any(|p| crate::paths::path_matches(p, path, true)),
        }
}

/// Whether the page at `path` opens in the reader's language: its address does not name the source language, which
/// has the page under its prefix as well (`/en`). By the page's own address (`neutralPages` in TS), so not `///`.
fn source_prefixed(o: &I18nOptions, path: &str) -> bool {
    let path = crate::paths::readable(path);
    let own = |pattern: &str| crate::paths::reads(pattern, &path, true);
    o.routing == I18nRouting::PrefixExceptSource
        && o.detect.iter().any(|d| *d != I18nOptionsDetectItem::Url)
        && match &o.neutral_paths {
            Some(patterns) => patterns.iter().any(|p| own(p)),
            None => d::I18N_NEUTRAL_PATHS.iter().any(|p| own(p)),
        }
}

/// Like [`resolve`] with trusted platform metadata. No HTTP country header is interpreted.
pub fn resolve_with_country(o: &I18nOptions, url: &Url, req: LocaleRequest<'_>, country: Option<&str>) -> Resolution {
    let path = url.pathname.as_str();
    let prefixed = matches!(o.routing, I18nRouting::Prefix | I18nRouting::PrefixExceptSource);
    let mut named: Option<String> = None;
    if prefixed {
        let (code, stripped) = split_prefix(o, path);
        if let Some(code) = code {
            let stripped = spelling(o, &stripped, code, true).into_owned();
            if !published(page_policy(o, &stripped), code) {
                return Resolution {
                    locale: code.to_string(),
                    matched: "url",
                    path: stripped,
                    not_found: true,
                    ..Resolution::default()
                };
            }
            // The source's own prefix is not its URL: send it to the canonical one, but where that one opens in the
            // reader's language. Leading slashes collapse to one: `/en//evil.example` must not send anyone to the
            // protocol-relative `//evil.example`.
            if o.routing == I18nRouting::PrefixExceptSource && code == o.source && !source_prefixed(o, &stripped) {
                return Resolution {
                    locale: code.to_string(),
                    matched: "url",
                    redirect: Some(format!("{}{}", crate::url::local_path(&stripped), url.search)),
                    path: stripped,
                    status: Some(308),
                    ..Resolution::default()
                };
            }
            return Resolution { locale: code.to_string(), matched: "url", path: stripped, ..Resolution::default() };
        }
        let first = path.split('/').nth(1).unwrap_or("");
        if locale_like(first)
            && codes(o).any(|code| {
                let language = |s: &str| s.split('-').next().unwrap_or_default().to_ascii_lowercase();
                language(code) == language(first)
            })
        {
            return Resolution {
                locale: o.source.clone(),
                matched: "url",
                path: path.to_string(),
                not_found: true,
                ..Resolution::default()
            };
        }
        if o.routing == I18nRouting::PrefixExceptSource && !neutral_path(o, path) {
            named = Some(o.source.clone());
        }
    } else if o.routing == I18nRouting::Domain {
        named = domain_locale(o, &url.host).cloned();
    } else if o.routing == I18nRouting::Query {
        named = url.query(&o.query_param).filter(|q| has_code(o, q));
    }
    if let Some(locale) = named {
        let path = spelling(o, path, &locale, true);
        let policy = page_policy(o, &path);
        return Resolution {
            not_found: !published(policy, &locale),
            matched: "url",
            locale,
            path: path.to_string(),
            ..Resolution::default()
        };
    }
    let policy = page_policy(o, path);

    let all: Vec<&str> = codes(o).filter(|c| published(policy, c)).collect();
    let crawler = crawler_among(o.crawlers.as_deref(), req.user_agent, req.accept_language);
    let mut vary = Vec::new();
    let mut detected: Option<String> = None;
    let mut matched = "fallback";
    for item in &o.detect {
        if detected.is_some() {
            break;
        }
        match item {
            I18nOptionsDetectItem::Cookie => {
                let Some(cookie) = o.cookie.on() else { continue };
                vary.push("Cookie");
                detected = read_cookie(req.cookie, &cookie.name).filter(|c| all.contains(&c.as_str()));
            }
            I18nOptionsDetectItem::Header => {
                vary.push("Accept-Language");
                if !crawler && let Some(h) = req.accept_language.filter(|h| !h.is_empty()) {
                    detected = match_language(h, &all, Some(o)).map(str::to_string);
                }
            }
            I18nOptionsDetectItem::Country => {
                vary.push("*");
                if !crawler_among(o.crawlers.as_deref(), req.user_agent, Some("*"))
                    && let (Some(country), Some(map)) = (country, &o.countries)
                {
                    detected =
                        map.get(&country.to_ascii_uppercase()).filter(|code| all.contains(&code.as_str())).cloned();
                }
            }
            I18nOptionsDetectItem::Url => {}
        }
        if detected.is_some() {
            matched = item.as_str();
        }
    }
    if vary.contains(&"*") {
        vary = vec!["*"];
    }
    let locale = detected.unwrap_or_else(|| {
        if published(policy, &o.source) {
            o.source.clone()
        } else {
            all.first().copied().unwrap_or(&o.source).to_string()
        }
    });
    let mut out = Resolution { path: path.to_string(), vary, matched, ..Resolution::default() };
    if o.routing == I18nRouting::Prefix || (o.routing == I18nRouting::PrefixExceptSource && locale != o.source) {
        let local = spelling(o, path, &locale, false);
        out.redirect = Some(format!("/{locale}{}{}", if path == "/" { "" } else { &local }, url.search));
        out.status = Some(u16::try_from(o.redirect_status.map_or(d::I18N_REDIRECT_STATUS, u64::from)).unwrap_or(302));
    }
    out.locale = locale;
    out
}

/// A prerendered file of a page in one locale: the request that renders it and where it goes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StaticPage {
    /// Root-relative, or absolute for `domain` routing.
    pub url: String,
    /// Relative to the static output.
    pub file: String,
    /// Request headers that pick the locale (`none` routing).
    pub headers: Vec<(String, String)>,
}

fn file_for(path: &str) -> String {
    crate::router::file_for(path, true)
}

/// The files a prerendered page is written to, one per locale (RFC 0007 §6). Where `/` opens in the reader's language,
/// the source's page is at `/en` too.
pub fn static_pages(o: &I18nOptions, path: &str) -> Vec<StaticPage> {
    let page = |url: String, file: String| StaticPage { url, file, headers: Vec::new() };
    let prefixed = |code: &str| {
        if path == "/" { format!("/{code}") } else { format!("/{code}{}", spelling(o, path, code, false)) }
    };
    let beside = |code: &str| {
        let f = file_for(path);
        format!("{}.{code}.html", f.strip_suffix(".html").unwrap_or(&f))
    };
    let policy = page_policy(o, path);
    let locales = codes(o).filter(|l| published(policy, l));
    match o.routing {
        I18nRouting::Prefix => locales.map(|c| page(prefixed(c), file_for(&prefixed(c)))).collect(),
        I18nRouting::PrefixExceptSource => locales
            .flat_map(|c| {
                let source = c == o.source;
                let bare = source.then(|| page(path.to_string(), file_for(path)));
                let own = (!source || source_prefixed(o, path)).then(|| page(prefixed(c), file_for(&prefixed(c))));
                [bare, own].into_iter().flatten()
            })
            .collect(),
        I18nRouting::Domain => o
            .domains
            .iter()
            .filter(|(_, code)| published(policy, code))
            .map(|(host, code)| {
                let local = spelling(o, path, code, false);
                page(format!("http://{host}{local}"), format!("{host}/{}", file_for(&local)))
            })
            .collect(),
        I18nRouting::Query => locales
            .map(|c| {
                if c == o.source {
                    page(path.to_string(), file_for(path))
                } else {
                    page(format!("{path}?{}", search_params(&[(o.query_param.clone(), c.to_string())])), beside(c))
                }
            })
            .collect(),
        I18nRouting::None => {
            let mut out = vec![page(path.to_string(), file_for(path))];
            for c in locales.filter(|c| *c != o.source) {
                let cookie = o.cookie.on().filter(|_| o.detect.contains(&I18nOptionsDetectItem::Cookie));
                let header = if let Some(k) = cookie {
                    ("cookie".to_string(), format!("{}={c}", k.name))
                } else if o.detect.contains(&I18nOptionsDetectItem::Header) {
                    ("accept-language".to_string(), c.to_string())
                } else {
                    continue;
                };
                out.push(StaticPage { url: path.to_string(), file: beside(c), headers: vec![header] });
            }
            out
        }
    }
}

/// The page whose prerendered file is at `address` (`static_pages` the other way round): its route path, and the
/// locale when the address names one (`/es/precios`, `/acme.es/precios`, `/pricing.es`).
pub fn page_at(o: &I18nOptions, address: &str) -> (String, Option<String>) {
    let plain = || (address.to_string(), None);
    if matches!(o.routing, I18nRouting::Query | I18nRouting::None) {
        return match address.rsplit_once('.') {
            Some((path, code)) if code != o.source && has_code(o, code) => {
                (if path == "/index" { "/" } else { path }.to_string(), Some(code.to_string()))
            }
            _ => plain(),
        };
    }
    let rest = address.strip_prefix('/').unwrap_or(address);
    let (first, path) = rest.find('/').map_or((rest, "/"), |at| rest.split_at(at));
    let code = if o.routing == I18nRouting::Domain { o.domains.get(first).map(String::as_str) } else { Some(first) };
    match code.filter(|code| has_code(o, code)) {
        Some(code) => (spelling(o, path, code, true).into_owned(), Some(code.to_string())),
        None => plain(),
    }
}

/// What a server needs to know of the prerendered page at `address` before it sends a file. Where an address names no
/// language, it is the request that says which one: the same rules as for a rendered page. `None`: the app answers, with
/// a redirect to the page in the reader's language or with a page the build did not write.
pub(crate) fn page_file(o: &I18nOptions, request: &http::request::Parts, address: &str) -> Option<PageFile> {
    let (path, locale) = page_at(o, address);
    let mut page = PageFile { path, ..PageFile::default() };
    let beside = matches!(o.routing, I18nRouting::Query | I18nRouting::None);
    // The address names the language, or its host does. `/about.html` names a file, and no other address stands for it.
    if locale.is_some() || o.routing == I18nRouting::Domain || (!beside && request.uri.path().ends_with(".html")) {
        return Some(page);
    }
    let mut url = Url::new("http", "", request.uri.path_and_query().map_or("/", |p| p.as_str()));
    url.pathname.clone_from(&page.path);
    let found = resolve(o, &url, LocaleRequest::of(&request.headers));
    if found.redirect.is_some() || (beside && found.not_found) {
        return None;
    }
    let persists = o.persist_country.unwrap_or(crate::defaults::I18N_PERSIST_COUNTRY);
    page.no_store = !found.vary.is_empty() && (o.neutral_paths.is_some() || persists);
    page.locale = Some(found.locale).filter(|locale| *locale != o.source);
    page.vary = found.vary;
    Some(page)
}

/// The attribute of `<html>` that says which page a prerendered file is, by the page's address. The languages of a
/// page can be files beside one another: the head script (`script`) and the client router read it to find the reader's.
#[cfg(feature = "renderer")]
pub(crate) fn page_mark(path: &str, mode: &str) -> String {
    let address = match crate::paths::trailing_slash(path, mode) {
        Some(crate::paths::Slash::Redirect(to)) => to,
        _ => path.to_string(),
    };
    format!(" data-fyrqo-page=\"{}\"", escape(&address))
}

// ---------------------------------------------------------------------------------------------
// Messages.

/// A piece of a message (RFC 0007 §3).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Token {
    Text(String),
    /// `{name}`.
    Slot(String),
    /// `<0>`.
    Open,
    /// `</0>` (`true`: it closes an open tag, whose content is the tag's children) or `<0/>`.
    Tag(usize, bool),
}

/// The tokens of a message, as `parts` in `@fyrqo/i18n/message` reads them: `\x` is `x`, `#` is
/// `count` (plurals) and a closing tag with nothing open is dropped.
pub fn tokens(message: &str, count: Option<&str>) -> Vec<Token> {
    let mut out = Vec::new();
    let mut text = String::new();
    let mut depth = 0usize;
    let flush = |text: &mut String, out: &mut Vec<Token>| {
        if !text.is_empty() {
            out.push(Token::Text(std::mem::take(text)));
        }
    };
    let s = message;
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\\' if i + 1 < b.len() => {
                let ch = s[i + 1..].chars().next().unwrap_or_default();
                text.push(ch);
                i += 1 + ch.len_utf8();
                continue;
            }
            b'{' => {
                let end = s[i + 1..].find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$'));
                if let Some(e) = end.filter(|e| *e > 0 && b.get(i + 1 + e) == Some(&b'}')) {
                    flush(&mut text, &mut out);
                    out.push(Token::Slot(s[i + 1..i + 1 + e].to_string()));
                    i += e + 2;
                    continue;
                }
            }
            b'<' => {
                let mut j = i + 1;
                let close = b.get(j) == Some(&b'/');
                if close {
                    j += 1;
                }
                let start = j;
                while j < b.len() && b[j].is_ascii_digit() {
                    j += 1;
                }
                if j > start {
                    let n: usize = s[start..j].parse().unwrap_or(usize::MAX);
                    let empty = b.get(j) == Some(&b'/');
                    let k = if empty { j + 1 } else { j };
                    if b.get(k) == Some(&b'>') {
                        flush(&mut text, &mut out);
                        if empty {
                            out.push(Token::Tag(n, false));
                        } else if !close {
                            depth += 1;
                            out.push(Token::Open);
                        } else if depth > 0 {
                            depth -= 1;
                            out.push(Token::Tag(n, true));
                        }
                        i = k + 1;
                        continue;
                    }
                }
            }
            b'#' => {
                text.push_str(count.unwrap_or("#"));
                i += 1;
                continue;
            }
            _ => {}
        }
        let ch = s[i..].chars().next().unwrap_or_default();
        text.push(ch);
        i += ch.len_utf8();
    }
    flush(&mut text, &mut out);
    out
}

/// Builds a message's parts as compiled code walks its tokens (`parts` in the TS runtime).
#[derive(Debug, Default)]
pub struct Parts {
    stack: Vec<Vec<Value>>,
    out: Vec<Value>,
}

impl Parts {
    pub fn text(&mut self, s: &str) {
        if let Some(Value::String(last)) = self.out.last_mut() {
            *last = format!("{last}{s}").into();
        } else {
            self.out.push(Value::str(s));
        }
    }
    pub fn push(&mut self, v: Value) {
        self.out.push(v);
    }
    pub fn open(&mut self) {
        self.stack.push(std::mem::take(&mut self.out));
    }
    /// Ends the innermost tag: its children.
    pub fn close(&mut self) -> Value {
        let inner = std::mem::replace(&mut self.out, self.stack.pop().unwrap_or_default());
        Value::array(inner)
    }
    /// The message: an unclosed tag's content stays, without the tag.
    pub fn finish(mut self) -> Value {
        while let Some(mut prev) = self.stack.pop() {
            prev.append(&mut self.out);
            self.out = prev;
        }
        Value::array(self.out)
    }
}

/// Plain text of message parts (attributes, titles): nothing for null, undefined and booleans.
pub fn plain(v: &Value) -> String {
    match v {
        Value::Undefined | Value::Null | Value::Bool(_) => String::new(),
        Value::Array(items) => items.iter().map(plain).collect(),
        v => v.to_js_string(),
    }
}

/// The parts of `message` without tag renderers: a closed tag's content goes, like the TS runtime's.
fn render_plain(message: &str, slots: &Value, count: Option<&str>) -> String {
    let mut p = Parts::default();
    for t in tokens(message, count) {
        match t {
            Token::Text(s) => p.text(&s),
            Token::Slot(name) => p.push(slots.get(&name)),
            Token::Open => p.open(),
            Token::Tag(_, close) => {
                if close {
                    p.close();
                }
                p.push(Value::Undefined);
            }
        }
    }
    plain(&p.finish())
}

/// `\x` escapes of a message with no slots, read as text (head strings).
fn unescape_message(m: &str) -> String {
    let mut out = String::with_capacity(m.len());
    let mut chars = m.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\'
            && let Some(n) = chars.next()
        {
            out.push(n);
            continue;
        }
        out.push(c);
    }
    out
}

fn escape_message(t: &str) -> String {
    let mut out = String::with_capacity(t.len());
    for c in t.chars() {
        if matches!(c, '\\' | '{' | '<') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// `select(value, forms)`: the form for `value`, else `other`.
pub fn select(value: &Value, forms: &Value) -> Value {
    let v = forms.get(&value.to_js_string());
    if v.is_nullish() { forms.get("other") } else { v }
}

// ---------------------------------------------------------------------------------------------
// Plurals: gettext `Plural-Forms` expressions, as the build derives them from `Intl.PluralRules`.

#[derive(Clone, Debug, PartialEq)]
enum PluralToken {
    Num(f64),
    Op(&'static str),
}

const PLURAL_OPS: [&str; 15] = ["==", "!=", "<=", ">=", "&&", "||", "n", "(", ")", "?", ":", "<", ">", "%", "!"];

fn plural_tokens(expr: &str) -> Vec<PluralToken> {
    let mut out = Vec::new();
    let mut rest = expr;
    loop {
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 {
            out.push(PluralToken::Num(rest[..digits].parse().unwrap_or(0.0)));
            rest = &rest[digits..];
            continue;
        }
        let Some(op) = PLURAL_OPS.iter().find(|op| rest.starts_with(**op)) else { break };
        out.push(PluralToken::Op(op));
        rest = &rest[op.len()..];
    }
    out
}

struct PluralEval<'a> {
    t: &'a [PluralToken],
    i: usize,
    n: f64,
}

impl PluralEval<'_> {
    fn peek(&self) -> Option<&PluralToken> {
        self.t.get(self.i)
    }
    fn is(&self, op: &str) -> bool {
        matches!(self.peek(), Some(PluralToken::Op(o)) if *o == op)
    }
    fn next(&mut self) -> Option<&PluralToken> {
        self.i += 1;
        self.t.get(self.i - 1)
    }
    fn ternary(&mut self) -> f64 {
        let c = self.or();
        if !self.is("?") {
            return c;
        }
        self.next();
        let a = self.ternary();
        self.next();
        let b = self.ternary();
        if c != 0.0 && !c.is_nan() { a } else { b }
    }
    fn or(&mut self) -> f64 {
        let mut v = self.and();
        while self.is("||") {
            self.next();
            let r = self.and();
            v = f64::from(u8::from(truthy(v) || truthy(r)));
        }
        v
    }
    fn and(&mut self) -> f64 {
        let mut v = self.eq();
        while self.is("&&") {
            self.next();
            let r = self.eq();
            v = f64::from(u8::from(truthy(v) && truthy(r)));
        }
        v
    }
    fn eq(&mut self) -> f64 {
        let mut v = self.rel();
        while self.is("==") || self.is("!=") {
            let ne = self.is("!=");
            self.next();
            let r = self.rel();
            #[allow(clippy::float_cmp)]
            let same = v == r;
            v = f64::from(u8::from(same != ne));
        }
        v
    }
    fn rel(&mut self) -> f64 {
        let mut v = self.modulo();
        loop {
            let op = match self.peek() {
                Some(PluralToken::Op(o @ ("<" | ">" | "<=" | ">="))) => *o,
                _ => return v,
            };
            self.next();
            let r = self.modulo();
            let yes = match op {
                "<" => v < r,
                ">" => v > r,
                "<=" => v <= r,
                _ => v >= r,
            };
            v = f64::from(u8::from(yes));
        }
    }
    fn modulo(&mut self) -> f64 {
        let mut v = self.unary();
        while self.is("%") {
            self.next();
            let r = self.unary();
            v = if r == 0.0 { 0.0 } else { v % r };
        }
        v
    }
    fn unary(&mut self) -> f64 {
        match self.next().cloned() {
            Some(PluralToken::Op("!")) => f64::from(u8::from(!truthy(self.unary()))),
            Some(PluralToken::Op("(")) => {
                let v = self.ternary();
                self.next();
                v
            }
            Some(PluralToken::Op("n")) => self.n,
            Some(PluralToken::Num(x)) => x,
            _ => 0.0,
        }
    }
}

fn truthy(v: f64) -> bool {
    v != 0.0 && !v.is_nan()
}

/// Evaluates a gettext plural expression for integer `n` (the same grammar `evalPlural` reads).
pub fn eval_plural(expr: &str, n: f64) -> f64 {
    let t = plural_tokens(expr);
    PluralEval { t: &t, i: 0, n }.ternary()
}

// ---------------------------------------------------------------------------------------------
// The app's translation: options, catalogs, and one page's locale.

/// A compiled translation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Entry {
    /// None: the source text.
    Source,
    Text(String),
    /// A plural's forms, one per category of the locale.
    Forms(Vec<String>),
}

struct LocaleRules {
    categories: Vec<String>,
    expr: Vec<PluralToken>,
}

/// The app's `i18n` options, read once: catalogs and plural rules by locale.
pub struct I18n {
    pub options: I18nOptions,
    catalogs: HashMap<String, Vec<Entry>>,
    rules: HashMap<String, LocaleRules>,
}

impl std::fmt::Debug for I18n {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("I18n").field("source", &self.options.source).finish_non_exhaustive()
    }
}

impl I18n {
    pub fn new(options: I18nOptions) -> I18n {
        let mut catalogs = HashMap::new();
        if let serde_json::Value::Object(map) = &options.catalogs {
            for (locale, list) in map {
                let entries = list
                    .as_array()
                    .map(|l| {
                        l.iter()
                            .map(|e| match e {
                                serde_json::Value::String(s) => Entry::Text(s.clone()),
                                serde_json::Value::Array(forms) => {
                                    Entry::Forms(forms.iter().map(|f| f.as_str().unwrap_or("").to_string()).collect())
                                }
                                _ => Entry::Source,
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                catalogs.insert(locale.clone(), entries);
            }
        }
        let rules = options
            .locales
            .iter()
            .map(|l| {
                (
                    l.code.clone(),
                    LocaleRules { categories: l.plural.categories.clone(), expr: plural_tokens(&l.plural.expr) },
                )
            })
            .collect();
        I18n { options, catalogs, rules }
    }

    /// The request's locale.
    pub fn resolve(&self, url: &Url, req: LocaleRequest<'_>) -> Resolution {
        resolve(&self.options, url, req)
    }

    fn entry(&self, locale: &str, id: u32) -> Option<&Entry> {
        self.catalogs.get(locale)?.get(usize::try_from(id).ok()?)
    }

    /// The plural category of `n` in `locale`: integers by its rule, anything else `other`.
    fn category(&self, locale: &str, n: &Value) -> String {
        let Value::Number(x) = n else { return "other".into() };
        if !x.is_finite() || x.fract() != 0.0 {
            return "other".into();
        }
        let base = locale.split('-').next().unwrap_or("");
        let rules = self
            .rules
            .get(locale)
            .or_else(|| self.rules.iter().find(|(c, _)| c.split('-').next() == Some(base)).map(|(_, r)| r));
        let Some(r) = rules else {
            // A language the app has no rule for (`sourceByPath`): `one` for 1.
            return if x.abs() == 1.0 { "one".into() } else { "other".into() };
        };
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let i = PluralEval { t: &r.expr, i: 0, n: x.abs() }.ternary() as usize;
        r.categories.get(i).cloned().unwrap_or_else(|| "other".into())
    }

    fn categories(&self, locale: &str) -> &[String] {
        self.rules.get(locale).map_or(&[], |r| r.categories.as_slice())
    }

    /// A `head` string in `locale` (by its text, as extracted).
    pub fn translate_head(&self, locale: &str, text: &str) -> String {
        let Some(id) = self.options.head.get(&escape_message(text)) else { return text.to_string() };
        match self.entry(locale, *id) {
            Some(Entry::Text(s)) => unescape_message(s),
            _ => text.to_string(),
        }
    }

    /// `lang` and `dir` of `<html>`, without the leading space.
    pub fn html_lang(&self, locale: &str) -> String {
        let rtl = self.options.locales.iter().any(|l| l.code == locale && l.dir == I18nLocaleDir::Rtl);
        format!("lang=\"{}\" dir=\"{}\"", escape(locale), if rtl { "rtl" } else { "ltr" })
    }

    /// Alternate links for every locale and `x-default`, the canonical link (unless the page set
    /// one) and `og:locale`. Absolute with `site` (or `origin`), root-relative without either.
    pub fn seo_tags(&self, page: &SeoPage<'_>, has_canonical: bool) -> String {
        let o = &self.options;
        let base = o.site.as_deref().map(|s| s.trim_end_matches('/').to_string()).or(page.origin.map(str::to_string));
        let base = base.unwrap_or_default();
        let mut params = parse_params(page.search);
        if o.routing == I18nRouting::Query {
            params.retain(|(k, _)| *k != o.query_param);
        }
        let query = if params.is_empty() { String::new() } else { format!("?{}", search_params(&params)) };
        let https = o.site.as_deref().is_some_and(|s| s.starts_with("https:"));
        let href = |code: &str| {
            // A page, whatever its address ends in or `unlocalized` says of links to it.
            let protocol = if https { "https:" } else { page.protocol };
            let local = page_address(o, page.path, &query, code, "", protocol, false);
            let local = crate::paths::slash_href(local, page.slashes);
            if local.starts_with("http:") || local.starts_with("https:") { local } else { format!("{base}{local}") }
        };
        let policy = page_policy(o, page.path);
        let mut h = String::new();
        if policy.and_then(|p| p.index) == Some(false) {
            h.push_str("<meta name=\"robots\" content=\"noindex\">");
        }
        let languages = || {
            o.locales.iter().filter(|l| policy.and_then(|p| p.alternates) != Some(false) && published(policy, &l.code))
        };
        for l in languages() {
            h.push_str(&format!(
                "<link rel=\"alternate\" hreflang=\"{}\" href=\"{}\">",
                escape(l.hreflang.as_deref().unwrap_or(&l.code)),
                escape(&href(&l.code))
            ));
        }
        if let Some(first) = languages().next() {
            let fallback = if published(policy, &o.source) { &o.source } else { &first.code };
            h.push_str(&format!(
                "<link rel=\"alternate\" hreflang=\"x-default\" href=\"{}\">",
                escape(&href(fallback))
            ));
        }
        if !has_canonical {
            h.push_str(&format!("<link rel=\"canonical\" href=\"{}\">", escape(&href(page.locale))));
        }
        let mut seen = HashSet::new();
        if let Some(own) = o.locales.iter().find(|l| l.code == page.locale) {
            seen.insert(own.og.to_lowercase());
            h.push_str(&format!("<meta property=\"og:locale\" content=\"{}\">", escape(&own.og)));
        }
        for l in languages().filter(|l| seen.insert(l.og.to_lowercase())) {
            h.push_str(&format!("<meta property=\"og:locale:alternate\" content=\"{}\">", escape(&l.og)));
        }
        h
    }
}

/// The page [`I18n::seo_tags`] describes.
pub struct SeoPage<'a> {
    pub locale: &'a str,
    /// Without its locale prefix (prefix routing).
    pub path: &'a str,
    pub search: &'a str,
    /// `None` when prerendering.
    pub origin: Option<&'a str>,
    pub protocol: &'a str,
    /// The app's `trailingSlash`: the links are addresses that answer without a redirect.
    pub slashes: &'a str,
}

/// One page's locale: what compiled lookups (`fyrqo/i18n`) read while it renders.
#[derive(Clone, Debug)]
pub struct Page {
    pub i18n: Arc<I18n>,
    pub locale: String,
    /// `http:` or `https:`, for links to another locale's domain.
    pub protocol: String,
    /// In dev and prerendering, a text of a document that has no catalog entry is reported.
    pub report: bool,
}

impl Page {
    /// The id of a text of `i18n.content`, by its key. Says what stays untranslated.
    #[cfg(feature = "renderer")]
    fn find(&self, key: &str, in_island: bool) -> Option<u32> {
        let id = self.i18n.options.texts.as_ref()?.get(key).copied();
        if !self.report || (id.is_some() && !in_island) {
            return id;
        }
        let text = unescape_message(key.split_once('\u{4}').map_or(key, |(_, source)| source));
        if !is_language(&text) || !first_report(key) {
            return id;
        }
        let text = crate::log::one_line(&text);
        if id.is_some() {
            eprintln!(
                "[fyrqo] i18n: \"{text}\" is looked up in an island. The browser has no catalog of i18n.content: give the island the translated text as a prop."
            );
        } else {
            eprintln!(
                "[fyrqo] i18n: \"{text}\" has no catalog entry and stays as it is. resolveMessage(message(value)) finds the texts of the documents that i18n.content names, with the context they have there."
            );
        }
        id
    }

    /// The tokens of message `id` in this locale (its source `src` when untranslated).
    pub fn message(&self, id: u32, src: &str) -> Vec<Token> {
        match self.i18n.entry(&self.locale, id) {
            Some(Entry::Text(s)) => tokens(s, None),
            _ => tokens(src, None),
        }
    }
}

/// Compiled `fyrqo/i18n` calls, given the page's locale (`None`: an app without `i18n`, which
/// renders the source, like the TS runtime without its config).
pub fn message(page: Option<&Page>, id: u32, src: &str) -> Vec<Token> {
    page.map_or_else(|| tokens(src, None), |p| p.message(id, src))
}

/// `t(id, src, slots)`: a message as a string.
pub fn t(page: Option<&Page>, id: u32, src: &str, slots: &Value) -> Value {
    let text = match page.and_then(|p| p.i18n.entry(&p.locale, id)) {
        Some(Entry::Text(s)) => s.as_str(),
        _ => src,
    };
    Value::str(render_plain(text, slots, None))
}

/// A static message descriptor. Resolve against one explicit catalog or the current render.
#[cfg(feature = "renderer")]
pub fn resolve_message(render: Option<&crate::render::Render>, value: &Value, catalog: &Value) -> Value {
    let source = value.get("source").to_js_string();
    if !catalog.is_nullish() {
        let text = catalog.get("messages").get(&value.get("key").to_js_string());
        return Value::str(render_plain(text.as_str().unwrap_or(&source), &Value::Undefined, None));
    }
    let page = render.and_then(crate::render::Render::i18n);
    let id = value.get("id");
    let id = if id.is_nullish() {
        page.and_then(|p| {
            p.find(&value.get("key").to_js_string(), render.is_some_and(crate::render::Render::in_island))
        })
    } else {
        Some(id.to_number() as u32)
    };
    match id {
        Some(id) => t(page, id, &source, &Value::Undefined),
        None => Value::str(render_plain(&source, &Value::Undefined, None)),
    }
}

/// `message(value)`: a text from data, which `resolve_message` finds among those of `i18n.content`.
pub fn deferred(text: &Value, context: &Value) -> Value {
    let source = escape_message(&text.to_js_string());
    let key = if context.truthy() { format!("{}\u{4}{source}", context.to_js_string()) } else { source.clone() };
    Value::object([("source", Value::str(source)), ("key", Value::str(key))])
}

/// Whether a value of a document is language: it has a letter and is not an address.
#[cfg(feature = "renderer")]
fn is_language(text: &str) -> bool {
    let start = text.split(':').next().unwrap_or("").to_ascii_lowercase();
    let address = text.starts_with('/')
        || (text.contains(':') && matches!(start.as_str(), "http" | "https" | "mailto" | "tel" | "data"));
    !address && text.chars().any(char::is_alphabetic)
}

/// Whether `key` was not reported yet: each once, and no more than a reader of the log can use.
#[cfg(feature = "renderer")]
fn first_report(key: &str) -> bool {
    static REPORTED: std::sync::Mutex<Option<HashSet<String>>> = std::sync::Mutex::new(None);
    let Ok(mut seen) = REPORTED.lock() else { return false };
    let seen = seen.get_or_insert_with(HashSet::new);
    (seen.len() as u64) < d::I18N_REPORTS && seen.insert(key.to_string())
}

/// `plural(n, forms, id, lang, slots)`: the form for `n`, with `#` replaced by it. The compiler writes the forms as
/// message texts and gives them an `id`: without one they are plain text.
pub fn plural(
    page: Option<&Page>,
    n: &Value,
    forms: &Value,
    id: Option<u32>,
    lang: Option<&str>,
    slots: &Value,
) -> Value {
    let count = n.to_js_string();
    let translated = match (page, id) {
        (Some(p), Some(id)) => match p.i18n.entry(&p.locale, id) {
            Some(Entry::Forms(f)) => Some((p, f)),
            _ => None,
        },
        _ => None,
    };
    let msg = if let Some((p, f)) = translated {
        let cat = p.i18n.category(&p.locale, n);
        let i = p.i18n.categories(&p.locale).iter().position(|c| *c == cat);
        i.and_then(|i| f.get(i)).or(f.last()).cloned().unwrap_or_default()
    } else {
        let own = lang.filter(|l| !l.is_empty()).or(page.map(|p| p.i18n.options.source.as_str()));
        let cat = match (page, own) {
            (Some(p), Some(own)) => p.i18n.category(own, n),
            // No `i18n`: the TS runtime asks `Intl` for English.
            _ => english(n),
        };
        let v = forms.get(&cat);
        if v.is_nullish() { forms.get("other").to_js_string() } else { v.to_js_string() }
    };
    if id.is_none() {
        return Value::str(msg.replace('#', &count));
    }
    Value::str(render_plain(&msg, slots, Some(&count)))
}

fn english(n: &Value) -> String {
    match n {
        Value::Number(x) if *x == 1.0 || *x == -1.0 => "one".into(),
        _ => "other".into(),
    }
}

/// `l(href, target)`: a link in the page's locale, or in `target`.
pub fn l(page: Option<&Page>, href: &Value, target: &Value) -> Value {
    let (Some(p), Some(h)) = (page, href.as_str()) else { return href.clone() };
    let o = &p.i18n.options;
    let named = target.as_str().filter(|t| has_code(o, t));
    Value::str(localized(o, h, named.unwrap_or(&p.locale), &p.locale, &p.protocol, named.is_some()))
}

/// `locale()`.
#[cfg(feature = "renderer")]
pub fn locale(r: &crate::render::Render) -> Value {
    Value::str(r.locale())
}

/// The configured Intl locale, without altering the language of the content.
#[cfg(feature = "renderer")]
pub fn format_locale(r: &crate::render::Render, code: &Value) -> Value {
    let code = code.as_str().unwrap_or_else(|| r.locale());
    let mapped =
        r.i18n().and_then(|p| p.i18n.options.locales.iter().find(|l| l.code == code)?.format_locale.as_deref());
    Value::str(mapped.unwrap_or(code))
}

/// An unprefixed path and its navigation id. Query values and the fragment stay on the link.
pub fn locale_route(page: Option<&Page>, href: &Value) -> Value {
    let text = href.to_js_string();
    let (target, hash) = text.split_at(text.find('#').unwrap_or(text.len()));
    let mut url = Url::parse(target).unwrap_or_else(|| Url::new("https", "route.invalid", target));
    if let Some(p) = page {
        let o = &p.i18n.options;
        match o.routing {
            I18nRouting::Prefix | I18nRouting::PrefixExceptSource => {
                let (code, path) = split_prefix(o, &url.pathname);
                url.pathname = code.map_or_else(|| path.clone(), |c| spelling(o, &path, c, true).into_owned());
            }
            I18nRouting::Domain => {
                let code = domain_locale(o, &url.host).unwrap_or(&p.locale);
                url.pathname = spelling(o, &url.pathname, code, true).into_owned();
            }
            I18nRouting::Query => {
                let mut params = parse_params(&url.search);
                if params.iter().any(|(k, _)| *k == o.query_param) {
                    params.retain(|(k, _)| *k != o.query_param);
                    url.search = if params.is_empty() { String::new() } else { format!("?{}", search_params(&params)) };
                }
            }
            _ => {}
        }
    }
    let path = crate::url::local_path(&url.pathname);
    let id = path.trim_end_matches('/');
    Value::object([
        ("id", Value::str(if id.is_empty() { "/" } else { id })),
        ("path", Value::str(format!("{path}{}{hash}", url.search))),
    ])
}

/// `locales`: each locale's code, own name and direction, in config order.
pub fn locales(page: Option<&Page>) -> Value {
    locale_list(page, None)
}

/// Languages published for a localized or neutral URL in configuration order.
pub fn locales_for(page: Option<&Page>, href: &Value) -> Value {
    let route = locale_route(page, href).get("id");
    locale_list(page, route.as_str())
}

fn locale_list(page: Option<&Page>, path: Option<&str>) -> Value {
    let Some(p) = page else { return Value::array(Vec::new()) };
    let o = &p.i18n.options;
    let policy = path.and_then(|path| page_policy(o, path));
    Value::array(
        o.locales
            .iter()
            .filter(|l| published(policy, &l.code))
            .map(|l| {
                let mut fields = vec![
                    ("code", Value::str(l.code.as_str())),
                    ("name", Value::str(l.name.as_str())),
                    ("dir", Value::str(l.dir.as_str())),
                ];
                for (key, value) in
                    [("formatLocale", &l.format_locale), ("pluralLocale", &l.plural_locale), ("script", &l.script)]
                {
                    if let Some(value) = value {
                        fields.push((key, Value::str(value.as_str())));
                    }
                }
                Value::object(fields)
            })
            .collect(),
    )
}

// ---------------------------------------------------------------------------------------------
// Reader preferences (`preference()` from `fyrqo/store`).

/// The values of declared preferences from their cookie (`name=value&…`), defaults for the rest.
pub fn read_preferences(p: &PreferencesOptions, cookie_header: Option<&str>) -> Vec<(String, String)> {
    let saved = read_cookie(cookie_header, &p.cookie).map(|s| query_pairs(&s)).unwrap_or_default();
    p.declared
        .iter()
        .map(|d| {
            let v = saved.iter().find(|(k, _)| *k == d.name).map(|(_, v)| v);
            let v = v.filter(|v| d.values.contains(v)).cloned().unwrap_or_else(|| d.default.clone());
            (d.name.clone(), v)
        })
        .collect()
}

/// The preference attributes of `<html>`, with their leading spaces.
pub fn preference_attrs(p: &PreferencesOptions, values: &[(String, String)]) -> String {
    let mut out = String::new();
    for d in &p.declared {
        let v = values.iter().find(|(k, _)| *k == d.name).map_or(d.default.as_str(), |(_, v)| v.as_str());
        out.push_str(&format!(" {}=\"{}\"", d.attribute, escape(v)));
    }
    out
}
