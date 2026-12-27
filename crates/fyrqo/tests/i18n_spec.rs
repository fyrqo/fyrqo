//! The translation vectors in `packages/fyrqo/spec/fixtures/i18n.json`, which the TS runtime is tested
//! against too (`packages/fyrqo/test/i18n/spec.test.ts`): locale resolution, links, static files per
//! locale, messages and plural rules.

use fyrqo::Url;
use fyrqo::i18n::{self, LocaleRequest};
use fyrqo::spec::I18nOptions;
use serde_json::Value as Json;

fn vectors() -> Json {
    serde_json::from_str(include_str!("../../../packages/fyrqo/spec/fixtures/i18n.json")).expect("fixture parses")
}

/// The vectors give what resolution reads; the rest of the options are filled in.
fn options(v: &Json) -> I18nOptions {
    let mut o = v.clone();
    let map = o.as_object_mut().expect("options object");
    if let Some(Json::Array(locales)) = map.get_mut("locales") {
        for l in locales.iter_mut().filter_map(Json::as_object_mut) {
            l.entry("dir").or_insert_with(|| "ltr".into());
            l.entry("plural").or_insert_with(|| serde_json::json!({}));
        }
    }
    map.entry("catalogs").or_insert_with(|| serde_json::json!({}));
    serde_json::from_value(o).expect("options parse")
}

fn str_of<'a>(v: &'a Json, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Json::as_str)
}

#[test]
fn resolve() {
    for c in vectors()["resolve"].as_array().unwrap() {
        let name = str_of(c, "name").unwrap();
        let o = options(&c["options"]);
        let req = &c["request"];
        let url = Url::parse(str_of(req, "url").unwrap()).unwrap();
        let r = i18n::resolve_with_country(
            &o,
            &url,
            LocaleRequest {
                cookie: str_of(req, "cookie"),
                accept_language: str_of(req, "acceptLanguage"),
                user_agent: str_of(req, "userAgent"),
            },
            str_of(req, "country"),
        );
        let e = &c["expect"];
        assert_eq!(r.matched, str_of(e, "matched").unwrap(), "{name}: matched");
        assert_eq!(r.locale, str_of(e, "locale").unwrap(), "{name}: locale");
        assert_eq!(r.path, str_of(e, "path").unwrap(), "{name}: path");
        assert_eq!(r.redirect.as_deref(), str_of(e, "redirect"), "{name}: redirect");
        assert_eq!(r.status.map(u64::from), e.get("status").and_then(Json::as_u64), "{name}: status");
        assert_eq!(r.not_found, e.get("notFound").and_then(Json::as_bool).unwrap_or(false), "{name}: notFound");
        let vary: Vec<&str> = e
            .get("vary")
            .and_then(Json::as_array)
            .map(|a| a.iter().filter_map(Json::as_str).collect())
            .unwrap_or_default();
        assert_eq!(r.vary, vary, "{name}: vary");
    }
}

/// `localeRoute` names the path the router matches, for the addresses that are answered as they are: no redirect,
/// no 404, nothing taken from the visitor's settings.
#[test]
fn locale_route_is_the_matched_path() {
    let mut checked = 0;
    for c in vectors()["resolve"].as_array().unwrap() {
        let e = &c["expect"];
        if str_of(e, "matched") != Some("url") || e.get("redirect").is_some() || e.get("notFound").is_some() {
            continue;
        }
        let o = options(&c["options"]);
        // The page's own language is the source: the address alone names another.
        let locale = o.source.clone();
        let page = i18n::Page {
            i18n: std::sync::Arc::new(i18n::I18n::new(o)),
            locale,
            protocol: "https:".into(),
            report: false,
        };
        let url = fyrqo::Value::str(str_of(&c["request"], "url").unwrap());
        let id = i18n::locale_route(Some(&page), &url).get("id");
        let path = str_of(e, "path").unwrap().trim_end_matches('/');
        assert_eq!(id.as_str(), Some(if path.is_empty() { "/" } else { path }), "{}", str_of(c, "name").unwrap());
        checked += 1;
    }
    assert!(checked > 10, "{checked} vectors");
}

