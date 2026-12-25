//! `#[fyrqo::api]` with the request it answers (RFC 0045 §8): on the Rust server, and for the TypeScript server, which
//! hands the request over as JSON and gets back what the function did to it.

use futures_executor::block_on;
use fyrqo::endpoint::{Endpoint, answer, call};
use fyrqo::{App, Body, Ctx, Error, Method, TestPlatform, Value};
use serde_json::{Value as Json, json};
use std::sync::Arc;

#[fyrqo::api(GET, "/who")]
pub fn who(ctx: &Ctx) -> Vec<String> {
    let text = |v: Value| v.to_js_string();
    vec![
        ctx.method.to_string(),
        ctx.url.pathname.clone(),
        ctx.header("x-from").unwrap_or("nowhere").into(),
        ctx.cookie("seen").unwrap_or("never".into()),
        text(ctx.local("user").get("name")),
        text(ctx.derived("tenant")),
        ctx.request_id().into(),
        ctx.platform.client_address().unwrap_or_default(),
    ]
}

#[fyrqo::api(POST, "/act", status = 201)]
pub async fn act(ctx: &fyrqo::Ctx, how: String) -> fyrqo::Result<String> {
    ctx.set_header("x-act", "1");
    ctx.set_cookie("act", "2", &Value::Undefined);
    ctx.set_local("acted", Value::Bool(true));
    ctx.audit("acted", Value::object([("how", Value::str(how.as_str()))]));
    match how.as_str() {
        "missing" => Err(fyrqo::error(404, "No such item")),
        "login" => Err(fyrqo::redirect("/login", 303)),
        "away" => Err(fyrqo::redirect("//elsewhere.example", 303)),
        "broken" => Err(fyrqo::other("db.internal is away")),
        "bytes" => Err(Error::Response(http::Response::new(Body::from(vec![0xff, 0x00])))),
        "panic" => panic!("no shelf 7"),
        _ => Ok(how),
    }
}

/// Errors of other types are texts, as they always were.
#[derive(Debug)]
pub struct Own(u8);
impl std::fmt::Display for Own {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "own {}", self.0)
    }
}
#[fyrqo::api(GET, "/own")]
pub fn own() -> Result<(), Own> {
    Err(Own(7))
}
#[fyrqo::api(GET, "/boxed")]
pub async fn boxed(text: &str) -> Result<u8, Box<dyn std::error::Error + Send + Sync>> {
    Ok(text.parse()?)
}
#[fyrqo::api(GET, "/io", status = 204)]
pub fn io() -> std::io::Result<()> {
    Err(std::io::Error::other("disk"))
}
#[fyrqo::api(GET, "/answered")]
pub fn answered() -> Result<(), Error> {
    Err(fyrqo::error(409, "taken"))
}

#[fyrqo::api(GET, "/session")]
pub async fn session(ctx: &Ctx, how: String) -> fyrqo::Result<Json> {
    let user = ctx.session_get("user")?.json_tree()?;
    match how.as_str() {
        "set" => {
            ctx.session_set("user", &Value::str("bo"))?;
            ctx.session_delete("cart")?;
        }
        "in" => drop(ctx.session_regenerate()?),
        "out" => drop(ctx.session_destroy()?),
        "in alone" => {
            let options = Value::object([("owner", Value::str("u7")), ("others", Value::str("end"))]);
            ctx.session_regenerate_with(&options).await?;
        }
        "in badly" => drop(ctx.session_regenerate_with(&Value::object([("owner", Value::str(""))])).await?),
        "out everywhere" => {
            drop(ctx.session_destroy_with(&Value::object([("everywhere", Value::Bool(true))]))?);
        }
        "blocked" => ctx.end_sessions("u8").await?,
        _ => {}
    }
    let id = ctx.session_id().map(|id| id.to_js_string());
    Ok(json!([user, id.map_err(|e| e.to_string()), ctx.session_is_new()?.json_tree()?]))
}

#[fyrqo::api(GET, "/reads")]
pub async fn reads(ctx: &Ctx, what: String) -> fyrqo::Result<Json> {
    match what.as_str() {
        "body" => ctx.text().await.map(Json::from),
        "kv" => ctx.kv_get(&Value::str("a")).await?.json_tree(),
        "local" => ctx.local("db").json_tree(),
        "derived" => ctx.derived("clock").json_tree(),
        _ => ctx.input().json_tree(),
    }
}

