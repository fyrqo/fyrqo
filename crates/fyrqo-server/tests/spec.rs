//! `serve.json` fixtures shared with the TS tests (`packages/fyrqo/test/spec/fixtures`).

use fyrqo::spec::Toggle;
use fyrqo_server::ServeOptions;

#[test]
fn serve_options() {
    let full = include_str!("../../../packages/fyrqo/test/spec/fixtures/serve.json");
    let o: ServeOptions = serde_json::from_str(full).unwrap();
    assert_eq!(o, serde_json::from_str(&serde_json::to_string(&o).unwrap()).unwrap());
    assert_eq!(o.port, Some(8080));
    assert_eq!(o.shutdown.signals, Some(Toggle::Off));
    assert_eq!(o.r#static.as_ref().and_then(|s| s.index.clone()), Some(Toggle::Off));
    assert_eq!(o.compression().and_then(|c| c.brotli_quality).and_then(|l| l.r#static), Some(11));

    let min = include_str!("../../../packages/fyrqo/test/spec/fixtures/serve-minimal.json");
    let m: ServeOptions = serde_json::from_str(min).unwrap();
    assert!(m.compression().is_none());
    assert_eq!(m.r#static.and_then(|s| s.index), Some(Toggle::On("home.html".into())));
    assert_eq!(m.shutdown.signals, Some(Toggle::On(vec!["SIGTERM".into()])));
}