#[test]
fn links() {
    for c in vectors()["links"].as_array().unwrap() {
        let o = options(&c["options"]);
        let got = i18n::localize_href(
            &o,
            str_of(c, "href").unwrap(),
            str_of(c, "target").unwrap(),
            str_of(c, "current").unwrap(),
            str_of(c, "protocol").unwrap(),
        );
        assert_eq!(got, str_of(c, "expect").unwrap(), "{}", str_of(c, "name").unwrap());
    }
}

/// A page of `locale` that renders a link with `hreflang`.
#[test]
fn a_link_that_names_its_language() {
    for c in vectors()["named"].as_array().unwrap() {
        let i18n = std::sync::Arc::new(i18n::I18n::new(options(&c["options"])));
        let page =
            i18n::Page { i18n, locale: str_of(c, "locale").unwrap().into(), protocol: "https:".into(), report: false };
        let hreflang = str_of(c, "hreflang").map_or(fyrqo::Value::Undefined, fyrqo::Value::str);
        let got = i18n::l(Some(&page), &fyrqo::Value::str(str_of(c, "href").unwrap()), &hreflang);
        assert_eq!(got.as_str(), str_of(c, "expect"), "{}", str_of(c, "name").unwrap());
    }
}

/// The links and `og:locale` of the head.
#[test]
fn head() {
    for c in vectors()["head"].as_array().unwrap() {
        let page = i18n::SeoPage {
            locale: str_of(c, "locale").unwrap(),
            path: str_of(c, "path").unwrap(),
            search: str_of(c, "search").unwrap(),
            origin: None,
            protocol: "https:",
            slashes: "never",
        };
        let got = i18n::I18n::new(options(&c["options"])).seo_tags(&page, false);
        assert_eq!(got, str_of(c, "expect").unwrap(), "{}", str_of(c, "name").unwrap());
    }
}

#[test]
fn static_pages() {
    for c in vectors()["static"].as_array().unwrap() {
        let o = options(&c["options"]);
        let got = i18n::static_pages(&o, str_of(c, "path").unwrap());
        let expect = c["expect"].as_array().unwrap();
        assert_eq!(got.len(), expect.len(), "{}", str_of(c, "name").unwrap());
        for (g, e) in got.iter().zip(expect) {
            assert_eq!(g.url, str_of(e, "url").unwrap());
            assert_eq!(g.file, str_of(e, "file").unwrap());
            let headers: Vec<(String, String)> = e
                .get("headers")
                .and_then(Json::as_object)
                .map(|h| h.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect())
                .unwrap_or_default();
            assert_eq!(g.headers, headers);
        }
    }
}

#[test]
fn the_page_a_file_is_by_its_address() {
    for c in vectors()["pages"].as_array().unwrap() {
        let (path, locale) = i18n::page_at(&options(&c["options"]), str_of(c, "address").unwrap());
        let e = &c["expect"];
        let expect = (str_of(e, "path").unwrap(), str_of(e, "locale"));
        assert_eq!((path.as_str(), locale.as_deref()), expect, "{}", str_of(c, "name").unwrap());
    }
    // Every file of `static` is the page it was written for.
    for c in vectors()["static"].as_array().unwrap() {
        for e in c["expect"].as_array().unwrap() {
            let file = str_of(e, "file").unwrap();
            let address = fyrqo::paths::built_address(&format!("/{}", file.trim_end_matches(".html")));
            let address = if address == "/index" { "/" } else { &address };
            assert_eq!(i18n::page_at(&options(&c["options"]), address).0, str_of(c, "path").unwrap(), "{file}");
        }
    }
}

#[test]
fn messages() {
    for c in vectors()["messages"].as_array().unwrap() {
        let name = str_of(c, "name").unwrap();
        let message = str_of(c, "message").unwrap();
        let slots = c.get("slots").map_or(fyrqo::Value::Undefined, |s| fyrqo::Value::from(s.clone()));
        let got = match str_of(c, "count") {
            // `#` is the count only in plurals: a plural with one form renders it.
            Some(count) => {
                let n = fyrqo::Value::Number(count.parse().unwrap());
                let forms = fyrqo::Value::object([("other", fyrqo::Value::str(message))]);
                i18n::plural(None, &n, &forms, Some(0), None, &slots)
            }
            None => i18n::t(None, 0, message, &slots),
        };
        assert_eq!(got.as_str(), str_of(c, "expect"), "{name}");
    }
}