/// Signs somebody in, puts its own value where one did not cross, and drops what was cached.
#[fyrqo::api(POST, "/sign-in")]
pub async fn sign_in(ctx: &Ctx) -> String {
    ctx.audit("asked", Value::Undefined);
    ctx.set_local("user", Value::str("bo"));
    ctx.audit("signed.in", Value::Undefined);
    ctx.set_local("db", Value::str("mine"));
    ctx.revalidate_tag("shelf").await;
    ctx.revalidate_path("/shelf").await;
    ctx.local("db").to_js_string()
}

fn request() -> Json {
    json!({
        "method": "POST",
        "url": "https://shop.example/act?a=1",
        "headers": [["x-from", "a test"], ["cookie", "seen=today"]],
        "params": {},
        "locals": { "user": { "name": "ada" } },
        "derived": { "tenant": "north" },
        "lost": { "ctx.locals.db": "is of the class Pool", "ctx.clock": "is a function" },
        "requestId": "r-1",
        "client": "203.0.113.7",
        "cookies": ["before=1; Path=/"],
        "session": { "id": "s-1", "isNew": false, "data": { "user": "ada", "cart": [1] } },
    })
}
fn reply(endpoint: Endpoint, args: Vec<Json>) -> Json {
    let mut all = vec![request()];
    all.extend(args);
    block_on(answer(all, endpoint)).unwrap()
}

#[test]
fn the_request_crosses() {
    let out = reply(__fyrqo_api_who, vec![]);
    assert_eq!(out["value"], json!(["POST", "/act", "a test", "today", "ada", "north", "r-1", "203.0.113.7"]));
    // It read a cookie of the visitor, which makes the answer theirs.
    assert_eq!(out["calls"], json!([["cookies"]]));
}

#[test]
fn what_a_function_did_goes_back_also_when_it_failed() {
    for how in ["yes", "missing", "login", "broken", "panic"] {
        let mut calls = reply(__fyrqo_api_act, vec![how.into()])["calls"].as_array().unwrap().clone();
        // The headers come in no order of their own.
        calls[..2].sort_by_key(|call| call[1].to_string());
        assert!(calls[0][2].as_str().unwrap().starts_with("act=2;"), "{how}: {calls:?}");
        assert_eq!(calls[1], json!(["header", "x-act", "1"]), "{how}");
        assert_eq!(calls[2], json!(["local", "acted", true]), "{how}");
        assert_eq!(calls[3], json!(["audit", "acted", { "how": how }]), "{how}");
        assert_eq!(calls.len(), 4, "{how}: {calls:?}");
    }
}

#[test]
fn the_calls_go_back_in_their_order() {
    let out = reply(__fyrqo_api_sign_in, vec![]);
    assert_eq!(out["value"], "mine");
    assert_eq!(
        out["calls"],
        json!([
            ["audit", "asked", {}],
            ["local", "user", "bo"],
            ["audit", "signed.in", {}],
            ["local", "db", "mine"],
            ["revalidateTag", "shelf"],
            ["revalidatePath", "/shelf"],
        ])
    );
}

#[test]
fn an_answer_stays_one_and_any_other_error_is_its_text() {
    let thrown = |how: &str| reply(__fyrqo_api_act, vec![how.into()])["thrown"].clone();
    assert_eq!(thrown("missing"), json!({ "status": 404, "message": "No such item" }));
    assert_eq!(thrown("login")["response"]["status"], 303);
    assert_eq!(thrown("login")["response"]["headers"], json!([["location", "/login"]]));
    assert_eq!(thrown("broken"), json!({ "message": "db.internal is away" }));
    assert_eq!(
        thrown("bytes")["response"],
        json!({ "status": 200, "headers": [], "body": "\u{ff}\u{0}", "binary": true })
    );
    assert!(thrown("panic")["message"].as_str().unwrap().contains("no shelf 7"));
    // Nothing of the request, for a function that does not take it.
    let alone = |endpoint: Endpoint, args: &[Json]| {
        let args = [&[Json::Null], args].concat();
        block_on(answer(args, endpoint)).unwrap()
    };
    assert_eq!(alone(__fyrqo_api_own, &[]), json!({ "thrown": { "message": "own 7" } }));
    assert_eq!(alone(__fyrqo_api_io, &[]), json!({ "thrown": { "message": "disk" } }));
    assert_eq!(alone(__fyrqo_api_boxed, &["7".into()]), json!({ "value": 7 }));
    assert_eq!(
        alone(__fyrqo_api_boxed, &["x".into()]),
        json!({ "thrown": { "message": "invalid digit found in string" } })
    );
    assert_eq!(alone(__fyrqo_api_answered, &[]), json!({ "thrown": { "status": 409, "message": "taken" } }));
    let bad = alone(__fyrqo_api_boxed, &[json!(1)]);
    assert!(bad["thrown"]["message"].as_str().unwrap().starts_with("boxed: argument 1:"), "{bad}");
}

