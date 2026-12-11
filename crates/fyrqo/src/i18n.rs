//! Translation (RFC 0007): locale resolution, links, messages and plurals, and reader
//! preferences. The rules are `@fyrqo/i18n`'s, function for function, and both runtimes are
//! checked against the same vectors (`packages/fyrqo/spec/fixtures/i18n.json`), so a page renders the
//! same bytes in every locale on either runtime.

use crate::defaults as d;
use crate::html::escape;
use crate::js::Value;
use crate::spec::{I18nLocaleDir, I18nOptions, I18nOptionsDetectItem, I18nRouting, PreferencesOptions};
use crate::url::{Url, query_pairs};
use std::collections::HashMap;
use std::sync::Arc;

// ---------------------------------------------------------------------------------------------
// Locale resolution and links.

/// The request, as resolution reads it.
#[derive(Clone, Copy, Debug, Default)]
pub struct LocaleRequest<'a> {
    pub cookie: Option<&'a str>,
    pub accept_language: Option<&'a str>,
    pub user_agent: Option<&'a str>,
}

/// The request's locale and the path its routes are matched against.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Resolution {
    pub locale: String,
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

fn codes(o: &I18nOptions) -> impl Iterator<Item = &str> {
    o.locales.iter().map(|l| l.code.as_str())
}

fn has_code(o: &I18nOptions, code: &str) -> bool {
    codes(o).any(|c| c == code)
}

/// Whether a path keeps its URL in every locale: API routes, build files and files.
pub fn unlocalized(path: &str) -> bool {
    for p in d::I18N_UNLOCALIZED {
        if path == *p || path.strip_prefix(p).is_some_and(|rest| rest.starts_with('/')) {
            return true;
        }
    }
    path[path.rfind('/').unwrap_or(0)..].contains('.')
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

/// `URLSearchParams` serialization of pairs.
fn search_params(pairs: &[(String, String)]) -> String {
    let mut out = String::new();
    for (i, (k, v)) in pairs.iter().enumerate() {
        if i > 0 {
            out.push('&');
        }
        crate::router::form_encode(k, &mut out);
        out.push('=');
        crate::router::form_encode(v, &mut out);
    }
    out
}

/// `URLSearchParams.set`: the first pair with the name gets the value, the others go.
fn set_param(pairs: &mut Vec<(String, String)>, name: &str, value: &str) {
    match pairs.iter().position(|(k, _)| k == name) {
        Some(i) => {
            pairs[i].1 = value.to_string();
            let mut n = 0;
            pairs.retain(|(k, _)| {
                n += 1;
                n - 1 == i || k != name
            });
        }
        None => pairs.push((name.to_string(), value.to_string())),
    }
}

fn parse_params(s: &str) -> Vec<(String, String)> {
    query_pairs(s.strip_prefix('?').unwrap_or(s))
}

/// `href` in `target`, from a page in `current`. Only root-relative URLs change; external links,
/// API routes, files and URLs that already name a locale are left alone.
pub fn localize_href(o: &I18nOptions, href: &str, target: &str, current: &str, protocol: &str) -> String {
    let b = href.as_bytes();
    if b.first() != Some(&b'/') || matches!(b.get(1), Some(b'/' | b'\\')) {
        return href.to_string();
    }
    let cut = href.find(['?', '#']);
    let (path, rest) = href.split_at(cut.unwrap_or(href.len()));
    if unlocalized(path) {
        return href.to_string();
    }
    match o.routing {
        I18nRouting::Prefix | I18nRouting::PrefixExceptSource => {
            if split_prefix(o, path).0.is_some() || (o.routing != I18nRouting::Prefix && target == o.source) {
                return href.to_string();
            }
            format!("/{target}{}{rest}", if path == "/" { "" } else { path })
        }
        I18nRouting::Domain => {
            if target == current {
                return href.to_string();
            }
            match o.domains.iter().find(|(_, l)| *l == target) {
                Some((host, _)) => format!("{protocol}//{host}{href}"),
                None => href.to_string(),
            }
        }
        I18nRouting::Query => {
            let (query, hash) = rest.split_at(rest.find('#').unwrap_or(rest.len()));
            let mut pairs = parse_params(query);
            set_param(&mut pairs, &o.query_param, target);
            format!("{path}?{}{hash}", search_params(&pairs))
        }
        I18nRouting::None => href.to_string(),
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
    let mut ranges: Vec<(String, f64, usize)> = header
        .split(',')
        .enumerate()
        .filter_map(|(i, part)| {
            let mut it = part.trim().split(';');
            let tag = it.next().unwrap_or("").trim().to_lowercase();
            let q = it.map(str::trim).find(|p| p.starts_with("q=")).map_or(1.0, |p| js_number(&p[2..]));
            (!tag.is_empty() && tag != "*" && q > 0.0).then_some((tag, q, i))
        })
        .collect();
    ranges.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.2.cmp(&b.2)));
    let lower: Vec<String> = codes.iter().map(|c| c.to_lowercase()).collect();
    let base = |t: &str| t.split('-').next().unwrap_or("").to_string();
    for (tag, _, _) in &ranges {
        if let Some(i) = lower.iter().position(|c| c == tag) {
            return Some(codes[i]);
        }
        let b = base(tag);
        if let Some(i) = lower.iter().position(|c| *c == b) {
            return Some(codes[i]);
        }
        if let Some(i) = lower.iter().position(|c| base(c) == b) {
            return Some(codes[i]);
        }
    }
    None
}

