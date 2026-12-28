//! Body codecs (RFC 0031 §6): more body types than the built-in JSON, form data, `text/*` and bytes, as `codecs` in
//! `src/hooks.ts` gives the TypeScript runtime (`packages/fyrqo/src/server/codecs.ts`). A request body of a codec's
//! type is decoded before `route()` validates it; the data an endpoint returns (rather than a `Response`) is written
//! in the type `Accept` asks for. JSON stays built in and is offered first.
//!
//! A codec is a type implementing [`Codec`], given to the app with [`crate::AppBuilder::codec`]. In an app compiled
//! from TypeScript, mark it `#[fyrqo::codec("application/x-ndjson")]` (with `Default`): the build registers it, and
//! warns for each TS codec no Rust codec has the type of.

use crate::js::Value;
use crate::{Body, Response};
use http::{HeaderValue, header};
use std::sync::Arc;

/// A body type, with the contract of the TypeScript `Codec`: `media_type` is matched without parameters, case
/// aside; `decode` turns a request body into the value `route()` validates (an `Err` answers 400 with its message);
/// `encode` turns the data an endpoint returns into the response body.
pub trait Codec: crate::MaybeSend + crate::MaybeSync {
    fn media_type(&self) -> &str;
    fn decode(&self, body: &[u8]) -> Result<Value, String>;
    fn encode(&self, data: &Value) -> Result<Vec<u8>, String>;
}

/// The app's codecs.
pub type Codecs = Arc<[Arc<dyn Codec>]>;

const JSON_TYPE: &str = "application/json";
const FORM_TYPES: [&str; 2] = ["application/x-www-form-urlencoded", "multipart/form-data"];

/// A codec a crate declares with `#[fyrqo::codec("type")]`, checked to be for that type: the build matches TS
/// codecs with Rust ones by the declared type, so the two must agree.
///
/// # Panics
/// When the codec's `media_type()` is another type than it declares: at start, before any request.
pub fn declared(ty: &str, codec: Arc<dyn Codec>) -> Arc<dyn Codec> {
    let own = crate::http_rules::media_type(Some(codec.media_type()));
    assert!(
        own == crate::http_rules::media_type(Some(ty)),
        "#[fyrqo::codec(\"{ty}\")] is on a codec whose media_type() is \"{}\"",
        codec.media_type()
    );
    codec
}

/// Data an endpoint returns rather than a `Response` (compiled `return data`): the app writes it by `Accept` with
/// its codecs once the handler (and its own `after` hooks) are done.
#[derive(Clone)]
pub struct Data(pub Value);

// Wasm is single-threaded: the value never crosses a thread (a response's extensions must be `Send + Sync`, and a
// `Value` there may hold a fetched response, which is not).
#[cfg(target_arch = "wasm32")]
unsafe impl Send for Data {}
#[cfg(target_arch = "wasm32")]
unsafe impl Sync for Data {}

/// The answer for data a handler returns: the app replaces it with the data written by `Accept`. Headers set on it
/// (by the handler's `after` hooks) are kept.
pub fn data(value: Value) -> Response {
    let mut r = http::Response::new(Body::Empty);
    r.extensions_mut().insert(Data(value));
    r
}

/// The answer for what a handler returned in portable code: [`data`], unless it is an answer itself.
///
/// # Errors
/// The error or answer the handler returned (`return error(403)`).
pub fn returned(value: Value) -> crate::Result<Response> {
    crate::answers::unless_error(value).and_then(crate::answers::data_of).map(data)
}

/// Whether the server reads a body of this type itself (the built-in types, as before codecs).
fn built_in(ty: &str) -> bool {
    ty == JSON_TYPE
        || (ty.starts_with("application/") && ty.ends_with("+json"))
        || FORM_TYPES.contains(&ty)
        || ty.starts_with("text/")
        || ty == "application/octet-stream"
}

fn problem(status: u16, detail: &str) -> Response {
    crate::schema::problem(status, crate::http_rules::status_title(status), Some(detail), None)
}

/// How a request body is read with the codecs.
pub enum Read {
    /// Decoded (`Undefined` for an empty body).
    Value(Value),
    /// The codec could not decode it: the message for `/body`.
    Issue(String),
    /// No codec reads its type, nor the server: the 415 to answer.
    Unsupported(Response),
}

