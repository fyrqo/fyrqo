//! The document around a page: everything up to and including `<body>`. Most of it is the same for every page, and is
//! written once.

use super::{Css, HeadData};
use crate::defaults as d;
use crate::html::{SWAP_SCRIPT, escape_into, tag_into, with_nonce};
use crate::js::Value;
use crate::options::{AppOptions, ClientManifest, RouteCss};
use crate::render::IslandUse;
use indexmap::IndexMap;
use std::sync::OnceLock;

/// About what the document of most pages takes beside the page.
pub(super) const ROOM: usize = 1024;

pub(super) fn loader_script(m: &ClientManifest, is_async: bool) -> String {
    let mut out = String::from(if is_async { "<script type=\"module\" async>" } else { "<script type=\"module\">" });
    replace_ci(&mut out, &m.loader, "</script", "<\\/script");
    out.push_str("</script>");
    out
}

fn replace_ci(out: &mut String, s: &str, needle: &str, with: &str) {
    let lower = s.to_ascii_lowercase();
    let mut i = 0;
    while let Some(at) = lower[i..].find(needle) {
        out.push_str(&s[i..i + at]);
        out.push_str(with);
        i += at + needle.len();
    }
    out.push_str(&s[i..]);
}

fn inline_style(out: &mut String, css: &str) {
    out.push_str("<style>");
    replace_ci(out, css, "</style", "<\\/style");
    out.push_str("</style>");
}

/// What a page adds to the document for its locale and the reader's preferences.
#[derive(Clone, Debug, Default)]
pub(super) struct PageExtras {
    /// Attributes of `<html>`, with their leading space.
    pub html: String,
    /// Inline scripts at the top of `<head>` (prerendered pages).
    pub scripts: String,
    /// Alternate, canonical and `og:locale` tags, after the page's links.
    pub seo: String,
}

/// Keep the same document order and raw-byte accounting as server/document.ts.
fn append_shared<'a>(
    preload: &mut Vec<&'a str>,
    router: Option<&'a str>,
    shared: &'a IndexMap<String, IndexMap<String, u64>>,
    mut remaining: u64,
) {
    let mut seen = std::collections::HashSet::new();
    let mut roots = preload.clone();
    if let Some(file) = router.filter(|file| !preload.contains(file)) {
        roots.push(file);
    }
    for root in roots {
        let Some(imports) = shared.get(root) else { continue };
        for (file, &bytes) in imports {
            let href = file.as_str();
            if Some(href) == router || preload.contains(&href) || bytes > remaining || seen.insert(href) {
                continue;
            }
            preload.push(href);
            remaining -= bytes;
            if remaining == 0 {
                return;
            }
        }
    }
}

/// What the document of one page has of its own.
pub(super) struct Start<'a> {
    pub head: &'a HeadData,
    pub islands: &'a [IslandUse],
    /// Regions will follow the shell.
    pub streaming: bool,
    pub extras: Option<&'a PageExtras>,
    pub path: &'a str,
    pub nonce: Option<&'a str>,
    /// The route's own stylesheet (`css.split`), after the shared one.
    pub own: Option<&'a RouteCss>,
}

/// The parts of a document that are the same for every page of an app, each written with the first page that has it.
/// Those with a script are written again for a page with a nonce.
#[derive(Default)]
pub(super) struct Ready {
    /// Up to the encoding, the viewport and the import map: for a page without modules, and for one with some.
    first: [OnceLock<String>; 2],
    before_paint: OnceLock<String>,
    /// By what the page has: islands, and regions that stream.
    style: [OnceLock<String>; 4],
    fonts: OnceLock<String>,
    sheet: OnceLock<String>,
    router: OnceLock<String>,
    last: OnceLock<String>,
}

/// Puts the part there that `cell` keeps. `write`: how it is written, with the nonce of its scripts.
fn put(out: &mut String, cell: &OnceLock<String>, nonce: Option<&str>, write: impl Fn(&mut String, Option<&str>)) {
    if nonce.is_some() {
        return write(out, nonce);
    }
    out.push_str(cell.get_or_init(|| {
        let mut part = String::new();
        write(&mut part, None);
        part
    }));
}

