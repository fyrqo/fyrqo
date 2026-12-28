//! The requests of routes that the server and the app know by their path alone (`fyrqo::app::Straight`). A server that
//! does something with every request or answer (a proxy's word, a record, compression) has none.

use super::Server;
use super::answer::unless_panic;
use super::too_large;
use crate::platform::ServerPlatform;
use crate::proxy::Trust;
use fyrqo::app::{Goal, Straight};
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
    /// How many went straight to the app, and to a file.
    straight: std::sync::atomic::AtomicUsize,
    files: std::sync::atomic::AtomicUsize,
}

/// What a request goes straight to.
pub(crate) enum To {
    App(Goal),
    /// A file of the `static` folder that was asked for before.
    File(Box<Response>),
}

/// What requests go straight to, known once the app has started.
pub(super) struct Known {
    app: Straight,
    files: bool,
}

impl Server {
    /// Where a request goes straight to, if it does. `headers` has one line for each.
    pub(crate) fn straight_way(&self, method: &http::Method, path: &str, headers: &http::HeaderMap) -> Option<To> {
        let all = self.straight()?;
        if let Some(route) = all.app.at(method, path) {
            return route.map(To::App);
        }
        if all.files
            && crate::files::wants_whole(method, headers)
            && let Some(file) = self.files.get(path)
        {
            return Some(To::File(Box::new(file)));
        }
        all.app.search(method, path, |path| self.may_answer(path)).map(To::App)
    }

    /// Whether the server itself may have an answer at `path`.
    fn may_answer(&self, path: &str) -> bool {
        self.is_internal(path) || self.may_be_file(path)
    }

    /// The routes whose requests go straight to them, once the app has started.
    fn straight(&self) -> Option<&Known> {
        #[cfg(test)]
        if self.ways.general.load(Ordering::SeqCst) {
            return None;
        }
        self.straight.get().or_else(|| self.find_straight())
    }

    #[cold]
    fn find_straight(&self) -> Option<&Known> {
        if !self.has_started() {
            return None;
        }
        let all = self.looks_at_all();
        let app = if all { Straight::default() } else { self.app.straight(&self.background())? };
        let app = app.without(|path| self.may_answer(path));
        Some(self.straight.get_or_init(|| Known { app, files: !all && self.options.r#static.is_some() }))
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

    /// The answer that a request goes straight to, with what holds for every request.
    pub(crate) async fn straight_to(
        &self,
        to: To,
        (parts, mut body): (Parts, Body),
        scheme: &'static str,
        platform: Arc<ServerPlatform>,
    ) -> Response {
        #[cfg(test)]
        match &to {
            To::App(_) => self.ways.straight.fetch_add(1, Ordering::SeqCst),
            To::File(_) => self.ways.files.fetch_add(1, Ordering::SeqCst),
        };
        let _inflight = self.inflight.begin();
        let _permit = match self.admitted(platform.gone.as_ref()).await {
            Ok(permit) => permit,
            Err(refused) => return self.closing(refused, false),
        };
        if self.is_too_large(&parts.headers) {
            return self.closing(too_large(self.limit), false);
        }
        let to = match to {
            // Nobody reads its body.
            To::File(answer) => return self.closing(*answer, false),
            To::App(goal) => goal,
        };
        let exceeded = self.counted(&mut body);
        // The app reads the request in the call: a panic there is one of the app as well.
        let answer = async {
            match to {
                Goal::Route(route, params) => route.answer(parts, body, scheme, platform, params).await,
                Goal::Nothing(nothing) => nothing.answer(parts, body, scheme, platform).await,
            }
        };
        let mut response = unless_panic(answer).await;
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
        if server.straight().is_none() {
            return "not yet".into();
        }
        let none = http::HeaderMap::new();
        let to = |path: &&str| server.straight_way(&Method::GET, path, &none);
        let paths = ["/", "/a", "/file", "/file.txt", "/_fyrqo/health", "/of/x", "/nothing"];
        paths
            .into_iter()
            .filter(|path| matches!(to(path), Some(super::To::App(super::Goal::Route(..)))))
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[test]
    fn a_path_that_the_server_may_answer_itself_goes_the_long_way() {
        assert_eq!(straight(app(), r#"{"health":false}"#), "/ /a /file /file.txt /_fyrqo/health /of/x");
        assert_eq!(straight(app(), r#"{"health":true}"#), "/ /a /file /file.txt /of/x");
        let dir = std::env::temp_dir().join(format!("fyrqo-straight-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let options = format!(r#"{{"health":true,"static":{{"dir":{:?}}}}}"#, dir.display().to_string());
        // A name with an ending may be a file's that comes later.
        assert_eq!(straight(app(), &options), "/ /a /file /of/x");
        for name in ["index.html", "file.html"] {
            std::fs::write(dir.join(name), "a page").unwrap();
        }
        assert_eq!(straight(app(), &options), "/a /of/x");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Which of these find nothing without a closer look.
    fn nothing(app: fyrqo::app::AppBuilder, options: &str) -> String {
        let server = Server::new(Arc::new(app.build().unwrap()), ServeOptions::from_json(options).unwrap());
        let headers = http::HeaderMap::new();
        let odd = ["/n%61", "/n/", "/n//a", "/n/../a", "/.n", "/n;a", "/_fyrqo/ch/a", "/_fyrqo/jobs/cron"];
        let paths = ["/a", "/of/x", "/file.txt", "/_fyrqo/health", "/n", "/n/a", "/n.txt"].into_iter().chain(odd);
        let to = |path: &&str| server.straight_way(&Method::GET, path, &headers);
        paths
            .filter(|path| matches!(to(path), Some(super::To::App(super::Goal::Nothing(_)))))
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[test]
    fn an_address_without_anything_goes_straight_to_its_404() {
        assert_eq!(nothing(app(), r#"{"health":true}"#), "/n /n/a /n.txt");
        let slash = app().options(serde_json::from_str(r#"{"trailingSlash":"always"}"#).unwrap());
        // A name with an ending never gets a slash.
        assert_eq!(nothing(slash, "{}"), "/n.txt");
        let dir = std::env::temp_dir().join(format!("fyrqo-nothing-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("n")).unwrap();
        let options = format!(r#"{{"static":{{"dir":{:?}}}}}"#, dir.display().to_string());
        // The disk says whether there is a file of this name by now.
        assert_eq!(nothing(app(), &options), "/n /n/a");
        std::fs::write(dir.join("n/a.html"), "a page").unwrap();
        assert_eq!(nothing(app(), &options), "/n");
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
