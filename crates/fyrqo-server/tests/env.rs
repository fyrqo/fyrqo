//! Required server variables (`env.server` in `fyrqo.config.ts`, RFC 0015): the server refuses to start
//! without them, and says which. The same cases and message as `packages/fyrqo/test/serve/env.test.ts`.

use fyrqo::App;
use fyrqo_server::ServeOptions;
use std::sync::Arc;

fn options(json: serde_json::Value) -> ServeOptions {
    ServeOptions::from_json(&json.to_string()).unwrap()
}

fn app() -> Arc<App> {
    Arc::new(App::builder().build().unwrap())
}

/// A free port on this machine only.
fn local() -> Vec<String> {
    ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec()
}

#[test]
fn a_variable_is_missing_when_it_is_unset_or_empty() {
    let o = options(serde_json::json!({
        // `PATH` is set in every process; the bindings are the server's own `env`.
        "requiredEnv": ["PATH", "FYRQO_TEST_BOUND", "FYRQO_TEST_EMPTY", "FYRQO_TEST_UNSET"],
        "env": { "FYRQO_TEST_BOUND": "x", "FYRQO_TEST_EMPTY": "" }
    }));
    assert_eq!(o.missing_env(), ["FYRQO_TEST_EMPTY", "FYRQO_TEST_UNSET"]);
    assert!(options(serde_json::json!({})).missing_env().is_empty());
}

#[tokio::test]
async fn the_server_refuses_to_start_and_names_every_missing_variable() {
    let o = options(serde_json::json!({ "requiredEnv": ["FYRQO_TEST_DATABASE_URL", "FYRQO_TEST_STRIPE_KEY"] }));
    let Err(e) = fyrqo_server::serve(app(), o, local()).await else { panic!("the server started") };
    assert_eq!(
        e.to_string(),
        "[fyrqo] Missing required environment variables: FYRQO_TEST_DATABASE_URL, FYRQO_TEST_STRIPE_KEY. Set them where the server runs, or remove `required` from `env.server` in fyrqo.config.ts."
    );
}

#[tokio::test]
async fn the_server_starts_when_they_are_set() {
    let o = options(serde_json::json!({
        "shutdown": { "signals": false },
        "requiredEnv": ["PATH", "FYRQO_TEST_BOUND"],
        "env": { "FYRQO_TEST_BOUND": "x" }
    }));
    let running = fyrqo_server::serve(app(), o, local()).await.unwrap();
    assert!(running.addr.port() > 0);
    running.stop().await;
}

/// Built without the `tls` feature, a server given TLS settings does not start: plain HTTP where HTTPS was asked
/// for would be worse.
#[cfg(not(feature = "tls"))]
#[tokio::test]
async fn tls_settings_without_the_tls_feature_stop_the_start() {
    let o = ServeOptions::from_json(r#"{ "tls": { "cert": "c.pem", "key": "k.pem" } }"#).unwrap();
    let Err(e) = fyrqo_server::serve(app(), o, local()).await else { panic!("the server started") };
    assert!(e.to_string().contains("built without TLS"), "{e}");
}
