//! Server rendering: what compiled TSX calls. Mirrors `@fyrqo/server/runtime` — escaping,
//! islands, `<Suspense>` streaming — so the HTML is identical to the TypeScript runtime's.

use crate::html::{esc, esc_into, escape};
use crate::js::Value;
use crate::options::ClientManifest;
use crate::{BoxFuture, Error, Result};
use futures_util::task::noop_waker;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

/// An island used on the page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IslandUse {
    pub id: String,
    pub url: String,
    pub strategy: String,
    /// Its catalog chunk for the page's locale (`fyrqo/i18n`).
    pub catalog: Option<String>,
}

type Region = (u32, BoxFuture<'static, Result<Value>>);

pub(crate) struct State {
    pub islands: Vec<IslandUse>,
    pub ids: u32,
    pub deferred: Vec<Region>,
    /// `fyrqo/image`: the document's automatic priority image is still to be chosen.
    pub image_auto: bool,
    /// The stores the page used that go to the browser, in the order of their first use.
    handoff: Vec<Arc<crate::store::Instance>>,
    /// How many of them a state script has sent (a stream sends those a region adds with it).
    sent: usize,
}

impl Default for State {
    fn default() -> State {
        State { islands: Vec::new(), ids: 0, deferred: Vec::new(), image_auto: true, handoff: Vec::new(), sent: 0 }
    }
}

/// The render context of one page: cheap to clone, shared by everything rendered for it.
#[derive(Clone)]
pub struct Render {
    pub(crate) state: Arc<Mutex<State>>,
    manifest: Arc<ClientManifest>,
    /// Inside an island: nested islands render as plain HTML.
    island_depth: usize,
    selection: Option<Arc<std::collections::HashSet<String>>>,
    pub dev: bool,
    /// Bytes of an island's props past which `dev` warns (`app.islands.propsWarn`). `0`: never.
    props_warn: usize,
    /// Stream Suspense regions (true) or wait for everything (prerendering, ISR).
    pub stream: bool,
    /// `images` from the app options (`fyrqo/image`).
    image_options: Arc<Value>,
    /// Outside islands and Suspense regions: images take part in the automatic priority.
    image_scope: bool,
    /// The page's locale (`fyrqo/i18n`), when the app is translated.
    i18n: Option<Arc<crate::i18n::Page>>,
    /// The reader's preferences (`preference()` from `fyrqo/store`), by name.
    prefs: Arc<Vec<(String, String)>>,
    /// The request's store instances (`useStore`), shared with its loaders and hooks.
    stores: Arc<crate::store::Stores>,
}

impl Render {
    pub fn new(manifest: Arc<ClientManifest>, dev: bool, stream: bool) -> Render {
        Render {
            state: Arc::default(),
            manifest,
            island_depth: 0,
            selection: None,
            dev,
            props_warn: crate::defaults::ISLAND_PROPS_WARN_BYTES as usize,
            stream,
            image_options: Arc::new(crate::image::default_options()),
            image_scope: true,
            i18n: None,
            prefs: Arc::default(),
            stores: Arc::default(),
        }
    }

    /// Renders with the request's stores, so a component gets the instance its loader used.
    pub fn with_stores(mut self, stores: Arc<crate::store::Stores>) -> Render {
        self.stores = stores;
        self
    }

    /// `useStore(def)` in a component: the instance its scope gives, which goes to the browser with the page when
    /// `handoff` lets it (an island starts from it).
    pub fn use_store(&self, def: &'static crate::store::Def, key: &Value) -> Result<Arc<crate::store::Instance>> {
        use crate::store::{Handoff, Scope};
        let store = self.stores.use_store(def, key)?;
        match def.handoff {
            _ if def.scope == Scope::Browser => {}
            Handoff::Never => {}
            Handoff::Unset => {
                if self.dev {
                    crate::store::warn_unset(store.id());
                }
            }
            Handoff::All | Handoff::Fields(_) => {
                let mut s = self.state.lock().map_err(|_| Error::Other("render state poisoned".into()))?;
                if !s.handoff.iter().any(|known| known.id() == store.id()) {
                    s.handoff.push(store.clone());
                }
            }
        }
        Ok(store)
    }

    /// The state script of the stores used since the last one (`first`: the page's first), or nothing when there are
    /// none: their fields as they are now.
    pub fn state_script(&self, first: bool) -> std::result::Result<String, crate::serial::SerialError> {
        let fresh: Vec<_> = match self.state.lock() {
            Ok(mut s) => {
                let from = s.sent;
                s.sent = s.handoff.len();
                s.handoff[from..].to_vec()
            }
            Err(_) => Vec::new(),
        };
        if fresh.is_empty() {
            return Ok(String::new());
        }
        let state = Value::object(fresh.iter().filter_map(|s| Some((s.id().to_string(), s.handoff()?))));
        crate::store::state_script(&state, first)
    }

    /// Sets the page's locale and the reader's preferences.
    pub fn with_page(mut self, i18n: Option<crate::i18n::Page>, prefs: Vec<(String, String)>) -> Render {
        self.i18n = i18n.map(Arc::new);
        self.prefs = Arc::new(prefs);
        self
    }

    /// The page's locale, for compiled `fyrqo/i18n` calls.
    pub fn i18n(&self) -> Option<&crate::i18n::Page> {
        self.i18n.as_deref()
    }

    /// A preference's value for this reader (`textSize.value`).
    pub fn preference(&self, name: &str) -> Value {
        self.prefs.iter().find(|(k, _)| k == name).map_or(Value::Undefined, |(_, v)| Value::str(v.as_str()))
    }

    /// Sets the size of island props that gets a warning in dev (`app.islands.propsWarn`; `0`: never).
    pub fn with_props_warn(mut self, bytes: Option<u64>) -> Render {
        if let Some(bytes) = bytes {
            self.props_warn = usize::try_from(bytes).unwrap_or(usize::MAX);
        }
        self
    }

    /// Sets the `images` options `<Image>` renders with.
    pub fn with_image_options(mut self, options: Arc<Value>) -> Render {
        self.image_options = options;
        self
    }

    /// The `images` options.
    pub fn image_options(&self) -> Arc<Value> {
        self.image_options.clone()
    }

    /// Whether an image rendered here may take the document's automatic priority.
    pub fn image_scope(&self) -> bool {
        self.image_scope
    }

    pub fn islands(&self) -> Vec<IslandUse> {
        self.state.lock().map(|s| s.islands.clone()).unwrap_or_default()
    }

    pub(crate) fn take_deferred(&self) -> Vec<Region> {
        self.state.lock().map(|mut s| std::mem::take(&mut s.deferred)).unwrap_or_default()
    }

    /// `<Suspense fallback={...}>children</Suspense>`. When streaming and the children wait for
    /// data, sends the fallback now and the children later (`<template data-fq>` + `<fyrqo-swap>`).
    pub async fn suspense<C, F, FF>(&self, children: C, fallback: F) -> Result<Value>
    where
        C: FnOnce(Render) -> BoxFuture<'static, Result<Value>>,
        F: FnOnce(Render) -> FF,
        FF: Future<Output = Result<Value>>,
    {
        // Images in a region never take the automatic priority: it may stream after the shell.
        let mut fut = children(Render { image_scope: false, ..self.clone() });
        if !self.stream {
            return fut.await;
        }
        let waker = noop_waker();
        if let Poll::Ready(r) = fut.as_mut().poll(&mut Context::from_waker(&waker)) {
            return r;
        }
        let id = {
            let mut s = self.state.lock().map_err(|_| Error::Other("render state poisoned".into()))?;
            s.ids += 1;
            let id = s.ids;
            s.deferred.push((id, fut));
            id
        };
        let fb = fallback(self.clone()).await?;
        Ok(Value::html(format!("<fyrqo-suspense id=\"fq{id}\">{}</fyrqo-suspense>", esc(&fb))))
    }

    /// Writes a dynamic child of an element (`hole` in the TS runtime). Inside an island it goes
    /// between `<!--[-->` and `<!--]-->`, so the browser can adopt it when hydrating.
    pub fn hole(&self, out: &mut String, v: &Value) {
        if self.island_depth > 0 {
            out.push_str("<!--[-->");
            esc_into(out, v);
            out.push_str("<!--]-->");
        } else {
            esc_into(out, v);
        }
    }

    /// A select scopes its value to its own options and nested option groups.
    pub fn with_selection(&self, attrs: &Value) -> Self {
        let selection = match attrs.get("value") {
            Value::Null | Value::Undefined => None,
            Value::Array(values) => Some(Arc::new(values.iter().map(Value::to_js_string).collect())),
            value => Some(Arc::new(std::collections::HashSet::from([value.to_js_string()]))),
        };
        Self { selection, ..self.clone() }
    }

    /// Intrinsic elements with merged props, special text or form controls.
    pub fn element(&self, name: &str, attrs: &Value, children: Option<String>, void: bool) -> String {
        let mut start = format!("<{name}{}", crate::html::element_attrs(attrs, name, self.selection.is_some()));
        if void {
            start.push('>');
            return start;
        }
        let value = attrs.get("value");
        let has = |key: &str| matches!(attrs, Value::Object(o) if o.contains_key(key));
        let mut text = if name == "textarea" && !value.is_nullish() {
            escape(&value.to_js_string()).into_owned()
        } else if let Some(body) = children {
            body
        } else if has("innerHTML") {
            crate::html::raw(&attrs.get("innerHTML"))
        } else if has("textContent") {
            esc(&attrs.get("textContent"))
        } else if has("innerText") {
            esc(&attrs.get("innerText"))
        } else if has("children") {
            let child = attrs.get("children");
            if matches!(name, "textarea" | "title") {
                esc(&child)
            } else {
                let mut s = String::new();
                self.hole(&mut s, &child);
                s
            }
        } else {
            String::new()
        };
        if name == "option"
            && self.selection.as_ref().is_some_and(|selection| {
                let key = if value.is_nullish() {
                    text.replace("<!--[-->", "").replace("<!--]-->", "").trim().to_string()
                } else {
                    value.to_js_string()
                };
                selection.contains(&key)
            })
        {
            start.push_str(" selected");
        }
        if name == "style" {
            text = text.replace("</", "<\\/");
        }
        if name == "script"
            && matches!(
                attrs.get("type").to_js_string().to_ascii_lowercase().as_str(),
                "application/json" | "application/ld+json"
            )
        {
            text = text.replace('<', "\\u003c");
        }
        if name == "textarea" && text.starts_with('\n') {
            text.insert(0, '\n');
        }
        format!("{start}>{text}</{name}>")
    }

    /// Waits for a deferred value (`<Await value={data.x}>`); plain values pass through.
    pub async fn wait(&self, value: Value) -> Result<Value> {
        match value {
            Value::Promise(p) => p.0.await.map_err(Error::Other),
            v => Ok(v),
        }
    }

    /// Renders a component the compiler marked as an island: its HTML inside `<fyrqo-island>`
    /// with what the browser loader needs. `only`: a client-only page (render `fallback` now).
    pub async fn island<R, RF>(
        &self,
        id: &str,
        name: &str,
        props: Value,
        render: R,
        fallback: Option<BoxFuture<'static, Result<Value>>>,
    ) -> Result<Value>
    where
        R: FnOnce(Render) -> RF,
        RF: Future<Output = Result<Value>>,
    {
        let url = self.manifest.islands.get(id).cloned();
        let Some(url) = url.filter(|_| self.island_depth == 0) else {
            if self.island_depth == 0 && self.dev {
                eprintln!("[fyrqo] no client chunk for island {id}#{name}");
            }
            return render(self.clone()).await;
        };
        let mut strategy = "visible".to_string();
        for (key, v) in props.entries() {
            if let Some(s) = key.strip_prefix("client:")
                && v.truthy()
            {
                strategy = s.to_string();
            }
        }
        let only = props.get("client:only").truthy();
        if only {
            strategy = "load".into();
        }
        // The browser renders the island again without the document's state: no automatic priority.
        let inner = Render { island_depth: self.island_depth + 1, image_scope: false, ..self.clone() };
        let html = if only {
            match fallback {
                Some(f) => esc(&f.await?),
                None => String::new(),
            }
        } else {
            esc(&render(inner).await?)
        };
        let catalog = self.i18n.as_ref().and_then(|p| self.manifest.i18n.get(id)?.get(&p.locale).cloned());
        if let Ok(mut s) = self.state.lock() {
            s.islands.push(IslandUse {
                id: id.to_string(),
                url: url.clone(),
                strategy: strategy.clone(),
                catalog: catalog.clone(),
            });
        }
        let data =
            escape(&serialize_props(&props, &html, only, name, self.dev.then_some(self.props_warn))?).into_owned();
        let l = catalog.map(|c| format!(" data-l=\"{}\"", escape(&c))).unwrap_or_default();
        let s = format!(
            "{l}{}{}",
            if strategy == "visible" { String::new() } else { format!(" data-s=\"{strategy}\"") },
            if only { " data-u" } else { "" }
        );
        Ok(Value::html(format!(
            "<fyrqo-island data-c=\"{}\" data-e=\"{}\" data-p=\"{data}\"{s}>{html}</fyrqo-island>",
            escape(&url),
            escape(name)
        )))
    }
}

/// `warn`: in dev, the size of props that gets a warning.
fn serialize_props(props: &Value, html: &str, only: bool, name: &str, warn: Option<usize>) -> Result<String> {
    let dev = warn.is_some();
    let mut out = Vec::new();
    for (key, v) in props.entries() {
        if key.starts_with("client:") || (only && key == "url") {
            continue;
        }
        if key == "children" {
            if !only {
                out.push((key, Value::from(crate::download::etag(html))));
            }
            continue;
        }
        if matches!(v, Value::Html(_)) {
            if dev {
                eprintln!("[fyrqo] island <{name}> prop \"{key}\" is not serializable and is dropped on the client");
            }
            continue;
        }
        out.push((key, v));
    }
    let json = Value::object(out).to_json().unwrap_or_else(|| "{}".into());
    if let Some(limit) = warn
        && let Some(warning) = large_props(name, &json, limit)
    {
        eprintln!("{warning}");
    }
    Ok(json)
}

/// The dev warning for an island whose props are large: they are JSON in the HTML of every page that renders
/// it. The TS runtime warns with the same words.
pub fn large_props(name: &str, json: &str, limit: usize) -> Option<String> {
    (limit > 0 && json.len() > limit).then(|| {
        format!(
            "[fyrqo] island <{name}>: its props are {} KB of JSON in the HTML of every page that renders it (the warning starts at {} KB, `app.islands.propsWarn`). Pass the island only what it shows, or let it fetch the rest from an endpoint.",
            (json.len() + 512) / 1024,
            (limit + 512) / 1024
        )
    })
}

/// Joins compiled template parts with rendered values (`ssr` in the TS runtime).
pub fn ssr(parts: &[&str], values: &[String]) -> Value {
    let mut out = String::from(parts.first().copied().unwrap_or(""));
    for (i, v) in values.iter().enumerate() {
        out.push_str(v);
        out.push_str(parts.get(i + 1).copied().unwrap_or(""));
    }
    Value::html(out)
}

#[cfg(test)]
mod tests {
    use super::{Render, Value, large_props};

    #[test]
    fn merged_attrs_and_form_values_render_like_html() {
        let r = Render::new(std::sync::Arc::default(), false, false);
        let props = Value::object([("value", Value::str("A & B"))]);
        assert_eq!(r.element("textarea", &props, None, false), "<textarea>A &amp; B</textarea>");
        let values = Value::object([("value", Value::array(vec![Value::str("a"), Value::str("b")]))]);
        let option = Value::object([("value", Value::str("b")), ("children", Value::str("B"))]);
        assert_eq!(
            r.with_selection(&values).element("option", &option, None, false),
            r#"<option value="b" selected>B</option>"#
        );
        assert_eq!(r.element("option", &option, None, false), r#"<option value="b">B</option>"#);
        let text = Value::object([("type", Value::str("application/ld+json"))]);
        assert_eq!(
            r.element("script", &text, Some(r#"{"name":"A & B </script>"}"#.to_string()), false),
            r#"<script type="application/ld+json">{"name":"A & B \u003c/script>"}</script>"#
        );
    }

    // The same cases and words as `packages/fyrqo/test/server/island-props.test.ts`.
    #[test]
    fn large_island_props_get_a_warning() {
        let limit = crate::defaults::ISLAND_PROPS_WARN_BYTES as usize;
        assert_eq!(large_props("Chart", &"x".repeat(limit), limit), None);
        assert_eq!(
            large_props("Chart", &"x".repeat(40 * 1024), limit).as_deref(),
            Some(
                "[fyrqo] island <Chart>: its props are 40 KB of JSON in the HTML of every page that renders it (the warning starts at 16 KB, `app.islands.propsWarn`). Pass the island only what it shows, or let it fetch the rest from an endpoint."
            )
        );
        // Bytes, not characters: `é` is two.
        assert_eq!(large_props("Chart", &"é".repeat(limit / 2), limit), None);
        assert!(large_props("Chart", &"é".repeat(limit / 2 + 1), limit).is_some());
    }

    #[test]
    fn the_size_is_an_option_and_zero_is_never() {
        assert_eq!(large_props("Chart", &"x".repeat(40 * 1024), 64 * 1024), None);
        let warning = large_props("Chart", &"x".repeat(3000), 2048).unwrap_or_default();
        assert!(warning.contains(
            "its props are 3 KB of JSON in the HTML of every page that renders it (the warning starts at 2 KB,"
        ));
        assert_eq!(large_props("Chart", &"x".repeat(1024 * 1024), 0), None);
    }
}
