//! JSON Schema validation for `route()` input: the same keywords, coercions and messages as
//! `@fyrqo/openapi`'s `validate.ts`, so an invalid request gets the same problem response on
//! both runtimes. Schemas come from `dist/server/operations.json` (written at build time).

#[doc(hidden)]
pub mod compiled;
mod fields;
mod issues;
mod uploads;
mod validation;
use crate::js::{Key, Object, Value};
use compiled::{Program, run};
use regex_lite::Regex;
use serde_json::Value as Json;
use std::collections::HashMap;
use std::sync::{OnceLock, PoisonError, RwLock};

/// One validation failure: a JSON Pointer and a message.
#[derive(Debug, Clone, PartialEq)]
pub struct Issue {
    pub path: String,
    pub message: String,
}

fn full(issues: &[Issue]) -> bool {
    u64::try_from(issues.len()).is_ok_and(|n| n >= crate::defaults::SCHEMA_MAX_ISSUES)
}

fn issue(issues: &mut Vec<Issue>, path: &str, message: impl Into<String>) {
    if full(issues) {
        return;
    }
    issues.push(Issue { path: path.to_string(), message: message.into() });
}

/// The formats checked, from the rules both runtimes share (`defaults.ts`).
fn format_re(name: &str) -> Option<&'static Regex> {
    use crate::defaults as d;
    static RES: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    let all = RES.get_or_init(|| {
        [
            ("email", d::SCHEMA_FORMAT_EMAIL),
            ("uuid", d::SCHEMA_FORMAT_UUID),
            ("uri", d::SCHEMA_FORMAT_URI),
            ("date", d::SCHEMA_FORMAT_DATE),
            ("date-time", d::SCHEMA_FORMAT_DATE_TIME),
        ]
        .into_iter()
        .map(|(k, p)| (k, Regex::new(p).expect("format regex")))
        .collect()
    });
    all.iter().find(|(k, _)| *k == name).map(|(_, r)| r)
}

fn numeric(s: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(crate::defaults::SCHEMA_NUMERIC).expect("numeric regex")).is_match(s)
}

/// Whether `text` matches the schema's `pattern`; one that doesn't compile matches nothing. Compiled patterns are
/// kept for reuse up to a bound, so a schema's patterns are compiled once, not per request.
fn matches_pattern(pattern: &str, text: &str) -> bool {
    static PATTERNS: OnceLock<RwLock<HashMap<String, Option<Regex>>>> = OnceLock::new();
    let cache = PATTERNS.get_or_init(Default::default);
    if let Some(known) = cache.read().unwrap_or_else(PoisonError::into_inner).get(pattern) {
        return known.as_ref().is_some_and(|r| r.is_match(text));
    }
    let compiled = Regex::new(pattern).ok();
    let found = compiled.as_ref().is_some_and(|r| r.is_match(text));
    let mut cache = cache.write().unwrap_or_else(PoisonError::into_inner);
    if u64::try_from(cache.len()).is_ok_and(|n| n < crate::defaults::SCHEMA_PATTERN_CACHE) {
        cache.insert(pattern.to_string(), compiled);
    }
    found
}

fn type_of(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Array(_) => "array",
        Value::Number(n) if n.fract() == 0.0 && n.is_finite() => "integer",
        Value::Number(_) => "number",
        Value::Bool(_) => "boolean",
        Value::String(_) => "string",
        Value::Object(_) => "object",
        _ => "undefined",
    }
}

fn matches(want: &str, v: &Value) -> bool {
    if let Value::Number(n) = v
        && (!n.is_finite() || (want == "integer" && n.abs() > 9_007_199_254_740_991.0))
    {
        return false;
    }
    let t = type_of(v);
    want == t || (want == "number" && t == "integer")
}

fn types(s: &Json) -> Option<Vec<String>> {
    match s.get("type") {
        Some(Json::String(t)) => Some(vec![t.clone()]),
        Some(Json::Array(a)) => Some(a.iter().filter_map(|t| t.as_str().map(str::to_string)).collect()),
        _ => None,
    }
}

