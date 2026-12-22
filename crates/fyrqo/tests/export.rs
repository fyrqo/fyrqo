//! `#[fyrqo::export]` wrappers: JSON in, JSON out, for sync, async and fallible functions.

use futures_executor::block_on;
use serde_json::json;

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