/// A body by the codec of `content_type`; `None` for the built-in types, read as they always were.
pub fn read(codecs: &[Arc<dyn Codec>], content_type: Option<&str>, body: &[u8]) -> Option<Read> {
    let ty = crate::http_rules::media_type(content_type);
    if let Some(c) = codecs.iter().find(|c| crate::http_rules::media_type(Some(c.media_type())) == ty) {
        if body.is_empty() {
            return Some(Read::Value(Value::Undefined));
        }
        return Some(match c.decode(body) {
            Ok(v) => Read::Value(v),
            Err(e) => Read::Issue(format!("Invalid {}: {e}", c.media_type())),
        });
    }
    if ty.is_empty() || built_in(&ty) {
        return None;
    }
    let mut types: Vec<&str> = vec![JSON_TYPE];
    types.extend(FORM_TYPES);
    types.extend(codecs.iter().map(|c| c.media_type()));
    Some(Read::Unsupported(problem(415, &format!("Content-Type {ty} is not supported: send {}.", types.join(", ")))))
}

/// What [`offers`] gives.
type Offers<'a> = (Vec<&'a str>, Vec<Option<&'a Arc<dyn Codec>>>);

/// The types the app writes data in, JSON first, and the codec of each (`None`: the built-in JSON).
fn offers(codecs: &[Arc<dyn Codec>]) -> Offers<'_> {
    let own = codecs.iter().find(|c| crate::http_rules::media_type(Some(c.media_type())) == JSON_TYPE);
    let rest = codecs.iter().filter(|c| own.is_none_or(|o| !Arc::ptr_eq(o, c)));
    let mut types = vec![JSON_TYPE];
    let mut by = vec![own];
    for c in rest {
        types.push(c.media_type());
        by.push(Some(c));
    }
    (types, by)
}

/// The type data is written in for `accept` (JSON or a codec's, lowercase, without parameters); `None` when `Accept`
/// names none (the 406). What the response cache keys an endpoint's copy by, as `responseType` on the TS runtime.
pub fn response_type(codecs: &[Arc<dyn Codec>], accept: Option<&str>) -> Option<String> {
    let (types, _) = offers(codecs);
    let at = crate::http_rules::negotiate(accept, &types)?;
    types.get(at).map(|t| crate::http_rules::media_type(Some(t)).into_owned())
}

/// `data` written as `accept` asks: JSON (as `json()` writes it) or a codec's type; a 406 for none, a 204 for
/// `undefined`. Always `Vary: Accept`.
///
/// # Errors
/// The codec's own, when it can't encode the data.
pub fn respond(codecs: &[Arc<dyn Codec>], accept: Option<&str>, data: &Value) -> crate::Result<Response> {
    let (types, by) = offers(codecs);
    let mut r = match crate::http_rules::negotiate(accept, &types) {
        None => problem(406, &format!("Accept names none of the types sent here: {}.", types.join(", "))),
        Some(_) if matches!(data, Value::Undefined) => {
            let mut r = http::Response::new(Body::Empty);
            *r.status_mut() = http::StatusCode::NO_CONTENT;
            r
        }
        Some(i) => match by.get(i).copied().flatten() {
            None => crate::response::json(data),
            Some(c) => {
                let body = c.encode(data).map_err(crate::other)?;
                let mut r = http::Response::new(Body::from(body));
                let ty = HeaderValue::from_str(c.media_type()).map_err(|e| crate::other(e.to_string()))?;
                r.headers_mut().insert(header::CONTENT_TYPE, ty);
                // Held whole: with `app.etag`, a GET answer is tagged over the encoded body, as JSON is.
                r.extensions_mut().insert(crate::response::Buffered);
                r
            }
        },
    };
    r.headers_mut().insert(header::VARY, HeaderValue::from_static("Accept"));
    Ok(r)
}