fn show(v: &Json) -> String {
    Value::from(v.clone()).to_json().unwrap_or_default()
}

fn num(n: f64) -> String {
    Value::Number(n).to_js_string()
}

fn plural(n: f64, word: &str) -> String {
    format!("{} {word}{}", num(n), if n == 1.0 { "" } else { "s" })
}

fn same(a: &Json, b: &Value) -> bool {
    fn eq(a: &Json, b: &Value, depth: u64) -> bool {
        match (a, b) {
            // No deeper, as in JavaScript: two empty lists there are not the same either.
            (Json::Array(_) | Json::Object(_), _) if depth >= crate::defaults::SCHEMA_MAX_DEPTH => false,
            (Json::Null, Value::Null) => true,
            (Json::Bool(x), Value::Bool(y)) => x == y,
            (Json::String(x), Value::String(y)) => x.as_str() == y.as_ref(),
            (Json::Number(x), Value::Number(y)) => x.as_f64() == Some(*y),
            (Json::Array(xs), Value::Array(ys)) => {
                xs.len() == ys.len() && xs.iter().zip(ys.iter()).all(|(x, y)| eq(x, y, depth + 1))
            }
            (Json::Object(xs), Value::Object(ys)) => {
                xs.len() == ys.len() && xs.iter().all(|(k, x)| ys.get(k).is_some_and(|y| eq(x, y, depth + 1)))
            }
            _ => false,
        }
    }
    eq(a, b, 0)
}

fn coerce(s: &Json, v: &Value) -> Value {
    let Some(t) = types(s) else { return v.clone() };
    compiled::coerce(&t.iter().map(String::as_str).collect::<Vec<_>>(), v.clone())
}

/// Validates `value`; returns it with defaults filled in, plus any issues. `strings` coerces
/// URL strings to the types the schema asks for (path params, query, forms).
pub fn validate(schema: &Json, value: &Value, path: &str, strings: bool) -> (Value, Vec<Issue>) {
    validation::check(schema, value, path, strings)
}

pub use crate::spec::Operation;

pub fn parse_search(op: &Operation, ctx: &crate::Ctx, strict: bool) -> std::result::Result<Value, Vec<Issue>> {
    search_with(op, ctx, strict, None)
}

pub(crate) fn search_with(
    op: &Operation,
    ctx: &crate::Ctx,
    strict: bool,
    query: Option<compiled::Check>,
) -> std::result::Result<Value, Vec<Issue>> {
    let Some(schema) = &op.query else { return Ok(Value::object(Vec::<(String, Value)>::new())) };
    let mut raw = fields::query(schema, ctx);
    let (mut value, mut issues) = run(query, schema, Value::Object(std::sync::Arc::new(raw.clone())), "/search", true);
    if !issues.is_empty() && !strict {
        for i in &issues {
            if let Some(key) = i.path.split('/').nth(2) {
                raw.shift_remove(&key.replace("~1", "/").replace("~0", "~"));
            }
        }
        (value, issues) = run(query, schema, Value::Object(std::sync::Arc::new(raw)), "/search", true);
    }
    if issues.is_empty() { Ok(value) } else { Err(issues) }
}

/// Reads and validates params, query and body like `readInput` in `@fyrqo/openapi`.
pub async fn read_input(op: &Operation, ctx: &crate::Ctx) -> (Value, Vec<Issue>) {
    let (input, issues, _) = read_input_raw(op, ctx).await;
    (input, issues)
}

/// [`read_input`] with the app's codecs (RFC 0031 §6): a body of a codec's type is decoded by it; with codecs, a
/// body of a type no one reads is the 415 returned as `Err`.
///
/// # Errors
/// The 415 answer, for a body of a type neither a codec nor the server reads; the 413 of a body over `bodyLimit`.
pub async fn read_input_with(
    op: &Operation,
    ctx: &crate::Ctx,
    codecs: Option<&[std::sync::Arc<dyn crate::codec::Codec>]>,
) -> std::result::Result<(Value, Vec<Issue>), crate::Response> {
    read_input_coded(op, ctx, codecs, &Program::default(), None).await.map_err(unread_answer)
}

