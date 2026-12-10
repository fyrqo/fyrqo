//! `fyrqo::image` renders what the TS `fyrqo/image` renders (fixtures written by
//! `scripts/gen-image-fixtures.ts`).

use fyrqo::{Value, image};

#[test]
fn matches_the_typescript_package() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("fixtures/image.json")).expect("fixtures/image.json");
    let mut failures = Vec::new();
    for case in &cases {
        if let Some(loader) = case.get("loader") {
            let url = image::loader_url(
                loader.as_str().unwrap(),
                case["src"].as_str().unwrap(),
                case["w"].as_f64().unwrap(),
                case["q"].as_f64().unwrap(),
            );
            if url != case["url"].as_str().unwrap() {
                failures.push(format!("loader {loader}: expected {}, got {url}", case["url"]));
            }
            continue;
        }
        let props = Value::from(case["props"].clone());
        let options = Value::from(case["options"].clone());
        let mut auto = case["auto"].as_bool();
        let html = image::render_html(&props, &options, auto.as_mut());
        if html != case["html"].as_str().unwrap() {
            failures.push(format!("{}:\n  expected {}\n  got      {html}", case["name"], case["html"]));
        }
        if auto != case["autoAfter"].as_bool() {
            failures.push(format!("{}: priority flag {:?}, expected {}", case["name"], auto, case["autoAfter"]));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn defaults_match_the_spec_shape() {
    let o = image::default_options();
    assert_eq!(o.get("loader").as_str(), Some("none"));
    assert_eq!(o.get("widths").items().len(), 5);
    assert!(o.get("autoPriority").truthy());
}
