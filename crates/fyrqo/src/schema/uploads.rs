//! Typed multipart form fields use the same checks on arrival and in the generated validator.
use super::issues::{Issues, Path};
use super::{Issue, Json, Value};
use crate::multipart::{Part, Scan};
use std::collections::HashSet;

fn rules(schema: &Json) -> Option<&Json> {
    schema.get("x-fyrqo-file").filter(|v| v.is_object())
}

fn allowed(rule: &Json) -> Vec<&str> {
    rule.get("types").and_then(Json::as_array).into_iter().flatten().filter_map(Json::as_str).collect()
}

fn violation(max: Option<u64>, types: &[&str], length: usize, media: &str) -> Option<String> {
    if !types.is_empty()
        && !types.contains(&media)
        && !types.contains(&crate::http_rules::media_type(Some(media)).as_str())
    {
        return Some(format!("Expected file type {}", types.join(" or ")));
    }
    if let Some(n) = max
        && (length as u64) > n
    {
        return Some(format!("At most {n} bytes"));
    }
    None
}

pub fn file(
    value: &Value,
    path: &Path,
    issues: &mut Issues,
    max: Option<u64>,
    types: &[&str],
    nullable: bool,
) -> Value {
    let error = match value {
        Value::File(f) => violation(max, types, f.bytes.len(), &f.content_type),
        Value::Null if nullable => None,
        _ => Some("Expected file".to_owned()),
    };
    if let Some(message) = error {
        issues.add(path, || message)
    }
    value.clone()
}

pub(super) fn check(schema: &Json, value: &Value, path: &Path, issues: &mut Issues) -> Option<Value> {
    let r = rules(schema)?;
    let nullable = super::types(schema).is_some_and(|types| types.iter().any(|t| t == "null"));
    Some(file(value, path, issues, r.get("maxBytes").and_then(Json::as_u64), &allowed(r), nullable))
}

pub(super) fn typed(s: &Json, ctx: &crate::Ctx) -> bool {
    crate::http_rules::media_type(ctx.header("content-type")) == "multipart/form-data"
        && s.get("properties")
            .and_then(Json::as_object)
            .is_some_and(|fields| fields.values().any(|p| rules(p).is_some()))
}

fn part_issue(s: &Json, part: &Part, size: usize, seen: &HashSet<String>) -> Option<String> {
    let Some(rule) = s.get("properties")?.get(&part.name).and_then(rules) else {
        return part.filename.is_some().then(|| "Unexpected file".to_owned());
    };
    if part.filename.is_none() || seen.contains(&part.name) {
        return Some("Expected one file".to_owned());
    }
    let media = part.content_type.as_deref().unwrap_or("text/plain").to_ascii_lowercase();
    violation(rule.get("maxBytes").and_then(Json::as_u64), &allowed(rule), size, &media)
}

