//! The checks that a build prints take their value and change it in place. Whoever needs it as it was sent still has it
//! so: the form of a page whose action was refused, the other branches of a union, a search without its wrong fields,
//! the answer of an endpoint. Each app here is asked twice: with printed checks, and with the ones that read the schema.

use futures_executor::block_on;
use fyrqo::app::RenderFn;
use fyrqo::schema::Operation;
use fyrqo::schema::compiled::{self as h, Issues, Others, Path};
use fyrqo::{App, Body, PageModule, Request, Route, TestPlatform, Value};
use serde_json::Value as Json;
use std::cell::Cell;
use std::collections::HashMap;
use std::sync::Arc;

const WHOLE: &str = r#"{"type":"integer"}"#;
const SIGNUP: &str = r#"{"type":"object","additionalProperties":false,"required":["age"],"properties":{"age":{"type":"integer"},"tags":{"type":"array","items":{"type":"integer"}},"color":{"default":"red"}}}"#;
const SEARCH: &str = r#"{"type":"object","properties":{"page":{"type":"integer"},"q":{},"z":{}}}"#;
const ANSWER: &str = r#"{"type":"object","properties":{"n":{"type":"integer","default":1}}}"#;

thread_local! {
    /// How many printed checks have run in this test.
    static PRINTED: Cell<usize> = const { Cell::new(0) };
}

fn whole(x: Value, p: &Path, e: &mut Issues, t: bool) -> Value {
    PRINTED.set(PRINTED.get() + 1);
    let v = if t { h::coerce(&["integer"], x) } else { x };
    if !h::accepts(&["integer"], &v) {
        h::error(e, p, "Expected integer");
    }
    v
}
fn any(x: Value, _: &Path, _: &mut Issues, _: bool) -> Value {
    x
}
fn wholes(x: Value, p: &Path, e: &mut Issues, t: bool) -> Value {
    match h::listed(x, t) {
        Value::Array(list) => h::items(list, p, e, t, whole),
        v => v,
    }
}
fn signup(x: Value, p: &Path, e: &mut Issues, t: bool) -> Value {
    let fields: &[(&'static str, bool, Option<&'static str>, h::Check)] =
        &[("age", true, None, whole), ("tags", false, None, wholes), ("color", false, Some("\"red\""), any)];
    match x {
        Value::Object(o) => h::object(o, p, e, t, fields, &[], Others::Refused),
        v => v,
    }
}
fn search(x: Value, p: &Path, e: &mut Issues, t: bool) -> Value {
    match x {
        Value::Object(o) => h::object(
            o,
            p,
            e,
            t,
            &[("page", false, None, whole), ("q", false, None, any), ("z", false, None, any)],
            &[],
            Others::Kept,
        ),
        v => v,
    }
}
fn answer(x: Value, p: &Path, e: &mut Issues, t: bool) -> Value {
    match x {
        Value::Object(o) => h::object(o, p, e, t, &[("n", false, Some("1"), whole)], &[], Others::Kept),
        v => v,
    }
}

const RULES: h::Rules = &[(WHOLE, whole), (SIGNUP, signup), (SEARCH, search), (ANSWER, answer)];

fn schema(text: &str) -> Option<Json> {
    Some(serde_json::from_str(text).unwrap())
}

/// `/signup` writes its `form` and its `search`; `/data` answers with the body it is sent.
fn app(rules: h::Rules) -> App {
    let render: RenderFn = Arc::new(|_, props| {
        let told = Value::array(vec![props.get("form"), props.get("search")]).to_json();
        Box::pin(async move { Ok(Value::html(format!("TOLD{}END", told.unwrap()))) })
    });
    let mut page = PageModule::new(render);
    page.search = true;
    let mut signup = Route::new("/signup");
    signup.page = Some(page);
    let responses = HashMap::from([("200".to_string(), schema(ANSWER).unwrap())]);
    let operations = [
        ("ACTION /signup", Operation { body: schema(SIGNUP), ..Operation::default() }),
        ("SEARCH /signup", Operation { query: schema(SEARCH), ..Operation::default() }),
        ("POST /data", Operation { responses: Some(responses.into_iter().collect()), ..Operation::default() }),
    ];
    App::builder()
        .route(signup)
        .action("/signup", |ctx| async move { Ok(ctx.input().get("body").to_json_value()) })
        .api(fyrqo::Method::POST, "/data", |ctx| async move {
            let json = ctx.text().await?;
            Ok(fyrqo::Response::new(Body::from(json))).map(|mut r: fyrqo::Response| {
                r.headers_mut().insert("content-type", "application/json".parse().unwrap());
                r
            })
        })
        .operations(operations.map(|(name, op)| (name.to_string(), op)).into())
        .validators(rules)
        .build()
        .unwrap()
}

