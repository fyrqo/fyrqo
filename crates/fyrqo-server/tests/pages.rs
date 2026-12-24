//! Prerendered pages of a translated site, as `packages/fyrqo/test/serve/pages.test.ts` checks them on the TS server.

use fyrqo::{App, Body, PageModule, Route, Value};
use fyrqo_server::{ServeOptions, Server};
use serde_json::{Value as Json, json};
use std::sync::Arc;

const PAGES: [&str; 5] = ["/", "/about", "/docs/intro", "/internal", "/internal/runbook"];

/// The app's server over a folder that holds each page as the build writes it, named by its file.
struct Site {
    server: Server,
    dir: std::path::PathBuf,
}

impl Drop for Site {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct Answer {
    status: u16,
    headers: http::HeaderMap,
    file: Option<String>,
    text: String,
}

/// `options`: the app's, `i18n` in them added to the site's own.
fn site(name: &str, routing: &str, headers: &Json, options: Json) -> Site {
    site_with(name, routing, headers, options, &[])
}

/// [`site`], where the app has `own` files in `public/`.
fn site_with(name: &str, routing: &str, headers: &Json, mut options: Json, own: &[&str]) -> Site {
    let locale = |code: &str| {
        json!({ "code": code, "name": code, "dir": "ltr", "og": code,
            "plural": { "categories": ["one", "other"], "expr": "n == 1 ? 0 : 1" } })
    };
    let mut i18n = json!({
        "source": "en", "locales": [locale("en"), locale("de"), locale("es")], "routing": routing,
        "domains": if routing == "domain" { json!({ "acme.test": "en", "acme.de": "de" }) } else { json!({}) },
        "queryParam": "lang", "detect": ["url", "cookie", "header"],
        "cookie": { "name": "fyrqo-locale", "maxAge": 60 }, "catalogs": { "en": [], "de": [], "es": [] },
    });
    if !matches!(routing, "query" | "none") {
        i18n["pathTranslations"] =
            json!({ "de": { "/about": "/%C3%BCber", "/internal": "/intern", "/internal/[name]": "/intern/[name]" } });
    }
    if let Some(more) = options["i18n"].as_object() {
        i18n.as_object_mut().unwrap().extend(more.clone());
    }
    options["i18n"] = i18n;
    let mut app = App::builder();
    for pattern in ["/", "/about", "/docs/[slug]", "/internal", "/internal/[name]"] {
        let mut route = Route::new(pattern);
        route.page = Some(PageModule::new(Arc::new(|_r, _props| {
            Box::pin(async { Ok(Value::html("rendered on request".to_string())) })
        })));
        app = app.route(route);
    }
    let app = app.options(serde_json::from_value(options).unwrap()).build().unwrap();
    let dir = std::env::temp_dir().join(format!("fyrqo-pages-{name}-{routing}-{}", std::process::id()));
    let pages = PAGES.iter().flat_map(|path| app.static_pages(path)).map(|page| page.file);
    for file in pages.chain(own.iter().map(|path| path[1..].to_string())) {
        let at = dir.join(&file);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(&at, file).unwrap();
        // As one build writes them: two languages can have the same size and date.
        let date = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        std::fs::File::options().write(true).open(at).unwrap().set_modified(date).unwrap();
    }
    let options = json!({ "static": { "dir": dir.to_string_lossy(), "headers": headers, "etag": true } });
    Site { server: Server::new(Arc::new(app), ServeOptions::from_json(&options.to_string()).unwrap()), dir }
}

async fn ask(site: &Site, target: &str) -> Answer {
    ask_as(site, target, &[]).await
}

/// Asks with a reader's own request headers.
async fn ask_as(site: &Site, target: &str, headers: &[(&str, &str)]) -> Answer {
    let (host, path) = target
        .strip_prefix("http://")
        .and_then(|t| t.find('/').map(|at| t.split_at(at)))
        .unwrap_or(("acme.test", target));
    let mut request = http::Request::builder().uri(path).header("host", host).header("accept", "text/html");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let request = request.body(Body::Empty).unwrap();
    let response = site.server.fetch(request, None).await;
    let (parts, body) = response.into_parts();
    let text = String::from_utf8(body.bytes(None).await.unwrap().to_vec()).unwrap();
    let file = text.ends_with(".html").then(|| text.clone());
    Answer { status: parts.status.as_u16(), headers: parts.headers, file, text }
}

fn rules() -> Json {
    json!([
        { "path": "/", "set": { "x-all": "1" } },
        { "path": "/about", "set": { "x-about": "1", "cache-control": "public, max-age=60" } },
        { "path": "/docs", "set": { "x-docs": "1" } },
        { "path": "/es/docs", "set": { "x-es": "1" } },
    ])
}

fn named(answer: &Answer) -> Vec<&str> {
    let mut names: Vec<&str> =
        answer.headers.keys().map(|k| k.as_str()).filter(|k| k.starts_with("x-") && *k != "x-all").collect();
    names.sort_unstable();
    names
}

#[tokio::test]
async fn header_and_cache_rules_count_with_the_locale_in_front_and_with_translated_paths() {
    let site = site("rules", "prefix-except-source", &rules(), json!({}));
    for (path, file, names) in [
        ("/", "index.html", vec![]),
        ("/de", "de.html", vec![]),
        ("/about", "about.html", vec!["x-about"]),
        ("/es/about", "es/about.html", vec!["x-about"]),
        ("/de/%C3%BCber", "de/über.html", vec!["x-about"]),
        ("/docs/intro", "docs/intro.html", vec!["x-docs"]),
        ("/de/docs/intro", "de/docs/intro.html", vec!["x-docs"]),
        ("/es/docs/intro", "es/docs/intro.html", vec!["x-docs", "x-es"]),
    ] {
        let answer = ask(&site, path).await;
        assert_eq!((path, answer.file.as_deref()), (path, Some(file)));
        assert_eq!((path, named(&answer)), (path, names));
        assert_eq!(answer.headers["x-all"], "1");
        if named(&answer) == ["x-about"] {
            assert_eq!(answer.headers["cache-control"], "public, max-age=60");
        }
    }
}

#[tokio::test]
async fn header_rules_count_in_the_folder_of_a_host_and_in_a_file_beside_the_source() {
    let domain = site("rules", "domain", &rules(), json!({}));
    assert_eq!(named(&ask(&domain, "/acme.de/%C3%BCber").await), ["x-about"]);
    for routing in ["query", "none"] {
        let site = site("rules", routing, &rules(), json!({}));
        for path in ["/about", "/about.es.html", "/about.html"] {
            assert_eq!((path, named(&ask(&site, path).await)), (path, vec!["x-about"]));
        }
    }
}

#[tokio::test]
async fn a_page_the_lists_leave_out_is_not_sent_from_its_file_in_any_language() {
    for (routing, paths) in [
        ("prefix-except-source", vec!["/internal", "/es/internal/runbook", "/de/intern", "/de/intern/runbook"]),
        ("prefix", vec!["/en/internal", "/es/internal/runbook", "/de/intern/runbook"]),
        ("domain", vec!["/internal/runbook", "http://acme.de/intern/runbook", "/acme.de/intern/runbook"]),
        ("query", vec!["/internal/runbook", "/internal/runbook?lang=es", "/internal/runbook.es.html"]),
        ("none", vec!["/internal/runbook", "/internal/runbook.es.html"]),
    ] {
        let site = site("lists", routing, &json!([]), json!({ "routes": { "exclude": [{ "path": "/internal" }] } }));
        for path in paths {
            assert_eq!((routing, path, ask(&site, path).await.status), (routing, path, 404));
        }
        let about = ask(&site, if routing == "prefix" { "/en/about" } else { "/about" }).await;
        assert_eq!((routing, about.status), (routing, 200));
    }
    let site =
        site("include", "prefix-except-source", &json!([]), json!({ "routes": { "include": [{ "path": "/about" }] } }));
    assert_eq!(ask(&site, "/de/%C3%BCber").await.file.as_deref(), Some("de/über.html"));
    assert_eq!(ask(&site, "/es/about").await.file.as_deref(), Some("es/about.html"));
    assert_eq!(ask(&site, "/es/docs/intro").await.status, 404);
}

#[tokio::test]
async fn a_file_of_the_apps_own_is_no_route_so_neither_the_lists_nor_the_language_count() {
    for routing in ["prefix-except-source", "prefix", "domain", "query", "none"] {
        for (name, options) in
            [("own", json!({})), ("own-lists", json!({ "routes": { "include": [{ "path": "/internal" }] } }))]
        {
            let own = ["/site-association", "/proof-1a2b.html", "/legal/terms.html"];
            let site = site_with(name, routing, &json!([]), options, &own);
            for path in own {
                for headers in [&[][..], SPANISH] {
                    let answer = ask_as(&site, path, headers).await;
                    assert_eq!((routing, path, answer.status, answer.text.as_str()), (routing, path, 200, &path[1..]));
                    assert!(varies(&answer).is_empty());
                }
            }
        }
    }
}

const SPANISH: &[(&str, &str)] = &[("accept-language", "es-MX,en;q=0.5")];
const SAVED: &[(&str, &str)] = &[("accept-language", "es"), ("cookie", "fyrqo-locale=de")];

fn varies(answer: &Answer) -> Vec<&str> {
    answer.headers.get_all("vary").iter().flat_map(|v| v.to_str().unwrap().split(", ")).collect()
}

/// An answer's status, its file or where it leads to, and its `Vary`.
fn said(answer: &Answer) -> (u16, &str, String) {
    let to = || answer.headers.get("location").map_or("", |v| v.to_str().unwrap());
    (answer.status, answer.file.as_deref().unwrap_or_else(to), varies(answer).join(", "))
}

#[tokio::test]
async fn a_home_page_without_a_prefix_is_for_readers_of_the_source_and_leads_others_to_theirs() {
    let site = site("neutral", "prefix-except-source", &json!([]), json!({}));
    let english = &[("accept-language", "es-MX,en;q=0.5"), ("cookie", "fyrqo-locale=en")][..];
    for (path, headers, (status, to, vary)) in [
        ("/", &[][..], (200, "index.html", "Cookie, Accept-Language")),
        ("/?from=mail", SPANISH, (302, "/es?from=mail", "Cookie, Accept-Language")),
        ("/", SAVED, (302, "/de", "Cookie")),
        ("/", english, (200, "index.html", "Cookie")),
        // These name a language: the source's own, and Spanish.
        ("/about", SAVED, (200, "about.html", "")),
        ("/es", SAVED, (200, "es.html", "")),
    ] {
        assert_eq!((path, said(&ask_as(&site, path, headers).await)), (path, (status, to, vary.to_string())));
    }
}

#[tokio::test]
async fn with_a_prefix_for_every_language_the_page_the_build_has_at_the_root_is_for_static_hosts() {
    let site = site("root", "prefix", &json!([]), json!({}));
    std::fs::write(site.dir.join("index.html"), "index.html").unwrap();
    for (headers, to) in [(&[][..], "/en?from=mail"), (SPANISH, "/es?from=mail"), (SAVED, "/de?from=mail")] {
        let answer = ask_as(&site, "/?from=mail", headers).await;
        assert_eq!((said(&answer).0, said(&answer).1), (302, to));
    }
}

#[tokio::test]
async fn neutral_paths_count_for_files_whose_answer_is_then_one_readers() {
    let site = site("listed", "prefix-except-source", &json!([]), json!({ "i18n": { "neutralPaths": ["/about"] } }));
    let other = ask_as(&site, "/about", SAVED).await;
    assert_eq!((said(&other).0, said(&other).1), (302, "/de/%C3%BCber"));
    let own = ask(&site, "/about").await;
    assert_eq!(said(&own), (200, "about.html", "Cookie, Accept-Language".to_string()));
    assert_eq!(own.headers["cache-control"], "private, no-store");
    // Left out of the list, and a file by its own name: the language they are written in.
    for path in ["/", "/docs/intro", "/about.html"] {
        let answer = ask_as(&site, path, SAVED).await;
        assert_eq!((path, answer.status, varies(&answer).len()), (path, 200, 0));
        assert_eq!(answer.headers["cache-control"], "public, max-age=0, must-revalidate");
    }
}

#[tokio::test]
async fn a_page_with_one_address_is_the_file_of_the_readers_language() {
    for routing in ["query", "none"] {
        let site = site("reader", routing, &json!([]), json!({}));
        for (path, headers, file) in [
            ("/about", &[][..], "about.html"),
            ("/about", SPANISH, "about.es.html"),
            ("/about", SAVED, "about.de.html"),
            ("/", SAVED, "index.de.html"),
            ("/docs/intro?x=1", SPANISH, "docs/intro.es.html"),
        ] {
            let answer = ask_as(&site, path, headers).await;
            assert_eq!((routing, path, answer.file.as_deref()), (routing, path, Some(file)));
            // What was asked: the cookie, and without one the browser's languages.
            let asked = if headers == SAVED { vec!["Cookie"] } else { vec!["Cookie", "Accept-Language"] };
            assert_eq!((routing, path, varies(&answer)), (routing, path, asked));
        }
    }
}

#[tokio::test]
async fn an_address_that_names_a_language_is_that_one() {
    let site = site("named", "query", &json!([]), json!({}));
    for (path, file) in [
        ("/about?lang=es", "about.es.html"),
        ("/about?lang=en", "about.html"),
        ("/about.es.html", "about.es.html"),
        ("/about.es.html?lang=en", "about.es.html"),
    ] {
        let answer = ask_as(&site, path, SAVED).await;
        assert_eq!((path, answer.file.as_deref(), varies(&answer)), (path, Some(file), vec![]));
    }
    assert_eq!(ask_as(&site, "/about?lang=xx", SAVED).await.file.as_deref(), Some("about.de.html"));
}

#[tokio::test]
async fn a_language_the_page_is_not_published_in_is_a_404_and_its_other_ones_are_left() {
    let pages = json!({ "i18n": { "pages": [{ "path": "/about", "locales": ["en", "de"] }] } });
    for routing in ["query", "none"] {
        let site = site("published", routing, &json!([]), pages.clone());
        for (headers, file) in [
            (&[("accept-language", "es")][..], "about.html"),
            (&[("accept-language", "es,de;q=0.5")], "about.de.html"),
            (&[("accept-language", "es"), ("cookie", "fyrqo-locale=es")], "about.html"),
        ] {
            assert_eq!((routing, ask_as(&site, "/about", headers).await.file.as_deref()), (routing, Some(file)));
        }
        if routing == "query" {
            assert_eq!(ask(&site, "/about?lang=es").await.status, 404);
        }
    }
}

#[tokio::test]
async fn what_the_build_did_not_write_is_rendered() {
    let site = site("missing", "none", &json!([]), json!({}));
    std::fs::remove_file(site.dir.join("about.es.html")).unwrap();
    assert_eq!(ask(&site, "/about").await.file.as_deref(), Some("about.html"));
    let answer = ask_as(&site, "/about", SPANISH).await;
    assert_eq!((answer.status, answer.file.as_deref()), (200, None));
    assert_eq!(varies(&answer), ["Cookie", "Accept-Language"]);
}

#[tokio::test]
async fn each_language_has_a_tag_of_its_own() {
    let site = site("tags", "none", &json!([]), json!({}));
    let tag = |answer: Answer| answer.headers["etag"].to_str().unwrap().to_string();
    let es = tag(ask_as(&site, "/about", SPANISH).await);
    // The size and date of `about.es.html`, as the TS server writes them.
    assert_eq!(es, "W/\"d-cre66i9s-es\"");
    assert_eq!(tag(ask_as(&site, "/about", SAVED).await), es.replace("-es\"", "-de\""));
    let same = ask_as(&site, "/about", &[SPANISH[0], ("if-none-match", &es)]).await;
    assert_eq!((same.status, varies(&same)), (304, vec!["Cookie", "Accept-Language"]));
    let other = ask_as(&site, "/about", &[SAVED[0], SAVED[1], ("if-none-match", &es)]).await;
    assert_eq!(other.file.as_deref(), Some("about.de.html"));
}

#[tokio::test]
async fn the_rules_of_a_page_count_for_the_readers_file_and_a_page_left_out_stays_out() {
    let headers = json!([{ "path": "/about", "set": { "x-about": "1" } }]);
    let site = site("reader-rules", "none", &headers, json!({ "routes": { "exclude": [{ "path": "/docs" }] } }));
    let answer = ask_as(&site, "/about", SPANISH).await;
    assert_eq!((answer.file.as_deref(), named(&answer)), (Some("about.es.html"), vec!["x-about"]));
    assert_eq!(ask_as(&site, "/docs/intro", SPANISH).await.status, 404);
}