pub(super) async fn read(s: &Json, ctx: &crate::Ctx, issues: &mut Vec<Issue>) -> crate::Result<Option<Value>> {
    let invalid = || Issue { path: "/body".into(), message: "Invalid multipart form".into() };
    let Some(boundary) = ctx.header("content-type").and_then(crate::multipart::boundary) else {
        issues.push(invalid());
        return Ok(None);
    };
    let mut scan = Scan::new(&boundary);
    let mut failure = None;
    let mut seen = HashSet::new();
    let bytes = ctx
        .bytes_while(|prefix| {
            let good = scan.feed(prefix, |part, n, done| {
                if part.filename.as_deref() == Some("") && n == 0 {
                    return true;
                }
                if let Some(message) = part_issue(s, part, n, &seen) {
                    failure = Some(Issue { path: format!("/body/{}", part.name), message });
                    return false;
                }
                if done && part.filename.is_some() {
                    seen.insert(part.name.clone());
                }
                true
            });
            if !good && failure.is_none() {
                failure = Some(invalid())
            }
            good
        })
        .await;
    let body = match bytes {
        Ok(bytes) => bytes,
        Err(e) => return Err(super::unread(e)),
    };
    let read_at = ctx.platform.now_ms().floor();
    let pairs = |parts: Vec<Part>| {
        let sent = |part: &Part| part.filename.as_deref() != Some("") || !part.content.is_empty();
        parts.into_iter().filter(sent).map(move |part| part.field(read_at))
    };
    if let Some(e) = failure {
        // What was read before a file that is refused goes back into the form.
        let whole = e.path == "/body";
        issues.push(e);
        return Ok((!whole).then(|| super::fields::form(s, pairs(scan.complete(&body)), &mut Vec::new())));
    }
    let Some(parts) = scan.finish(&body) else {
        issues.push(invalid());
        return Ok(None);
    };
    Ok(Some(super::fields::form(s, pairs(parts), issues)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Body, Ctx, Url};
    use bytes::Bytes;
    use std::sync::Arc;
    const HEAD: &str =
        "--b\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"a;b\"\r\nContent-Type: IMAGE/PNG\r\n\r\n";
    fn run(body: Body) -> (Value, Vec<Issue>) {
        let op=serde_json::from_str(r#"{"body":{"type":"object","properties":{"photo":{"type":"string","format":"binary","x-fyrqo-file":{"types":["image/png"],"maxBytes":16}},"n":{"type":"integer"}},"required":["n","photo"]}}"#).unwrap();
        let (parts, _) = http::Request::builder()
            .header("content-type", "multipart/form-data; boundary=\"b\"")
            .body(())
            .unwrap()
            .into_parts();
        let ctx =
            Ctx::new(parts, Url::new("http", "example.test", "/"), body, Arc::new(crate::TestPlatform::default()));
        futures_executor::block_on(crate::schema::read_input(&op, &ctx))
    }
    #[test]
    fn file_slices_survive_chunk_boundaries() {
        let data =
            format!("{HEAD}a\r\n--b?ok\0b\r\n--b\r\nContent-Disposition: form-data; name=\"n\"\r\n\r\n5\r\n--b--\r\n");
        let stream = futures_util::stream::iter(data.into_bytes().into_iter().map(|b| Ok(Bytes::from(vec![b]))));
        let (value, issues) = run(Body::stream(stream));
        assert!(issues.is_empty(), "{issues:?}");
        let body = value.get("body");
        let Value::File(f) = body.get("photo") else { panic!("file expected") };
        assert_eq!(f.name, "a;b");
        assert_eq!(&f.bytes[..], b"a\r\n--b?ok\0b");
        assert_eq!(body.get("n").to_json().as_deref(), Some("5"));
    }
    #[test]
    fn file_types_accept_parameters_on_the_declared_media_type_only() {
        let data = format!("{HEAD}ok\r\n--b\r\nContent-Disposition: form-data; name=\"n\"\r\n\r\n5\r\n--b--\r\n");
        let (_, issues) = run(Body::from(data.replace("IMAGE/PNG", "IMAGE/PNG; name=photo")));
        assert!(issues.is_empty(), "{issues:?}");
        let (_, issues) = run(Body::from(data.replace("IMAGE/PNG", "image/pngx; name=photo")));
        assert_eq!(issues[0].message, "Expected file type image/png");
    }

    #[test]
    fn refuses_upload_before_polling_the_remaining_stream() {
        let mut first = Some(Bytes::from(format!("{HEAD}{}", "x".repeat(17))));
        let stream = futures_util::stream::poll_fn(move |_| {
            std::task::Poll::Ready(Some(Ok(first.take().expect("read after limit"))))
        });
        let (_, issues) = run(Body::stream(stream));
        assert_eq!(issues, vec![Issue { path: "/body/photo".into(), message: "At most 16 bytes".into() }]);
        let (_, issues) = run(Body::from(HEAD.replace("IMAGE/PNG", "text/plain")));
        assert_eq!(issues[0].message, "Expected file type image/png");
    }
}
