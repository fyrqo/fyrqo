//! The requests of routes that the server and the app know by their path alone (`fyrqo::app::Straight`). A server that
//! does something with every request or answer (a proxy's word, a record, compression) has none.

use super::Server;
use super::answer::unless_panic;
use super::too_large;
use crate::platform::ServerPlatform;
use crate::proxy::Trust;
use fyrqo::app::{Direct, Straight};
use fyrqo::{Body, Response};
use http::request::Parts;
use std::sync::Arc;
use std::sync::atomic::Ordering;

#[cfg(all(test, not(feature = "test")))]
mod both_ways;

/// For the tests that compare the two ways of a server.
#[cfg(test)]
#[derive(Default)]
pub(super) struct Ways {
    /// Every request takes the general one.
    #[cfg_attr(feature = "test", allow(dead_code))]
    general: std::sync::atomic::AtomicBool,
    /// How many went straight.
    straight: std::sync::atomic::AtomicUsize,
}

impl Server {
    /// The routes whose requests go straight to them, once the app has started.
    pub(crate) fn straight(&self) -> Option<&Straight> {
        #[cfg(test)]
        if self.ways.general.load(Ordering::SeqCst) {
            return None;
        }
        self.straight.get().or_else(|| self.find_straight())
    }

    #[cold]
    fn find_straight(&self) -> Option<&Straight> {
        if !self.has_started() {
            return None;
        }
        let all = if self.looks_at_all() { Straight::default() } else { self.app.straight(&self.background())? };
        Some(self.straight.get_or_init(|| all.without(|path| self.is_internal(path) || self.may_be_file(path))))
    }

    /// Whether every request or answer has something done with it here.
    fn looks_at_all(&self) -> bool {
        #[cfg(feature = "compression")]
        let compresses = self.compressor.is_some();
        #[cfg(not(feature = "compression"))]
        let compresses = false;
        let recorded = self.metrics.is_some() || self.telemetry.is_some() || self.logs.is_some();
        cfg!(feature = "test")
            || compresses
            || recorded
            || self.profile.is_some()
            || self.id_header.is_some()
            || self.trust != Trust::None
    }

    fn may_be_file(&self, path: &str) -> bool {
        self.options.r#static.as_ref().is_some_and(|options| crate::files::may_answer(path, options, &self.names))
    }

    /// The answer of `route`, with what holds for every request.
    pub(crate) async fn straight_to(
        &self,
        route: Arc<Direct>,
        (parts, mut body): (Parts, Body),
        scheme: &'static str,
        platform: Arc<ServerPlatform>,
    ) -> Response {
        #[cfg(test)]
        self.ways.straight.fetch_add(1, Ordering::SeqCst);
        let _inflight = self.inflight.begin();
        let _permit = match self.admitted(platform.gone.as_ref()).await {
            Ok(permit) => permit,
            Err(refused) => return self.closing(refused, false),
        };
        if self.is_too_large(&parts.headers) {
            return self.closing(too_large(self.limit), false);
        }
        let exceeded = self.counted(&mut body);
        // The app reads the request in the call: a panic there is one of the app as well.
        let mut response = unless_panic(async { route.answer(parts, body, scheme, platform).await }).await;
        if exceeded.is_some_and(|e| e.load(Ordering::SeqCst)) {
            response = too_large(self.limit);
        }
        self.until_sent(self.closing(response, false))
    }
}

#[cfg(all(test, not(feature = "test")))]
mod tests {
    use crate::options::ServeOptions;
    use crate::server::Server;
    use fyrqo::{App, Ctx, Method};
    use std::sync::Arc;

    fn app() -> fyrqo::app::AppBuilder {
        let ok = |_: Arc<Ctx>| async { Ok(fyrqo::text("ok", 200)) };
        let all = ["/", "/a", "/file", "/file.txt", "/_fyrqo/health", "/of/[name]"];
        all.into_iter().fold(App::builder(), |app, path| app.api(Method::GET, path, ok))
    }

    /// Which of these go straight to their route.
    fn straight(app: fyrqo::app::AppBuilder, options: &str) -> String {
        let server = Server::new(Arc::new(app.build().unwrap()), ServeOptions::from_json(options).unwrap());
        let Some(all) = server.straight() else { return "not yet".into() };
        let paths = ["/", "/a", "/file", "/file.txt", "/_fyrqo/health", "/of/x", "/nothing"];
        paths.into_iter().filter(|path| all.find(&Method::GET, path).is_some()).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn a_path_that_the_server_may_answer_itself_goes_the_long_way() {
        assert_eq!(straight(app(), r#"{"health":false}"#), "/ /a /file /file.txt /_fyrqo/health");
        assert_eq!(straight(app(), r#"{"health":true}"#), "/ /a /file /file.txt");
        let dir = std::env::temp_dir().join(format!("fyrqo-straight-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let options = format!(r#"{{"health":true,"static":{{"dir":{:?}}}}}"#, dir.display().to_string());
        // A name with an ending may be a file's that comes later.
        assert_eq!(straight(app(), &options), "/ /a /file");
        for name in ["index.html", "file.html"] {
            std::fs::write(dir.join(name), "a page").unwrap();
        }
        assert_eq!(straight(app(), &options), "/a");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A server that does something with each request or answer. A new reason belongs here and in
    /// [`Server::looks_at_all`].
    #[test]
    fn with_a_record_a_proxy_or_an_id_all_go_the_long_way() {
        for options in [
            r#"{"trustProxy":true}"#,
            r#"{"requestId":true}"#,
            r#"{"logs":true}"#,
            r#"{"metrics":true}"#,
            r#"{"profile":true}"#,
            r#"{"compression":true}"#,
            r#"{"telemetry":{"endpoint":"http://127.0.0.1:4318"}}"#,
        ] {
            assert_eq!(straight(app(), options), "", "{options}");
        }
    }

    #[test]
    fn an_app_that_has_not_started_has_none_yet() {
        assert_eq!(
            straight(app().init(Arc::new(|_| Box::pin(async { Ok(fyrqo::Value::Undefined) }))), "{}"),
            "not yet"
        );
    }
}
