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