#[test]
fn plural_calls() {
    for c in vectors()["plurals"].as_array().unwrap() {
        let value = |name: &str| c.get(name).map_or(fyrqo::Value::Undefined, |v| fyrqo::Value::from(v.clone()));
        let id = c["id"].as_u64().map(|id| id as u32);
        let got = i18n::plural(None, &value("n"), &value("forms"), id, Some(""), &value("slots"));
        assert_eq!(got.as_str(), str_of(c, "expect"), "{}", str_of(c, "name").unwrap());
    }
}

#[test]
fn plural_rules() {
    for c in vectors()["plural"].as_array().unwrap() {
        let expr = str_of(c, "expr").unwrap();
        let ns = c["n"].as_array().unwrap();
        let expect = c["expect"].as_array().unwrap();
        for (n, e) in ns.iter().zip(expect) {
            let got = i18n::eval_plural(expr, n.as_f64().unwrap());
            assert_eq!(Some(got), e.as_f64(), "{} n={n}", str_of(c, "locale").unwrap());
        }
    }
}

#[test]
fn tokens() {
    use i18n::Token::{Open, Slot, Tag, Text};
    assert_eq!(
        i18n::tokens("Hi {name}, <0>more</0> <1/>", None),
        vec![
            Text("Hi ".into()),
            Slot("name".into()),
            Text(", ".into()),
            Open,
            Text("more".into()),
            Tag(0, true),
            Text(" ".into()),
            Tag(1, false)
        ]
    );
}

/// The source-prefix redirect never leaves the site, whether the rest of the path starts with
/// slashes or backslashes (which browsers read as slashes in a `Location`).
#[test]
fn source_prefix_redirect_stays_on_this_site() {
    let v = vectors();
    let o = options(
        &v["resolve"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| {
                c["options"]["routing"] == "prefix-except-source"
                    && c["options"]["source"] == "en"
                    && c["options"].get("pages").is_none()
            })
            .unwrap()["options"],
    );
    for (target, to) in [
        ("/en//evil.example/x?y=1", "/evil.example/x?y=1"),
        ("/en/\\evil.example", "/evil.example"),
        ("/en/\\/evil.example", "/evil.example"),
        ("/en///", "/"),
    ] {
        let url = Url::new("http", "localhost", target);
        let r = i18n::resolve(&o, &url, LocaleRequest { cookie: None, accept_language: None, user_agent: None });
        assert_eq!((r.redirect.as_deref(), r.status), (Some(to), Some(308)), "{target}");
    }
}

/// `resolveMessage(message(value))`: a text of `i18n.content` in the page's language, found by its key.
#[test]
fn texts_of_documents() {
    let o: fyrqo::spec::I18nOptions = serde_json::from_value(serde_json::json!({
        "source": "en",
        "locales": [
            { "code": "en", "name": "English", "dir": "ltr", "plural": { "expr": "0", "categories": ["other"] } },
            { "code": "fr", "name": "Français", "dir": "ltr", "plural": { "expr": "0", "categories": ["other"] } }
        ],
        "routing": "prefix",
        "detect": [],
        "cookie": false,
        "domains": {},
        "queryParam": "lang",
        "crawlers": null,
        "catalogs": { "fr": ["Allez \\{loin}", "Ouvrir"] },
        "texts": { "Go \\{far}": 0, "menu\u{4}Open": 1 }
    }))
    .unwrap();
    let i18n = std::sync::Arc::new(i18n::I18n::new(o));
    let found = |locale: &str, text: &str, context: Option<&str>| {
        let page = i18n::Page { i18n: i18n.clone(), locale: locale.into(), protocol: "https:".into(), report: true };
        let r = fyrqo::render::Render::new(Default::default(), false, false).with_page(Some(page), Vec::new());
        let context = context.map_or(fyrqo::Value::Undefined, fyrqo::Value::str);
        let value = i18n::deferred(&fyrqo::Value::str(text), &context);
        i18n::resolve_message(Some(&r), &value, &fyrqo::Value::Undefined).as_str().unwrap().to_string()
    };
    assert_eq!(found("fr", "Go {far}", None), "Allez {loin}");
    assert_eq!(found("en", "Go {far}", None), "Go {far}");
    assert_eq!(found("fr", "Open", Some("menu")), "Ouvrir");
    assert_eq!(found("fr", "Open", None), "Open");
    assert_eq!(found("fr", "https://example.com", None), "https://example.com");
}
