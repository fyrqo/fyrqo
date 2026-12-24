//! Typed forms (RFC 0019, RFC 0021): the vectors shared with the TS runtime (`fixtures/forms.json`). A page action
//! with an `ACTION <pattern>` operation validates the post; invalid input renders the page again with a 400 and the
//! same `form` (values, field errors, issues) as the TS runtime's, byte for byte.

use futures_executor::block_on;
use fyrqo::app::RenderFn;
use fyrqo::schema::Operation;
use fyrqo::{App, Body, PageModule, Request, Route, TestPlatform, Value};
use serde_json::Value as Json;
use std::collections::HashMap;
use std::sync::Arc;

fn fixture() -> Json {
    serde_json::from_str(include_str!("fixtures/forms.json")).expect("fixtures/forms.json")
}

/// `/signup`: the page writes its `form` prop as JSON; the action answers what `answer` makes of its valid body.
fn app_with(op: Option<Operation>, answer: fn(Value) -> Json) -> App {
    let render: RenderFn = Arc::new(|_r, props| {
        let form = props.get("form").to_json().unwrap_or_else(|| "null".into());
        Box::pin(async move { Ok(Value::html(format!("FORM{form}END"))) })
    });
    let mut signup = Route::new("/signup");
    signup.page = Some(PageModule::new(render));
    let mut b =
        App::builder().route(signup).action("/signup", move |ctx| async move { Ok(answer(ctx.input().get("body"))) });
    if let Some(op) = op {
        b = b.operations(HashMap::from([("ACTION /signup".to_string(), op)]));
    }
    b.build().unwrap()
}

fn app(op: Option<Operation>) -> App {
    app_with(op, |body| serde_json::json!({ "ok": true, "age": body.get("age").to_json_value() }))
}

fn post(app: &App, content_type: &str, body: &str) -> (u16, String) {
    let r: Request = fyrqo::http::Request::builder()
        .method("POST")
        .uri("http://site.test/signup")
        .header("accept", "text/html")
        .header("content-type", content_type)
        .body(if body.is_empty() { Body::Empty } else { Body::from(body.to_string()) })
        .unwrap();
    block_on(async {
        let res = app.fetch(r, Arc::new(TestPlatform::default())).await;
        let status = res.status().as_u16();
        let html = String::from_utf8(res.into_body().bytes(None).await.unwrap().to_vec()).unwrap();
        let form = html.split_once("FORM").and_then(|(_, rest)| rest.split_once("END")).map(|(f, _)| f.to_string());
        (status, form.unwrap_or(html))
    })
}

#[test]
fn invalid_posts_render_the_same_form_as_the_ts_runtime() {
    let all = fixture();
    let op = Operation { body: Some(all["body"].clone()), ..Operation::default() };
    let a = app(Some(op));
    for c in all["cases"].as_array().expect("cases") {
        let name = c["name"].as_str().unwrap();
        let (status, form) = post(&a, c["contentType"].as_str().unwrap(), c["payload"].as_str().unwrap());
        assert_eq!(u64::from(status), c["status"].as_u64().unwrap(), "{name}: {form}");
        assert_eq!(form, serde_json::to_string(&c["form"]).unwrap(), "{name}");
    }
}

#[test]
fn each_control_becomes_the_same_as_on_the_ts_runtime() {
    let all: Json = serde_json::from_str(include_str!("fixtures/form-fields.json")).unwrap();
    let op = Operation { body: Some(all["schema"].clone()), ..Operation::default() };
    let a = app_with(Some(op), |body| serde_json::json!({ "body": body.to_json_value() }));
    for c in all["cases"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let (status, form) = post(&a, c["contentType"].as_str().unwrap(), c["payload"].as_str().unwrap());
        if let Some(body) = c.get("body") {
            let expected = serde_json::json!({ "body": body }).to_string();
            assert_eq!((status, form), (200, expected), "{name}");
        } else {
            let form: Json = serde_json::from_str(&form).unwrap();
            assert_eq!((status, &form["errors"]), (400, &c["errors"]), "{name}");
            if let Some(values) = c.get("values") {
                assert_eq!(&form["values"], values, "{name}");
            }
        }
    }
}

#[test]
fn the_name_of_a_file() {
    let all: Json = serde_json::from_str(include_str!("fixtures/form-fields.json")).unwrap();
    let file = serde_json::json!({ "type": "string", "format": "binary", "x-fyrqo-file": {} });
    let body = serde_json::json!({ "type": "object", "properties": { "f": file }, "required": ["f"] });
    let op = Operation { body: Some(body), ..Operation::default() };
    let a = app_with(Some(op), |body| serde_json::json!({ "name": body.get("f").get("name").to_json_value() }));
    for c in all["files"].as_array().unwrap() {
        let sent = c["sent"].as_str().unwrap();
        let part = format!("--b\r\nContent-Disposition: form-data; name=\"f\"; {sent}\r\n\r\nx\r\n--b--\r\n");
        let answer = post(&a, "multipart/form-data; boundary=b", &part);
        assert_eq!(answer, (200, serde_json::json!({ "name": c["name"] }).to_string()), "{sent}");
    }
}

#[test]
fn a_name_that_is_a_list_in_one_branch_of_a_union_and_one_value_in_another() {
    let all: Json = serde_json::from_str(include_str!("fixtures/form-fields.json")).unwrap();
    let unions = &all["unions"];
    let read = |schema: &Json, query: &str, body: &str| {
        let query_schema = (!query.is_empty()).then(|| schema.clone());
        let op = Operation { query: query_schema, body: Some(schema.clone()), ..Operation::default() };
        let r = fyrqo::http::Request::builder()
            .uri(format!("http://site.test/signup?{query}"))
            .header("content-type", "application/x-www-form-urlencoded")
            .body(())
            .unwrap();
        let ctx = fyrqo::Ctx::new(
            r.into_parts().0,
            fyrqo::Url::new("http", "site.test", &format!("/signup?{query}")),
            Body::from(body.to_string()),
            Arc::new(TestPlatform::default()),
        );
        let (input, issues) = block_on(fyrqo::schema::read_input(&op, &ctx));
        assert_eq!(issues, [], "{query} {body}");
        (input.get("query").to_json().unwrap(), input.get("body").to_json().unwrap())
    };
    for schema in unions["schemas"].as_array().unwrap() {
        for c in unions["cases"].as_array().unwrap() {
            let fields = c["fields"].as_str().unwrap();
            let value = c["value"].to_string();
            assert_eq!(read(schema, fields, fields), (value.clone(), value), "{}", c["name"]);
        }
        let form = &unions["form"];
        assert_eq!(read(schema, "", form["fields"].as_str().unwrap()).1, form["value"].to_string());
    }
}

#[test]
fn an_action_without_an_operation_is_not_validated() {
    let (status, form) = post(&app(None), "application/x-www-form-urlencoded", "age=1");
    // Nothing validated: no input, so no `age`.
    assert_eq!((status, form.as_str()), (200, r#"{"ok":true,"age":null}"#));
}