/// The status and what was told, the same from both apps.
fn both(method: &str, path: &str, content_type: &str, body: &str) -> (u16, String) {
    let ask = |app: &App| {
        let request: Request = fyrqo::http::Request::builder()
            .method(method)
            .uri(format!("http://site.test{path}"))
            .header("accept", "text/html")
            .header("content-type", content_type)
            .body(Body::from(body.to_string()))
            .unwrap();
        block_on(async {
            let answer = app.fetch(request, Arc::new(TestPlatform::default())).await;
            let status = answer.status().as_u16();
            let text = String::from_utf8(answer.into_body().bytes(None).await.unwrap().to_vec()).unwrap();
            let told = text.split_once("TOLD").and_then(|(_, rest)| rest.split_once("END"));
            (status, told.map(|(told, _)| told.to_string()).unwrap_or(text))
        })
    };
    let before = PRINTED.get();
    let printed = ask(&app(RULES));
    assert!(PRINTED.get() > before, "{method} {path}: a printed check");
    assert_eq!(printed, ask(&app(&[])), "{method} {path} {body}");
    printed
}

#[test]
fn the_form_of_a_refused_action_has_what_was_sent() {
    let form = "application/x-www-form-urlencoded";
    let (status, told) = both("POST", "/signup", form, "age=x&tags=7&tags=8&color=blue");
    assert_eq!(status, 400);
    assert!(told.contains(r#""values":{"age":"x","tags":["7","8"],"color":"blue"}"#), "{told}");
    assert!(told.contains(r#""errors":{"age":"Expected integer"}"#), "{told}");
    // Its numbers were made of texts, and stay texts in the form.
    let (_, told) = both("POST", "/signup", form, "age=5&tags=7&other=1");
    assert!(told.contains(r#""values":{"age":"5","tags":["7"],"other":"1"}"#), "{told}");
    let (status, told) = both("POST", "/signup", "application/json", r#"{"age":5,"tags":[1]}"#);
    assert_eq!((status, told.contains(r#"{"age":5,"tags":[1],"color":"red"}"#)), (200, true), "{told}");
}

#[test]
fn a_search_keeps_its_other_fields() {
    let (status, told) = both("GET", "/signup?q=a&page=x&z=1", "", "");
    assert_eq!((status, told.as_str()), (200, r#"[null,{"q":"a","z":"1"}]"#));
    assert_eq!(both("GET", "/signup?q=a&page=2", "", "").1, r#"[null,{"page":2,"q":"a"}]"#);
}

#[test]
fn a_checked_answer_goes_out_as_it_was() {
    let json = r#"{ "b" : 1.0, "a": {} }"#;
    let sent = both("POST", "/data", "application/json", r#"{ "n": 2, "b" : 1.0 }"#);
    assert_eq!(sent, (200, r#"{ "n": 2, "b" : 1.0 }"#.to_string()));
    let (status, told) = both("POST", "/data", "application/json", r#"{"n":"2"}"#);
    assert_eq!((status, told.contains(r#"{"path":"/n","message":"Expected integer"}"#)), (500, true), "{told}");
    // A default is for the check alone. No field has a printed check of its own here.
    let ask = |rules| {
        let request = fyrqo::http::Request::post("http://site.test/data").body(Body::from(json.to_string()));
        block_on(async {
            let answer = app(rules).fetch(request.unwrap(), Arc::new(TestPlatform::default())).await;
            answer.into_body().bytes(None).await.unwrap()
        })
    };
    assert_eq!((&ask(RULES)[..], &ask(&[])[..]), (json.as_bytes(), json.as_bytes()));
}

/// What a check that is tried makes of a value is not seen by the next one, nor by who has the value too.
#[test]
fn a_value_that_somebody_else_has_stays_as_it_is() {
    let sent = || Value::from(serde_json::json!({ "age": "5", "tags": ["1", "2"], "other": { "n": "3" } }));
    let checks: [h::Check; 4] = [signup, search, answer, wholes];
    for check in checks {
        for value in [sent(), Value::array(vec![Value::str("7"), sent()])] {
            let json = value.to_json();
            let mut issues = Issues::probe();
            let own = check(value.clone(), &Path::Root(""), &mut issues, true);
            drop(own);
            assert_eq!(value.to_json(), json);
        }
    }
    let made = signup(sent(), &Path::Root(""), &mut Issues::List(Vec::new()), true);
    assert_eq!(made.to_json().unwrap(), r#"{"age":5,"tags":[1,2],"color":"red"}"#);
}