#[test]
fn the_session_is_a_copy_and_its_changes_go_back() {
    let run = |how: &str| reply(__fyrqo_api_session, vec![how.into()]);
    assert_eq!(run("read")["value"], json!(["ada", { "Ok": "s-1" }, false]));
    assert_eq!(run("read")["calls"], json!([["session"]]));
    assert_eq!(run("set")["calls"], json!([["session"], ["set", "user", "bo"], ["delete", "cart"]]));
    // The new id is the TypeScript server's to draw: the old one would be wrong.
    for (how, call) in [("in", "regenerate"), ("out", "destroy")] {
        let out = run(how);
        assert_eq!(out["calls"], json!([["session"], [call]]));
        assert!(out["value"][1]["Err"].as_str().unwrap().contains("draws the new id"), "{out}");
    }
    // Whose session it is, and the end of the others, are marks in that server's store: it gets the whole call.
    for (how, call) in [
        ("in alone", json!(["regenerate", { "owner": "u7", "others": "end" }])),
        ("out everywhere", json!(["destroy", { "everywhere": true }])),
        ("blocked", json!(["endSessions", "u8"])),
    ] {
        assert_eq!(run(how)["calls"], json!([["session"], call]), "{how}");
    }
    assert!(run("in badly")["thrown"]["message"].as_str().unwrap().contains("`owner` is a text"));
    let mut without = request();
    without["session"] = "[fyrqo] ctx.session: no secret".into();
    let out = block_on(answer(vec![without, "read".into()], __fyrqo_api_session)).unwrap();
    assert_eq!(out, json!({ "thrown": { "message": "[fyrqo] ctx.session: no secret" } }));
}

#[test]
fn what_did_not_cross_is_an_error_that_says_so() {
    let said = |what: &str| {
        let out = reply(__fyrqo_api_reads, vec![what.into()]);
        out["thrown"]["message"].as_str().unwrap_or_else(|| panic!("{what}: {out}")).to_string()
    };
    assert!(said("body").contains("take it as the argument `body`"));
    assert!(said("kv").starts_with("ctx.kv is not there"));
    assert!(said("local").contains("ctx.locals.db is of the class Pool and cannot go"));
    assert!(said("derived").contains("ctx.clock is a function and cannot go"));
    assert!(said("input").contains("as its arguments"));
}

#[test]
fn a_call_as_an_export_has_no_request() {
    let out = block_on(__fyrqo_export_who(vec![])).unwrap();
    assert_eq!(out[2], "nowhere");
    assert_eq!(block_on(__fyrqo_export_act(vec!["broken".into()])).unwrap_err(), "db.internal is away");
}

#[test]
fn the_rust_server_hands_over_its_own_request() {
    let app = App::builder()
        .api(Method::GET, "/act/[how]", |ctx| async move {
            let how = Value::str(ctx.params.get("how").map_or("", String::as_str));
            Ok(fyrqo::json(&call("act", __fyrqo_api_act, &ctx, &[how]).await?))
        })
        .build()
        .unwrap();
    let get = |how: &str| {
        let req = http::Request::builder().uri(format!("http://shop.example/act/{how}")).body(Body::Empty).unwrap();
        let answer = block_on(app.fetch(req, Arc::new(TestPlatform::default())));
        let (parts, body) = answer.into_parts();
        let header = |name: &str| parts.headers.get(name).map(|v| v.to_str().unwrap().to_string());
        let body = String::from_utf8(block_on(body.bytes(None)).unwrap().to_vec()).unwrap();
        (parts.status.as_u16(), header("x-act"), header("location"), body)
    };
    let one = || Some("1".to_string());
    assert_eq!(get("yes"), (200, one(), None, "\"yes\"".into()));
    let (status, header, _, body) = get("missing");
    assert_eq!((status, header), (404, one()));
    assert!(body.contains("No such item"));
    assert_eq!(get("login"), (303, one(), Some("/login".into()), String::new()));
    let (status, _, _, body) = get("broken");
    assert_eq!(status, 500);
    assert!(!body.contains("db.internal"), "{body}");
}