/// A handler's answer, with the data it returned (a [`data`] response) written by `Accept`; any other as it is.
/// The headers its `after` hooks set on it are kept, past `Content-Type` and `Vary`.
///
/// # Errors
/// The codec's own, when it can't encode the data.
pub fn answer(codecs: &[Arc<dyn Codec>], accept: Option<&str>, mut r: Response) -> crate::Result<Response> {
    let Some(Data(value)) = r.extensions_mut().remove::<Data>() else { return Ok(r) };
    let mut out = respond(codecs, accept, &value)?;
    for (name, v) in r.headers() {
        if !out.headers().contains_key(name) {
            out.headers_mut().append(name, v.clone());
        }
    }
    Ok(out)
}

/// [`answer`] with the codecs an endpoint call put on `ctx`: what a `route()`'s own `after` hooks run on, so they see
/// the encoded answer, as on the TS runtime. Any other answer as it is.
///
/// # Errors
/// The codec's own, when it can't encode the data.
pub fn answer_for(ctx: &crate::Ctx, r: Response) -> crate::Result<Response> {
    match ctx.codecs.get() {
        Some(codecs) => answer(codecs, ctx.header("accept"), r),
        None => Ok(r),
    }
}

/// The checks `codecConformance` of `fyrqo/test/drivers` runs, of the same names, on a Rust codec: through an app
/// that has it, a round trip, a decode error that answers 400 and says why, `Accept` by q value (any type is
/// JSON), and a 415 for a type no one reads only where a route declares a body. The ones that failed come back.
pub mod conformance {
    use super::{Codec, data};
    use crate::data::conformance::Failure;
    use crate::js::Value;
    use crate::{App, Body, EndpointModule, Request, Response, Route, TestPlatform};
    use std::sync::Arc;

    /// The checks' names, as `codecConformance` names them.
    pub const CHECKS: &[&str] = &[
        "codec: round trip",
        "codec: a body it cannot decode is a 400 that says why",
        "codec: Accept picks the type, by q value; any type is JSON",
        "codec: a type no codec reads is a 415 only where the route declares a body",
    ];
    const UNKNOWN_TYPE: &str = "application/x-fyrqo-conformance-unknown";
    const JSON_TYPE: &str = "application/json; charset=utf-8";

    type Outcome = std::result::Result<(), String>;

    fn same(what: &str, actual: &str, expected: &str) -> Outcome {
        if actual == expected { Ok(()) } else { Err(format!("{what}: expected {expected}, got {actual}")) }
    }

    fn json(v: &Value) -> String {
        v.to_json().unwrap_or_default()
    }

    /// `/echo` declares a body and returns it; `/raw` reads its own; `/one` returns `sample`.
    fn app(codec: Arc<dyn Codec>, sample: Value) -> std::result::Result<App, String> {
        let route = |pattern: &str, method: &str, f: crate::app::HandlerFn| {
            let mut e = EndpointModule::default();
            e.handlers.insert(method.to_string(), f);
            let mut r = Route::new(pattern);
            r.endpoint = Some(e);
            r
        };
        let echo = crate::app::handler_fn(|ctx: Arc<crate::Ctx>| async move {
            let body = ctx.input().get("body");
            Ok(data(if matches!(body, Value::Undefined) { Value::Null } else { body }))
        });
        let raw = crate::app::handler_fn(|ctx: Arc<crate::Ctx>| async move {
            Ok(crate::text(ctx.bytes().await?.len().to_string(), 200))
        });
        let one = crate::app::handler_fn(move |_ctx: Arc<crate::Ctx>| {
            let sample = sample.clone();
            async move { Ok(data(sample)) }
        });
        let body = crate::schema::Operation { body: Some(serde_json::json!({})), ..Default::default() };
        App::builder()
            .route(route("/echo", "POST", echo))
            .route(route("/raw", "POST", raw))
            .route(route("/one", "GET", one))
            .operations([("POST /echo".to_string(), body)].into_iter().collect())
            .codec(codec)
            .build()
    }

    fn request(method: &str, path: &str, headers: &[(&str, &str)], body: Vec<u8>) -> Request {
        let mut b = http::Request::builder().method(method).uri(path).header("host", "localhost");
        for (k, v) in headers {
            b = b.header(*k, *v);
        }
        b.body(Body::from(body)).unwrap_or_default()
    }

    async fn send(app: &App, r: Request) -> (u16, String, Vec<u8>) {
        let res: Response = app.fetch(r, Arc::new(TestPlatform::default())).await;
        let status = res.status().as_u16();
        let ty = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        let body = res.into_body().bytes(None).await.map(|b| b.to_vec()).unwrap_or_default();
        (status, ty, body)
    }