/// [`read_input`], with the body as it was sent (form fields as text), before validation: a form's values. A body
/// over `bodyLimit` is an issue at `/body` here; [`read_form_input`] answers it with the 413.
pub async fn read_input_raw(op: &Operation, ctx: &crate::Ctx) -> (Value, Vec<Issue>, Value) {
    match read_form_input(op, ctx).await {
        Ok(read) => read,
        Err(_) => {
            let mut issues = Vec::new();
            issue(&mut issues, "/body", "Payload Too Large");
            (Value::Undefined, issues, Value::Undefined)
        }
    }
}

/// [`read_input_raw`] for a page action: `Err` the 413 of a body over `bodyLimit`, the answer as on the TS runtime.
///
/// # Errors
/// The 413 answer, for a body past the route's `bodyLimit`.
pub async fn read_form_input(
    op: &Operation,
    ctx: &crate::Ctx,
) -> std::result::Result<(Value, Vec<Issue>, Value), crate::Response> {
    // Without codecs every body type is read: there is no 415 to answer.
    let mut raw = Value::Undefined;
    let read = read_input_coded(op, ctx, None, &Program::default(), Some(&mut raw)).await;
    let (input, issues) = read.map_err(unread_answer)?;
    Ok((input, issues, raw))
}

/// The error of a request whose body could not be read to its end. The handler does not run: part of a body is not
/// "no body". A 413 is that of a body without a `Content-Length`, which is only measured as it is read, here.
fn unread(e: crate::Error) -> crate::Error {
    match e {
        crate::Error::Http { .. } | crate::Error::Thrown { name: "AbortError", .. } => e,
        _ => crate::error(400, "Bad Request"),
    }
}

/// Such an error as an answer, for who reads the input without a request to answer.
fn unread_answer(e: crate::Error) -> crate::Response {
    match e {
        crate::Error::Response(r) => r,
        crate::Error::Http { status: 413, .. } => crate::response::payload_too_large(),
        crate::Error::Http { status, message } => error_json(status, &message),
        // The visitor left while sending it: nobody reads this.
        _ => crate::response::empty(499),
    }
}

/// The body by the app's codecs: `Ok(None)` for the built-in types (or no codecs), else its value or why it could
/// not be decoded; `Err` the 415 for a type no one reads, or the 413 of a body over `bodyLimit` (counted in the bytes
/// received, before the codec sees any: it never decodes past the limit).
async fn coded_body(
    ctx: &crate::Ctx,
    codecs: Option<&[std::sync::Arc<dyn crate::codec::Codec>]>,
) -> crate::Result<Option<std::result::Result<Value, String>>> {
    let Some(codecs) = codecs else { return Ok(None) };
    let content_type = ctx.header("content-type");
    let ty = crate::http_rules::media_type(content_type);
    let ours = codecs.iter().any(|c| crate::http_rules::media_type(Some(c.media_type())) == ty);
    // Read only for a codec's type: a built-in body is read below, as before.
    let bytes = if ours {
        match ctx.bytes().await {
            Ok(b) => b,
            Err(e) => return Err(unread(e)),
        }
    } else {
        bytes::Bytes::new()
    };
    match crate::codec::read(codecs, content_type, &bytes) {
        None => Ok(None),
        Some(crate::codec::Read::Value(v)) => Ok(Some(Ok(v))),
        Some(crate::codec::Read::Issue(message)) => Ok(Some(Err(message))),
        Some(crate::codec::Read::Unsupported(r)) => Err(crate::Error::Response(r)),
    }
}

