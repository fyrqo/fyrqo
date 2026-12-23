//! A host that never sets the process's platform: code outside every request gets the first request's, without its
//! visitor. A test binary of its own, for only a process's first request counts.

use futures_executor::block_on;
use fyrqo::platform::current;
use fyrqo::{App, Body, BoxFuture, Method, Platform, TestPlatform};
use std::sync::Arc;

/// A host whose environment and visitor are both called `0`.
struct Named(&'static str);

impl Platform for Named {
    fn env(&self, name: &str) -> Option<String> {
        (name == "HOST").then(|| self.0.into())
    }
    fn wait_until(&self, _task: BoxFuture<'static, ()>) {}
    fn now_ms(&self) -> f64 {
        TestPlatform::default().now_ms()
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
    fn client_address(&self) -> Option<String> {
        Some(self.0.into())
    }
}

#[test]
fn the_first_request_gives_the_process_its_platform_without_its_visitor() {
    let app = App::builder().api(Method::GET, "/", |_ctx| async { Ok(fyrqo::text("ok", 200)) }).build().unwrap();
    assert!(current().is_none());
    for name in ["ada", "grace"] {
        let request = fyrqo::http::Request::builder().uri("http://site.test/").body(Body::Empty).unwrap();
        assert_eq!(block_on(app.fetch(request, Arc::new(Named(name)))).status(), 200);
        let process = current().unwrap();
        assert_eq!(process.env("HOST").as_deref(), Some("ada"));
        assert_eq!(process.client_address(), None);
    }
}