impl Ready {
    /// Everything up to and including `<body>`.
    pub fn start(&self, out: &mut String, o: &AppOptions, m: &ClientManifest, page: &Start) {
        let &Start { head, islands, streaming, extras, path, nonce, own } = page;
        let nav = o.client_navigation();
        let with_islands = !islands.is_empty();
        out.push_str("<!doctype html><html");
        match extras {
            Some(x) => out.push_str(&x.html),
            None => attribute(out, "lang", o.lang.as_deref().unwrap_or(d::LANG)),
        }
        out.push_str("><head>");
        let modules = with_islands || (nav.is_some() && m.router.is_some());
        put(out, &self.first[usize::from(modules)], nonce, |out, nonce| first(out, o, m, modules, nonce));
        if let Some(x) = extras {
            out.push_str(&with_nonce(&x.scripts, nonce));
        }
        put(out, &self.before_paint, nonce, |out, nonce| before_paint(out, m, nonce));
        of_page(out, head);
        if let Some(x) = extras {
            out.push_str(&x.seo);
        }
        let style = &self.style[usize::from(with_islands) * 2 + usize::from(streaming)];
        put(out, style, None, |out, _| shared_style(out, o, m, with_islands, streaming));
        put(out, &self.fonts, None, |out, _| fonts(out, &m.fonts));
        fonts(out, own.map_or(&[], |c| &c.fonts));
        put(out, &self.sheet, None, |out, _| {
            if let Some(Css::Href { href }) = &m.css {
                stylesheet(out, m, href);
            }
        });
        for sheet in own.into_iter().flat_map(|c| c.layouts.iter().chain(std::iter::once(&c.css))) {
            match sheet {
                Css::Inline { inline } => inline_style(out, inline),
                Css::Href { href } => stylesheet(out, m, href),
            }
        }
        if with_islands {
            preloads(out, o, m, islands, nav.is_some());
        }
        if let (Some(nav), Some(router)) = (&nav, &m.router) {
            // A page under other path rules for its policies (CSP...) has its own marker: the router loads it as a
            // document, so the browser applies them.
            let key = o.headers.as_deref().map(|r| crate::headers::policy_key(r, path)).unwrap_or_default();
            if key.is_empty() {
                put(out, &self.router, nonce, |out, nonce| client_router(out, m, (nav, router), "", nonce));
            } else {
                client_router(out, m, (nav, router), &key, nonce);
            }
        }
        put(out, &self.last, nonce, |out, nonce| last(out, o, nonce));
        out.push_str("</head><body>");
        if streaming {
            out.push_str(&with_nonce(SWAP_SCRIPT, nonce));
        }
    }
}

/// ` name="value"`.
fn attribute(out: &mut String, name: &str, value: &str) {
    out.push(' ');
    out.push_str(name);
    out.push_str("=\"");
    escape_into(out, value);
    out.push('"');
}

fn first(out: &mut String, o: &AppOptions, m: &ClientManifest, modules: bool, nonce: Option<&str>) {
    out.push_str("<meta charset=\"utf-8\">");
    // `app.viewport`: its content, or no tag when it is off.
    let viewport = match &o.viewport {
        Some(crate::spec::Toggle::Off) => None,
        Some(crate::spec::Toggle::On(v)) => Some(v.as_str()),
        None => Some(d::VIEWPORT),
    };
    if let Some(content) = viewport {
        tag_into(out, "meta", [("name", "viewport"), ("content", content)]);
    }
    // `security.sri`: the import map goes before any module loads, so `import()` of an island is checked too.
    if let Some(map) = m.import_map.as_ref().filter(|_| modules) {
        out.push_str(&with_nonce(&format!("<script type=\"importmap\">{map}</script>"), nonce));
    }
}