/// The input, checked, and its issues. `raw`: takes the body as it was sent.
pub(crate) async fn read_input_coded(
    op: &Operation,
    ctx: &crate::Ctx,
    codecs: Option<&[std::sync::Arc<dyn crate::codec::Codec>]>,
    program: &Program,
    raw: Option<&mut Value>,
) -> crate::Result<(Value, Vec<Issue>)> {
    let input = |params, query, body| {
        let fields = [("params", params), ("query", query), ("body", body)];
        Value::fields(fields.map(|(name, value)| (Key::fixed(name), value)).into())
    };
    let mut issues = Vec::new();
    let params = Value::object(ctx.params.iter().map(|(k, v)| (k.clone(), Value::str(v.as_str()))));
    let params = match &op.params {
        Some(s) => {
            let (v, i) = run(program.params, s, params, "/params", true);
            issues.extend(i);
            v
        }
        None => params,
    };
    let mut query = Value::object(Vec::<(String, Value)>::new());
    if let Some(s) = &op.query {
        let raw = fields::query(s, ctx);
        let (v, i) = run(program.query, s, Value::Object(std::sync::Arc::new(raw)), "/query", true);
        issues.extend(i);
        query = v;
    }
    let mut body = Value::Undefined;
    if let Some(s) = &op.body {
        let before = issues.len();
        let (value, strings, bad) = match coded_body(ctx, codecs).await? {
            Some(Ok(v)) => (v, false, None),
            Some(Err(message)) => (Value::Undefined, false, Some(message)),
            None if uploads::typed(s, ctx) => match uploads::read(s, ctx, &mut issues).await? {
                Some(v) => (v, true, None),
                None => return Ok((input(params, query, body), issues)),
            },
            None => built_in_body(s, ctx, &mut issues).await?,
        };
        if let Some(raw) = raw {
            *raw = value.clone();
        }
        if issues.len() > before {
            return Ok((input(params, query, body), issues));
        }
        if let Some(message) = bad {
            issue(&mut issues, "/body", message);
        } else if matches!(value, Value::Undefined) {
            if !op.body_optional {
                issue(&mut issues, "/body", "Required");
            }
        } else {
            let (v, i) = run(program.body, s, value, "/body", strings);
            issues.extend(i);
            body = v;
        }
    }
    Ok((input(params, query, body), issues))
}

/// A body of a built-in type, as `readBody` in `@fyrqo/openapi` reads it: form fields as text, anything else as
/// JSON. The value, whether it is text fields, and why it is not JSON; `Err` the 413 of a body over `bodyLimit`, as
/// the TS runtime answers one before the handler runs.
async fn built_in_body(
    s: &Json,
    ctx: &crate::Ctx,
    issues: &mut Vec<Issue>,
) -> crate::Result<(Value, bool, Option<String>)> {
    let ty = crate::http_rules::media_type(ctx.header("content-type"));
    if matches!(&*ty, "application/x-www-form-urlencoded" | "multipart/form-data") {
        return match ctx.form().await {
            Ok(pairs) => {
                let value = fields::form(s, pairs.into_iter().map(|(k, v)| (k, Value::str(v))), issues);
                Ok((value, true, None))
            }
            Err(crate::Error::Http { status: 400, message }) => Ok((Value::Undefined, true, Some(message))),
            Err(e) => Err(unread(e)),
        };
    }
    let bytes = ctx.bytes().await.map_err(unread)?;
    let text = crate::body::text(&bytes);
    if text.is_empty() {
        return Ok((Value::Undefined, false, None));
    }
    Ok(match ctx.read_json(text.as_bytes()) {
        Ok(value) => (value, false, None),
        Err(_) => (Value::Undefined, false, Some("Invalid JSON".to_string())),
    })
}

/// The field an issue under `/body/` is about, as `fieldOf` in `@fyrqo/openapi`: the longest name sent that its
/// path starts with (the validator writes names as they are), else its first segment as a JSON Pointer.
fn field_of(rest: &str, sent: &[&str]) -> String {
    let mut field: Option<&str> = None;
    for k in sent {
        let starts = rest == *k || rest.strip_prefix(*k).is_some_and(|r| r.starts_with('/'));
        if starts && field.is_none_or(|f| k.len() > f.len()) {
            field = Some(*k);
        }
    }
    match field {
        Some(f) => f.to_string(),
        None => rest.split('/').next().unwrap_or_default().replace("~1", "/").replace("~0", "~"),
    }
}