    async fn round_trip(codec: &Arc<dyn Codec>, samples: &[Value]) -> Outcome {
        let app = app(codec.clone(), samples.first().cloned().unwrap_or(Value::Null))?;
        let ty = codec.media_type();
        for value in samples {
            let body = codec.encode(value)?;
            same("decode(encode(value))", &json(&codec.decode(&body)?), &json(value))?;
            let (status, got, out) =
                send(&app, request("POST", "/echo", &[("content-type", ty), ("accept", ty)], body)).await;
            same("the status of a body sent and returned", &status.to_string(), "200")?;
            same("its Content-Type", &got, ty)?;
            same("the value returned", &json(&codec.decode(&out)?), &json(value))?;
        }
        Ok(())
    }

    async fn decode_error(codec: &Arc<dyn Codec>, invalid: &[u8]) -> Outcome {
        let message = match codec.decode(invalid) {
            Err(m) if !m.is_empty() => m,
            _ => return Err("decode(invalid): did not fail with a message".into()),
        };
        let app = app(codec.clone(), Value::Null)?;
        let (status, _, body) =
            send(&app, request("POST", "/echo", &[("content-type", codec.media_type())], invalid.to_vec())).await;
        same("the status", &status.to_string(), "400")?;
        let problem: serde_json::Value = serde_json::from_slice(&body).map_err(|e| e.to_string())?;
        let want =
            serde_json::json!([{ "path": "/body", "message": format!("Invalid {}: {message}", codec.media_type()) }]);
        same("the problem", &problem["errors"].to_string(), &want.to_string())
    }

    async fn accept(codec: &Arc<dyn Codec>, sample: Value) -> Outcome {
        let app = app(codec.clone(), sample)?;
        let ty = codec.media_type();
        let type_for = async |accept: Option<&str>| {
            let headers: Vec<(&str, &str)> = accept.map(|a| vec![("accept", a)]).unwrap_or_default();
            let (status, got, _) = send(&app, request("GET", "/one", &headers, Vec::new())).await;
            if status == 406 { "none".to_string() } else { got }
        };
        same("no Accept", &type_for(None).await, JSON_TYPE)?;
        same("Accept: */*", &type_for(Some("*/*")).await, JSON_TYPE)?;
        same(&format!("Accept: {ty}"), &type_for(Some(ty)).await, ty)?;
        let higher = format!("application/json;q=0.5, {ty};q=0.9");
        same("the higher q value", &type_for(Some(&higher)).await, ty)?;
        let lower = format!("{ty};q=0.1, application/json");
        same("the higher q value", &type_for(Some(&lower)).await, JSON_TYPE)?;
        let none = format!("application/json;q=0, {ty};q=0");
        same("q=0 for every type", &type_for(Some(&none)).await, "none")
    }

    async fn unsupported(codec: &Arc<dyn Codec>) -> Outcome {
        let app = app(codec.clone(), Value::Null)?;
        let body = b"<x/>".to_vec();
        let (status, _, _) =
            send(&app, request("POST", "/echo", &[("content-type", UNKNOWN_TYPE)], body.clone())).await;
        same("a route with a body schema", &status.to_string(), "415")?;
        let (status, _, out) = send(&app, request("POST", "/raw", &[("content-type", UNKNOWN_TYPE)], body)).await;
        same("an endpoint that reads its own body", &format!("{status} {}", String::from_utf8_lossy(&out)), "200 4")
    }

    /// Runs the checks on `codec`: `samples` it round-trips (JSON values, one at least), `invalid` a body it
    /// can't decode. The ones that failed, with what differed.
    pub async fn codec(codec: Arc<dyn Codec>, samples: &[Value], invalid: &[u8]) -> Vec<Failure> {
        let sample = samples.first().cloned().unwrap_or(Value::Null);
        let outcomes = [
            round_trip(&codec, samples).await,
            decode_error(&codec, invalid).await,
            accept(&codec, sample).await,
            unsupported(&codec).await,
        ];
        CHECKS.iter().zip(outcomes).filter_map(|(check, o)| o.err().map(|message| Failure { check, message })).collect()
    }
}