/// A cookie's value from a `Cookie` header.
pub fn read_cookie(header: Option<&str>, name: &str) -> Option<String> {
    for part in header.unwrap_or("").split(';') {
        let Some(eq) = part.find('=') else { continue };
        if part[..eq].trim() != name {
            continue;
        }
        return crate::router::decode_uri_component(part[eq + 1..].trim()).ok();
    }
    None
}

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

/// The request's locale and the path its routes are matched against.
pub fn resolve(o: &I18nOptions, url: &Url, req: LocaleRequest<'_>) -> Resolution {
    let path = url.pathname.as_str();
    let prefixed = matches!(o.routing, I18nRouting::Prefix | I18nRouting::PrefixExceptSource);
    let mut named: Option<String> = None;
    if prefixed {
        let (code, stripped) = split_prefix(o, path);
        if let Some(code) = code {
            // The source's own prefix is not its URL: send it to the canonical one.
            // Leading slashes collapse to one: `/en//evil.example` must not send anyone to the
            // protocol-relative `//evil.example`.
            if o.routing == I18nRouting::PrefixExceptSource && code == o.source {
                return Resolution {
                    locale: code.to_string(),
                    redirect: Some(format!("{}{}", crate::url::local_path(&stripped), url.search)),
                    path: stripped,
                    status: Some(308),
                    ..Resolution::default()
                };
            }
            return Resolution { locale: code.to_string(), path: stripped, ..Resolution::default() };
        }
        let first = path.split('/').nth(1).unwrap_or("");
        if locale_like(first) {
            return Resolution {
                locale: o.source.clone(),
                path: path.to_string(),
                not_found: true,
                ..Resolution::default()
            };
        }
        if o.routing == I18nRouting::PrefixExceptSource && path != "/" {
            named = Some(o.source.clone());
        }
    } else if o.routing == I18nRouting::Domain {
        named = o.domains.get(url.host.as_str()).or_else(|| o.domains.get(hostname(&url.host))).cloned();
    } else if o.routing == I18nRouting::Query {
        named = url.query(&o.query_param).filter(|q| has_code(o, q));
    }
    if let Some(locale) = named {
        return Resolution { locale, path: path.to_string(), ..Resolution::default() };
    }

    let all: Vec<&str> = codes(o).collect();
    let crawler = crawler_among(o.crawlers.as_deref(), req.user_agent, req.accept_language);
    let mut vary = Vec::new();
    let mut detected: Option<String> = None;
    for item in &o.detect {
        if detected.is_some() {
            break;
        }
        match item {
            I18nOptionsDetectItem::Cookie => {
                let Some(cookie) = o.cookie.on() else { continue };
                vary.push("Cookie");
                detected = read_cookie(req.cookie, &cookie.name).filter(|c| has_code(o, c));
            }
            I18nOptionsDetectItem::Header => {
                vary.push("Accept-Language");
                if !crawler && let Some(h) = req.accept_language.filter(|h| !h.is_empty()) {
                    detected = best_fit(h, &all).map(str::to_string);
                }
            }
            I18nOptionsDetectItem::Url => {}
        }
    }
    let locale = detected.unwrap_or_else(|| o.source.clone());
    let mut out = Resolution { path: path.to_string(), vary, ..Resolution::default() };
    if o.routing == I18nRouting::Prefix || (o.routing == I18nRouting::PrefixExceptSource && locale != o.source) {
        out.redirect = Some(format!("/{locale}{}{}", if path == "/" { "" } else { path }, url.search));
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
    if path == "/" { "index.html".into() } else { format!("{}.html", &path[1..]) }
}

/// The files a prerendered page is written to, one per locale (RFC 0007 §6).
pub fn static_pages(o: &I18nOptions, path: &str) -> Vec<StaticPage> {
    let page = |url: String, file: String| StaticPage { url, file, headers: Vec::new() };
    let prefixed = |code: &str| format!("/{code}{}", if path == "/" { "" } else { path });
    let beside = |code: &str| {
        let f = file_for(path);
        format!("{}.{code}.html", f.strip_suffix(".html").unwrap_or(&f))
    };
    match o.routing {
        I18nRouting::Prefix => codes(o).map(|c| page(prefixed(c), file_for(&prefixed(c)))).collect(),
        I18nRouting::PrefixExceptSource => codes(o)
            .map(|c| {
                if c == o.source {
                    page(path.to_string(), file_for(path))
                } else {
                    page(prefixed(c), file_for(&prefixed(c)))
                }
            })
            .collect(),
        I18nRouting::Domain => o
            .domains
            .keys()
            .map(|host| page(format!("http://{host}{path}"), format!("{host}/{}", file_for(path))))
            .collect(),
        I18nRouting::Query => codes(o)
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
            for c in codes(o).filter(|c| *c != o.source) {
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
        let href = |code: &str| {
            let local = localize_href(o, &format!("{}{query}", page.path), code, page.locale, page.protocol);
            if local.starts_with("http:") || local.starts_with("https:") { local } else { format!("{base}{local}") }
        };
        let mut h = String::new();
        for l in &o.locales {
            h.push_str(&format!(
                "<link rel=\"alternate\" hreflang=\"{}\" href=\"{}\">",
                escape(&l.code),
                escape(&href(&l.code))
            ));
        }
        h.push_str(&format!("<link rel=\"alternate\" hreflang=\"x-default\" href=\"{}\">", escape(&href(&o.source))));
        if !has_canonical {
            h.push_str(&format!("<link rel=\"canonical\" href=\"{}\">", escape(&href(page.locale))));
        }
        if let Some(own) = o.locales.iter().find(|l| l.code == page.locale) {
            h.push_str(&format!("<meta property=\"og:locale\" content=\"{}\">", escape(&own.og)));
        }
        for l in o.locales.iter().filter(|l| l.code != page.locale) {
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
}

/// One page's locale: what compiled lookups (`fyrqo/i18n`) read while it renders.
#[derive(Clone, Debug)]
pub struct Page {
    pub i18n: Arc<I18n>,
    pub locale: String,
    /// `http:` or `https:`, for links to another locale's domain.
    pub protocol: String,
}

impl Page {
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

/// `plural(n, forms, id, lang)`: the form for `n`, with `#` replaced by it.
pub fn plural(page: Option<&Page>, n: &Value, forms: &Value, id: Option<u32>, lang: Option<&str>) -> Value {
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
    Value::str(render_plain(&msg, &Value::Undefined, Some(&count)))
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
    let to = target.as_str().filter(|t| has_code(o, t)).unwrap_or(&p.locale);
    Value::str(localize_href(o, h, to, &p.locale, &p.protocol))
}

/// `locale()`.
pub fn locale(page: Option<&Page>) -> Value {
    Value::str(page.map_or("", |p| p.locale.as_str()))
}

/// `locales`: each locale's code, own name and direction, in config order.
pub fn locales(page: Option<&Page>) -> Value {
    let Some(p) = page else { return Value::array(Vec::new()) };
    Value::array(
        p.i18n
            .options
            .locales
            .iter()
            .map(|l| {
                Value::object([
                    ("code", Value::str(l.code.as_str())),
                    ("name", Value::str(l.name.as_str())),
                    ("dir", Value::str(l.dir.as_str())),
                ])
            })
            .collect(),
    )
}

// ---------------------------------------------------------------------------------------------
// Reader preferences (`preference()` from `fyrqo/store`).

/// The values of declared preferences from their cookie (`name=value&…`), defaults for the rest.
pub fn read_preferences(p: &PreferencesOptions, cookie_header: Option<&str>) -> Vec<(String, String)> {
    let mut raw = "";
    for part in cookie_header.unwrap_or("").split(';') {
        if let Some(eq) = part.find('=').filter(|e| *e > 0)
            && part[..eq].trim() == p.cookie
        {
            raw = part[eq + 1..].trim();
        }
    }
    let saved = crate::router::decode_uri_component(raw).map(|s| query_pairs(&s)).unwrap_or_default();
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