/// The `form` of a page whose action's input was invalid, as `formState` in `@fyrqo/openapi` (RFC 0019): the body's
/// text fields as sent (a list for one that holds a list), the first message of each field under `/body`, and every
/// issue.
pub fn form_state(raw: &Value, issues: &[Issue]) -> Value {
    let mut values = Object::new();
    let mut sent: Vec<&str> = Vec::new();
    if let Value::Object(o) = raw {
        for (k, v) in o.iter() {
            sent.push(k);
            let text = |v: &Value| matches!(v, Value::String(_));
            if text(v) || matches!(v, Value::Array(items) if items.iter().all(text)) {
                values.set(k.clone(), v.clone());
            }
        }
    }
    let mut errors = Object::new();
    for i in issues {
        let Some(rest) = i.path.strip_prefix("/body/") else { continue };
        errors.set_new(field_of(rest, &sent).into(), Value::str(i.message.as_str()));
    }
    let list = issues
        .iter()
        .map(|i| Value::object([("path", Value::str(i.path.as_str())), ("message", Value::str(i.message.as_str()))]))
        .collect();
    Value::object([
        ("values", Value::Object(std::sync::Arc::new(values))),
        ("errors", Value::Object(std::sync::Arc::new(errors))),
        ("issues", Value::array(list)),
    ])
}

/// An RFC 9457 problem response; the same bytes as `problem()` in `@fyrqo/openapi`.
pub fn problem(status: u16, title: &str, detail: Option<&str>, errors: Option<&[Issue]>) -> crate::Response {
    typed_problem("about:blank", status, title, detail, errors)
}

