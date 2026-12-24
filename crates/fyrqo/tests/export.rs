//! `#[fyrqo::export]` wrappers: JSON in, JSON out, for sync, async and fallible functions.

use futures_executor::block_on;
use fyrqo::{App, AppOptions, Body, Method, TestPlatform, Value};
use serde_json::json;
use std::sync::{Arc, Mutex};

#[fyrqo::export]
pub fn slugify(title: &str) -> String {
    title.to_lowercase().split_whitespace().collect::<Vec<_>>().join("-")
}

#[fyrqo::export]
pub async fn add(a: f64, b: f64) -> f64 {
    a + b
}

#[fyrqo::api(GET, "/items/[id]")]
pub async fn item(id: u32, detailed: Option<bool>) -> Result<String, String> {
    Ok(if detailed == Some(true) { format!("item {id}") } else { id.to_string() })
}

#[test]
fn api_uses_the_export_abi() {
    assert_eq!(block_on(__fyrqo_export_item(vec![json!(2), json!(true)])).unwrap(), json!("item 2"));
    assert_eq!(block_on(__fyrqo_export_item(vec![json!(3), json!(null)])).unwrap(), json!("3"));
    assert!(block_on(__fyrqo_export_item(vec![json!(-1)])).is_err());
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct Price {
    net: f64,
    rate: f64,
}

#[fyrqo::export]
pub fn gross(p: Price) -> Result<Price, String> {
    if p.rate < 0.0 {
        return Err("negative rate".into());
    }
    Ok(Price { net: p.net * (1.0 + p.rate), rate: p.rate })
}

#[test]
fn wrappers_take_and_return_json() {
    assert_eq!(block_on(__fyrqo_export_slugify(vec![json!("Hello Big World")])).unwrap(), json!("hello-big-world"));
    assert_eq!(block_on(__fyrqo_export_add(vec![json!(1.5), json!(2)])).unwrap(), json!(3.5));
    assert_eq!(
        block_on(__fyrqo_export_gross(vec![json!({ "net": 100, "rate": 0.2 })])).unwrap(),
        json!({ "net": 120.0, "rate": 0.2 })
    );
    assert_eq!(block_on(__fyrqo_export_gross(vec![json!({ "net": 1, "rate": -1 })])).unwrap_err(), "negative rate");
    let bad = block_on(__fyrqo_export_add(vec![json!("x")])).unwrap_err();
    assert!(bad.starts_with("add: argument 1:"), "{bad}");
    // The original functions stay callable from Rust.
    assert_eq!(slugify("A B"), "a-b");
}

/// `Err` is what a thrown `Error` is on the TypeScript runtime: a 500 that keeps its text for the log.
#[test]
fn the_text_of_an_err_is_for_the_error_hook_and_a_catch_not_for_the_visitor() {
    let call = || async {
        let price = Value::object([("net", Value::from(1)), ("rate", Value::from(-1))]);
        fyrqo::bridge::call_export(__fyrqo_export_gross, &[price]).await
    };
    for (dev, shown) in [(false, "Something went wrong"), (true, "negative rate")] {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let hears = heard.clone();
        let app = App::builder()
            .api(Method::GET, "/price", move |_| async move { Ok(fyrqo::json(&call().await?)) })
            .api(Method::GET, "/caught", move |_| async move {
                let e = fyrqo::answers::caught(call().await.unwrap_err());
                Ok(fyrqo::json(&[e.get("name"), e.get("message"), e.get("status")]))
            })
            .on_error(fyrqo::app::error_fn(move |v| {
                hears.lock().unwrap().push(v.get("error").get("message").to_js_string());
                async { Ok(Value::Undefined) }
            }))
            .options(AppOptions { dev, ..AppOptions::default() })
            .build()
            .unwrap();
        let ask = |path: &str| {
            let request = fyrqo::http::Request::get(format!("http://site.test{path}")).body(Body::Empty).unwrap();
            let response = block_on(app.fetch(request, Arc::new(TestPlatform::default())));
            let status = response.status().as_u16();
            let body = block_on(response.into_body().bytes(None)).unwrap();
            (status, serde_json::from_slice::<serde_json::Value>(&body).unwrap())
        };
        let (status, body) = ask("/price");
        assert_eq!((status, &body["detail"]), (500, &json!(shown)));
        assert_eq!(ask("/caught"), (200, json!(["Error", "negative rate", null])));
        assert_eq!(*heard.lock().unwrap(), ["negative rate"], "dev: {dev}");
    }
}

/// A leading `ctx: &Ctx` is not an argument: it gets the platform (no request).
#[fyrqo::export]
pub async fn where_am_i(ctx: &fyrqo::Ctx, greeting: &str) -> Result<String, String> {
    let kv = ctx.binding_kv("KV").err().map(|e| e.to_string()).unwrap_or_default();
    Ok(format!("{greeting} {} {}", ctx.platform.as_any().is_none(), kv))
}

#[test]
fn a_ctx_parameter_is_filled_in_and_bindings_are_off_without_a_host() {
    assert_eq!(
        block_on(__fyrqo_export_where_am_i(vec![json!("hi")])).unwrap(),
        json!("hi true binding KV: not available on this host")
    );
    let ctx = fyrqo::Ctx::detached();
    assert!(ctx.platform.bindings().is_none());
    for e in [
        ctx.binding_d1("DB").err().map(|e| e.to_string()),
        ctx.binding_r2("FILES").err().map(|e| e.to_string()),
        ctx.binding_queue("JOBS").err().map(|e| e.to_string()),
    ] {
        assert!(e.unwrap().ends_with(": not available on this host"));
    }
}