/// `app.beforePaint`, after Fyrqo's own (a module can read the attributes they set), before any stylesheet. The nonce
/// is on the tag only: the script's own text is the module's.
fn before_paint(out: &mut String, m: &ClientManifest, nonce: Option<&str>) {
    for script in &m.before_paint {
        out.push_str(&with_nonce("<script>", nonce));
        out.push_str(script);
        out.push_str("</script>");
    }
}

/// The page's own `head`.
fn of_page(out: &mut String, head: &HeadData) {
    out.push_str("<title>");
    escape_into(out, head.title.as_deref().unwrap_or(""));
    out.push_str("</title>");
    if let Some(description) = head.description.as_deref().filter(|s| !s.is_empty()) {
        tag_into(out, "meta", [("name", "description"), ("content", description)]);
    }
    let all = head.meta.iter().map(|meta| ("meta", meta)).chain(head.links.iter().map(|link| ("link", link)));
    for (name, attrs) in all {
        tag_into(out, name, attrs.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    }
}

fn shared_style(out: &mut String, o: &AppOptions, m: &ClientManifest, islands: bool, streaming: bool) {
    let nav = o.client_navigation().is_some();
    let mut style = String::new();
    for (wanted, css) in [
        (o.view_transitions != Some(false), "@view-transition{navigation:auto}"),
        (islands || nav || streaming, "fyrqo-island{display:contents}"),
        (nav, "fyrqo-outlet{display:contents}"),
        (streaming, "fyrqo-suspense{display:contents}"),
    ] {
        if wanted {
            style.push_str(css);
        }
    }
    if let Some(Css::Inline { inline }) = &m.css {
        style.push_str(inline);
    }
    if !style.is_empty() {
        inline_style(out, &style);
    }
}

fn fonts(out: &mut String, fonts: &[String]) {
    for href in fonts {
        let attrs = [("rel", "preload"), ("href", href), ("as", "font"), ("type", "font/woff2"), ("crossorigin", "")];
        tag_into(out, "link", attrs);
    }
}

/// A `<link>`, with the `integrity` of what it leads to (`security.sri`).
fn link(out: &mut String, m: &ClientManifest, rel: &str, href: &str) {
    let integrity = m.integrity.get(href).map(|i| ("integrity", i.as_str()));
    tag_into(out, "link", [("rel", rel), ("href", href)].into_iter().chain(integrity));
}

fn stylesheet(out: &mut String, m: &ClientManifest, href: &str) {
    link(out, m, "stylesheet", href);
}

fn preloads(out: &mut String, o: &AppOptions, m: &ClientManifest, islands: &[IslandUse], nav: bool) {
    let mut preload: Vec<&str> = Vec::new();
    let wanted = o.islands.as_ref().and_then(|i| i.preload).unwrap_or(d::ISLAND_PRELOAD);
    for i in islands.iter().filter(|i| wanted && i.strategy == "load") {
        // The island's catalog chunk loads with it (`fyrqo/i18n`).
        for href in std::iter::once(&i.url).chain(i.catalog.as_ref()) {
            if !preload.contains(&href.as_str()) {
                preload.push(href);
            }
        }
    }
    let budget = o.islands.as_ref().and_then(|i| i.shared_preload_bytes).unwrap_or(d::ISLAND_SHARED_PRELOAD_BYTES);
    if let Some(shared) = m.shared_imports.as_ref().filter(|_| !preload.is_empty() && budget > 0) {
        append_shared(&mut preload, m.router.as_deref().filter(|_| nav), shared, budget);
    }
    for href in preload {
        link(out, m, "modulepreload", href);
    }
}

/// The router's settings and its script. `key`: of the page's own policies.
fn client_router(out: &mut String, m: &ClientManifest, (nav, router): (&Value, &str), key: &str, nonce: Option<&str>) {
    let own = |name: &str| matches!(name, "mode" | "build" | "loading");
    let mut settings: Vec<(String, Value)> = nav.entries().into_iter().filter(|(name, _)| !own(name)).collect();
    let build = m.build.as_deref().unwrap_or_default();
    settings.push(("build".into(), Value::str(if key.is_empty() { build.into() } else { format!("{build}#{key}") })));
    if let Some(l) = &m.loading {
        settings.push(("loading".into(), Value::str(l.as_str())));
    }
    let content = Value::object(settings).to_json().unwrap_or_default();
    tag_into(out, "meta", [("name", "fyrqo-nav"), ("content", &content)]);
    let mut script = String::from("<script type=\"module\"");
    attribute(&mut script, "src", router);
    if let Some(integrity) = m.integrity.get(router) {
        script.push_str(&format!(" integrity=\"{integrity}\""));
    }
    script.push_str("></script>");
    out.push_str(&with_nonce(&script, nonce));
}

fn last(out: &mut String, o: &AppOptions, nonce: Option<&str>) {
    if o.pages_ahead() {
        let eagerness =
            o.prerender.as_ref().and_then(crate::spec::Toggle::on).map_or(d::SPECULATION_EAGERNESS, |p| p.as_str());
        out.push_str(&with_nonce(&format!(
            "<script type=\"speculationrules\">{{\"prerender\":[{{\"where\":{{\"and\":[{{\"href_matches\":\"/*\"}},{{\"not\":{{\"selector_matches\":\"[data-no-prerender]\"}}}}]}},\"eagerness\":{}}}]}}</script>",
            Value::str(eagerness).to_json().unwrap_or_default()
        ), nonce));
    }
    // The app's own head, from its config: trusted, so its scripts get the nonce too.
    if let Some(extra) = &o.head {
        out.push_str(&with_nonce(extra, nonce));
    }
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn document_start(
    o: &AppOptions,
    m: &ClientManifest,
    head: &HeadData,
    islands: &[IslandUse],
    streaming: bool,
    extras: Option<&PageExtras>,
    path: &str,
    nonce: Option<&str>,
    own: Option<&RouteCss>,
) -> String {
    let mut out = String::new();
    let page = Start { head, islands, streaming, extras, path, nonce, own };
    Ready::default().start(&mut out, o, m, &page);
    out
}

#[cfg(test)]
#[test]
fn shared_module_preloads_require_distinct_active_roots_and_keep_integrity() {
    let manifest = ClientManifest::from_json(
        r#"{
        "islands": {}, "loader": "", "router": "/router.js",
        "integrity": {"/shared.js": "sha384-ABC"},
        "sharedImports": {
            "/first.js": {"/big.js": 24, "/shared.js": 16, "/tail.js": 4, "/deferred.js": 1},
            "/router.js": {"/big.js": 24, "/shared.js": 16, "/tail.js": 4},
            "/later.js": {"/deferred.js": 1}
        }
    }"#,
    )
    .unwrap();
    let render = |budget: u64, preload: bool, navigation: &str| {
        let options: AppOptions = serde_json::from_value(serde_json::json!({
            "navigation": navigation, "islands": {"sharedPreloadBytes": budget, "preload": preload}
        }))
        .unwrap();
        let first = || IslandUse {
            id: "first".into(),
            strategy: "load".into(),
            url: "/first.js".into(),
            catalog: Some("/en.js".into()),
        };
        let later = IslandUse { id: "lazy".into(), strategy: "visible".into(), url: "/later.js".into(), catalog: None };
        document_start(
            &options,
            &manifest,
            &HeadData::default(),
            &[first(), first(), later],
            false,
            None,
            "/",
            None,
            None,
        )
    };
    let shared = r#"<link rel="modulepreload" href="/shared.js" integrity="sha384-ABC">"#;
    let initial = r#"<link rel="modulepreload" href="/first.js"><link rel="modulepreload" href="/en.js">"#;
    let html = render(16, true, "client");
    assert!(html.contains(&format!("{initial}{shared}")));
    assert_eq!(html.matches("modulepreload").count(), 3);
    assert!(render(4, true, "client").contains(r#"href="/tail.js""#));
    assert!(!render(100, true, "client").contains(r#"href="/deferred.js""#));
    assert!(!render(0, true, "client").contains(shared));
    assert!(!render(16, false, "client").contains("modulepreload"));
    assert!(!render(16, true, "document").contains(shared));
}

/// What pages can have in their documents, each with each.
#[cfg(test)]
fn each_page(mut each: impl FnMut(&AppOptions, &ClientManifest, &[Start])) {
    let options = [
        r#"{}"#,
        r#"{"navigation":"client","lang":"d\"e","viewTransitions":false,"viewport":"width=1"}"#,
        r#"{"viewport":false,"prerender":"eager","head":"<script>a</script><b>"}"#,
        r#"{"navigation":"client","headers":[{"path":"/own","set":{"content-security-policy":"x"}}]}"#,
        r#"{"viewTransitions":false,"islands":{"sharedPreloadBytes":0,"preload":false}}"#,
    ];
    let manifests = [
        r#"{"islands":{},"loader":""}"#,
        r#"{"islands":{},"loader":"","router":"/r&.js","build":"b1","loading":"[]","css":{"href":"/a.css"},
            "integrity":{"/a.css":"sha384-A","/r&.js":"sha384-R"},"importMap":"{\"i\":1}","fonts":["/f.woff2"]}"#,
        r#"{"islands":{},"loader":"","css":{"inline":"p{}</STYLE>"},"beforePaint":["a<script","b"]}"#,
    ];
    let pair = |k: &str, v: &str| (k.to_string(), v.to_string());
    let heads = [
        HeadData::default(),
        HeadData {
            title: Some("a<'b'>&\"é".into()),
            description: Some("d&".into()),
            meta: vec![vec![pair("name", "x"), pair("content", "<")]],
            links: vec![vec![pair("rel", "me")], vec![]],
        },
    ];
    let island = |strategy: &str| IslandUse {
        id: "i".into(),
        strategy: strategy.into(),
        url: "/i.js".into(),
        catalog: Some("/en.js".into()),
    };
    let islands = [vec![], vec![island("load"), island("load")], vec![island("visible")]];
    let extras = PageExtras { html: " lang=\"x\"".into(), scripts: "<script>e</script>".into(), seo: "<link>".into() };
    let own: RouteCss =
        serde_json::from_str(r#"{"css":{"inline":"q{}</style>"},"layouts":[{"href":"/l.css"}],"fonts":["/g.woff2"]}"#)
            .unwrap();
    for (o, m) in options.iter().flat_map(|o| manifests.iter().map(move |m| (o, m))) {
        let mut pages = Vec::new();
        for (head, islands) in heads.iter().flat_map(|head| islands.iter().map(move |islands| (head, islands))) {
            for bits in 0..32 {
                let has = |bit: u32| bits >> bit & 1 == 1;
                pages.push(Start {
                    head,
                    islands,
                    streaming: has(0),
                    extras: has(1).then_some(&extras),
                    path: if has(2) { "/own" } else { "/" },
                    nonce: has(3).then_some("n0"),
                    own: has(4).then_some(&own),
                });
            }
        }
        each(&serde_json::from_str(o).unwrap(), &ClientManifest::from_json(m).unwrap(), &pages);
    }
}

/// The parts that an earlier page left are those that a page writes itself, whichever came first.
#[cfg(test)]
#[test]
fn a_document_is_the_same_after_others() {
    let mut count = 0;
    each_page(|o, m, pages| {
        let (ready, back) = (Ready::default(), Ready::default());
        let write = |ready: &Ready, page: &Start| {
            let mut out = String::new();
            ready.start(&mut out, o, m, page);
            out
        };
        let backwards: Vec<_> = pages.iter().rev().map(|page| write(&back, page)).collect();
        for (page, backwards) in pages.iter().zip(backwards.iter().rev()) {
            let alone = write(&Ready::default(), page);
            assert!(alone.starts_with("<!doctype html><html lang=") && alone.contains("</head><body>"), "{alone}");
            assert_eq!(write(&ready, page), alone);
            assert_eq!(*backwards, alone);
            count += 1;
        }
    });
    assert_eq!(count, 2880);
}