/// An error as a server writes it for a request that does not take HTML: an RFC 9457 problem. `message` repeats
/// `detail`, where clients of earlier versions read it.
pub fn error_json(status: u16, detail: &str) -> crate::Response {
    let title = crate::http_rules::status_title(status);
    let mut json = String::with_capacity(2 * detail.len() + title.len() + 96);
    json.push_str(r#"{"type":"about:blank","title":"#);
    crate::js::write_json_string(&mut json, title);
    json.push_str(r#","status":"#);
    crate::js::write_number(&mut json, f64::from(status));
    for name in [r#","detail":"#, r#","message":"#] {
        json.push_str(name);
        crate::js::write_json_string(&mut json, detail);
    }
    json.push('}');
    problem_with(status, json)
}

fn problem_answer(status: u16, fields: Vec<(&str, Value)>) -> crate::Response {
    problem_with(status, Value::object(fields).to_json().unwrap_or_default())
}

fn problem_with(status: u16, json: String) -> crate::Response {
    let status = http::StatusCode::from_u16(status).unwrap_or(http::StatusCode::BAD_REQUEST);
    if crate::response::null_body_status(status) {
        return crate::response::empty(status.as_u16());
    }
    let mut r = http::Response::new(crate::Body::from(json));
    *r.status_mut() = status;
    r.headers_mut().insert(http::header::CONTENT_TYPE, http::HeaderValue::from_static("application/problem+json"));
    r
}

/// `problem`, of the problem type `kind` (RFC 9457 §3.1.1) rather than `about:blank`.
pub fn typed_problem(
    kind: &str,
    status: u16,
    title: &str,
    detail: Option<&str>,
    errors: Option<&[Issue]>,
) -> crate::Response {
    let mut fields =
        vec![("type", Value::str(kind)), ("title", Value::str(title)), ("status", Value::Number(f64::from(status)))];
    if let Some(d) = detail {
        fields.push(("detail", Value::str(d)));
    }
    if let Some(e) = errors {
        let list = e
            .iter()
            .map(|i| {
                Value::object([("path", Value::str(i.path.as_str())), ("message", Value::str(i.message.as_str()))])
            })
            .collect();
        fields.push(("errors", Value::array(list)));
    }
    problem_answer(status, fields)
}

/// `problem(status, details)` from compiled TS: `{ type, title, status, ...details }`.
pub fn problem_value(status: &Value, details: &Value) -> crate::Response {
    let code = crate::js::status_or(status, 500);
    let mut o = Object::new();
    o.insert(
        "type".into(),
        match details.get("type") {
            Value::Undefined | Value::Null => Value::str("about:blank"),
            t => t,
        },
    );
    o.insert(
        "title".into(),
        match details.get("title") {
            Value::Undefined | Value::Null => Value::str(crate::http_rules::status_title(code)),
            t => t,
        },
    );
    o.insert("status".into(), Value::Number(f64::from(code)));
    for (k, v) in details.entries() {
        if !matches!(v, Value::Undefined) {
            o.insert(k, v);
        }
    }
    let body = Value::Object(std::sync::Arc::new(o)).to_json().unwrap_or_default();
    let mut r = http::Response::new(crate::Body::from(body));
    *r.status_mut() = http::StatusCode::from_u16(code).unwrap_or(http::StatusCode::INTERNAL_SERVER_ERROR);
    r.headers_mut().insert(http::header::CONTENT_TYPE, http::HeaderValue::from_static("application/problem+json"));
    r
}

/// The 400 for invalid `route()` input.
pub fn invalid(issues: &[Issue]) -> crate::Response {
    problem(400, "Bad Request", Some("The request is invalid."), Some(issues))
}

/// `application/json` and the `+json` types (`application/problem+json`): the bodies response validation checks,
/// as `isJsonType` in `@fyrqo/openapi`.
pub fn is_json_type(content_type: Option<&str>) -> bool {
    let t = content_type.unwrap_or_default().split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
    t == "application/json" || (t.starts_with("application/") && t.ends_with("+json"))
}

/// The detail of a response that breaks its schema: the text of `responseMismatch` in `@fyrqo/openapi`.
pub fn response_mismatch(operation: &str, status: u16) -> String {
    format!("The {status} response of {operation} does not match its schema.")
}

/// Response validation (`api.validateResponses`), as `checkResponse` in `@fyrqo/openapi`: an endpoint's JSON answer is
/// checked against the schema its operation declares for the status (else for `default`). One that doesn't match
/// becomes a 500 problem naming the operation (`GET /api/users/[id]`) and each wrong field, with the same bytes as
/// the TS runtime's, and is logged; any other answer comes back as it was.
pub async fn check_response(op: &Operation, operation: &str, response: crate::Response) -> crate::Response {
    response_with(op, operation, response, &Program::default()).await
}

pub(crate) async fn response_with(
    op: &Operation,
    operation: &str,
    response: crate::Response,
    program: &Program,
) -> crate::Response {
    let status = response.status().as_u16();
    let Some(schema) = op.responses.as_ref().and_then(|r| r.get(&status.to_string()).or_else(|| r.get("default")))
    else {
        return response;
    };
    let content_type = response.headers().get(http::header::CONTENT_TYPE).and_then(|v| v.to_str().ok());
    if !is_json_type(content_type) {
        return response;
    }
    let (parts, body) = response.into_parts();
    let bytes = body.bytes(None).await.ok();
    let parsed = bytes.as_ref().and_then(|b| serde_json::from_slice::<Json>(crate::body::without_bom(b)).ok());
    let issues = match parsed {
        Some(json) => {
            let code = status.to_string();
            let key =
                if op.responses.as_ref().is_some_and(|r| r.contains_key(&code)) { code.as_str() } else { "default" };
            run(program.responses.get(key).copied(), schema, Value::from(json), "", false).1
        }
        None => vec![Issue { path: String::new(), message: "Invalid JSON".into() }],
    };
    if issues.is_empty() {
        return http::Response::from_parts(parts, crate::Body::Full(bytes.unwrap_or_default()));
    }
    let detail = response_mismatch(operation, status);
    let lines: Vec<String> =
        issues.iter().map(|i| format!("  {}: {}", if i.path.is_empty() { "/" } else { &i.path }, i.message)).collect();
    eprintln!("[fyrqo] {detail}\n{}", lines.join("\n"));
    problem(500, crate::http_rules::status_title(500), Some(&detail), Some(&issues))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn compound_schemas_and_limits() {
        let schema = json!({"anyOf":[{"type":"integer"},{"type":"string"}],"not":{"const":0},"minimum":2});
        assert!(!issues(schema.clone(), json!(0), false).is_empty());
        assert!(!issues(schema.clone(), json!(1), false).is_empty());
        assert!(issues(schema, json!(2), false).is_empty());
        let local = json!({"$defs":{"name":{"type":"string"}},"allOf":[{"$ref":"#/$defs/name"},{"minLength":2}]});
        assert!(!issues(local, json!("x"), false).is_empty());
        assert!(!issues(json!({"oneOf":[true,true]}), json!(1), false).is_empty());
        assert!(!issues(json!({"type":"integer"}), json!("9007199254740993"), true).is_empty());
        let array = json!(vec![0; 1000]);
        assert_eq!(issues(json!({"items":false}), array.clone(), false).len(), 100);
        assert_eq!(issues(json!({"items":false,"maxItems":2}), array, false).len(), 1);
    }

    fn issues(schema: Json, v: Json, strings: bool) -> Vec<(String, String)> {
        validate(&schema, &Value::from(v), "", strings).1.into_iter().map(|i| (i.path, i.message)).collect()
    }

    #[test]
    fn messages_match_the_ts_validator() {
        let q = json!({ "type": "object", "properties": { "page": { "type": "integer", "minimum": 1 } }, "required": ["page"] });
        assert_eq!(issues(q.clone(), json!({ "page": "0x10" }), true), [("/page".into(), "Expected integer".into())]);
        assert_eq!(issues(q.clone(), json!({ "page": "0" }), true), [("/page".into(), "At least 1".into())]);
        assert_eq!(issues(q, json!({}), false), [("/page".into(), "Required".into())]);
        assert_eq!(
            issues(json!({ "enum": ["a", 1] }), json!("b"), false),
            [(String::new(), "Expected one of: \"a\", 1".into())]
        );
        assert_eq!(issues(json!({ "type": "string", "maxLength": 2 }), json!("😀😀"), false), []);
        assert_eq!(
            issues(json!({ "type": ["string", "null"] }), json!(1.5), false),
            [(String::new(), "Expected string or null".into())]
        );
        let (v, _) = validate(
            &json!({ "type": "object", "properties": { "r": { "type": "array", "default": ["user"] } } }),
            &Value::from(json!({ "x": 1 })),
            "",
            false,
        );
        assert_eq!(v.to_json().unwrap(), r#"{"r":["user"],"x":1}"#);
    }

    #[test]
    fn an_error_is_written_as_the_problem_of_its_fields() {
        for status in [400, 404, 418, 500, 599] {
            for detail in ["", "Not Found", "a \"b\" \\ \n \u{1} \u{2028} é"] {
                let title = crate::http_rules::status_title(status);
                let (kind, detail_value) = (Value::str("about:blank"), || Value::str(detail));
                let of = [("type", kind), ("title", Value::str(title)), ("status", Value::from(status))];
                let fields = of.into_iter().chain([("detail", detail_value()), ("message", detail_value())]);
                let (own, other) = (error_json(status, detail), problem_answer(status, fields.collect()));
                assert_eq!((own.status(), own.headers()), (other.status(), other.headers()));
                let (crate::Body::Full(own), crate::Body::Full(other)) = (own.into_body(), other.into_body()) else {
                    panic!("two texts");
                };
                assert_eq!(own, other);
            }
        }
        assert!(error_json(204, "x").body().is_empty());
    }

    #[test]
    fn problems_are_rfc_9457() {
        let r = invalid(&[Issue { path: "/query/page".into(), message: "Expected integer".into() }]);
        assert_eq!(r.headers()["content-type"], "application/problem+json");
        assert_eq!(r.status(), 400);
    }
}
