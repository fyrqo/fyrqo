//! Server rendering: what compiled TSX calls. Mirrors `@fyrqo/server/runtime` — escaping,
//! islands, `<Suspense>` streaming — so the HTML is identical to the TypeScript runtime's.

use crate::answers::caught;
use crate::app::{RenderFn, race};
use crate::html::{esc, esc_into, escape, text_into};
use crate::js::{Children, Value};
use crate::options::ClientManifest;
use crate::{BoxFuture, Error, MaybeSend, MaybeSync, Platform, Result};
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

type Html = BoxFuture<'static, Result<Value>>;

/// An `<ErrorBoundary>`: what it shows for an error, and what is around it.
struct Boundary {
    show: RenderFn,
    outside: Render,
}

/// A `<Suspense>` region that went out as its fallback, with the `<ErrorBoundary>` it is in.
pub(crate) struct Region {
    pub id: u32,
    html: Html,
    boundary: Option<Arc<Boundary>>,
}

impl Region {
    /// What takes the fallback's place. When the region fails or is not there by `deadline`, that is what the nearest
    /// boundary around it shows, or the next one when that fails too; the error without one.
    pub async fn finish(self, platform: &dyn Platform, deadline: f64) -> Result<Value> {
        let (mut html, mut around) = (self.html, self.boundary);
        loop {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let left = (deadline - platform.now_ms()).max(0.0) as u64;
            let got = race(html, platform.sleep(left)).await.unwrap_or(Err(Error::Timeout));
            match (got, around) {
                (Err(e), Some(boundary)) => {
                    html = (boundary.show)(boundary.outside.clone(), caught(e));
                    around = boundary.outside.boundary.clone();
                }
                (got, _) => return got,
            }
        }
    }
}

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

/// What the pages of an app have in common.
#[derive(Clone)]
pub(crate) struct Look {
    manifest: Arc<ClientManifest>,
    dev: bool,
    /// Bytes of an island's props past which `dev` warns (`app.islands.propsWarn`). `0`: never.
    props_warn: usize,
    /// `images` from the app options (`fyrqo/image`).
    image_options: Arc<Value>,
    /// `app.lang`: the locale of an app that is not translated.
    lang: Arc<str>,
}

impl Look {
    fn new(manifest: Arc<ClientManifest>, dev: bool) -> Look {
        Look {
            manifest,
            dev,
            props_warn: crate::defaults::ISLAND_PROPS_WARN_BYTES as usize,
            image_options: Arc::new(crate::image::default_options()),
            lang: crate::defaults::LANG.into(),
        }
    }

    pub(crate) fn of(manifest: Arc<ClientManifest>, options: &crate::options::AppOptions) -> Look {
        let mut render = Render::new(manifest, options.dev, false)
            .with_props_warn(options.islands.as_ref().and_then(|i| i.props_warn))
            .with_lang(options.lang.as_deref());
        if let Some(images) = &options.images {
            render = render.with_image_options(Arc::new(Value::from_serde(images)));
        }
        Arc::unwrap_or_clone(render.look)
    }
}

/// The render context of one page: cheap to clone, shared by everything rendered for it.
#[derive(Clone)]
pub struct Render {
    pub(crate) state: Arc<Mutex<State>>,
    look: Arc<Look>,
    /// Inside an island: nested islands render as plain HTML.
    island_depth: usize,
    selection: Option<Arc<std::collections::HashSet<String>>>,
    pub dev: bool,
    /// Stream Suspense regions (true) or wait for everything (prerendering, ISR).
    pub stream: bool,
    /// Outside islands and Suspense regions: images take part in the automatic priority.
    image_scope: bool,
    /// The page's locale (`fyrqo/i18n`), when the app is translated.
    i18n: Option<Arc<crate::i18n::Page>>,
    /// The reader's preferences (`preference()` from `fyrqo/store`), by name.
    prefs: Arc<Vec<(String, String)>>,
    /// The request's store instances (`useStore`), shared with its loaders and hooks.
    stores: Arc<crate::store::Stores>,
    /// The `<ErrorBoundary>` around what renders with this.
    boundary: Option<Arc<Boundary>>,
}

impl Render {
    pub fn new(manifest: Arc<ClientManifest>, dev: bool, stream: bool) -> Render {
        Render::of(Arc::new(Look::new(manifest, dev)), stream)
    }

    pub(crate) fn of(look: Arc<Look>, stream: bool) -> Render {
        Render {
            state: Arc::default(),
            island_depth: 0,
            selection: None,
            dev: look.dev,
            look,
            stream,
            image_scope: true,
            i18n: None,
            prefs: Arc::default(),
            stores: Arc::default(),
            boundary: None,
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
        if !self.stream {
            // Made for every visitor: in a field that nobody filled is not what this visitor has there.
            return crate::store::state_of(&state, "id=\"fyrqo-state\" data-everybody");
        }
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

    /// Sets `app.lang`.
    pub fn with_lang(mut self, lang: Option<&str>) -> Render {
        if let Some(lang) = lang {
            Arc::make_mut(&mut self.look).lang = lang.into();
        }
        self
    }

    /// Whether this renders an island.
    pub(crate) fn in_island(&self) -> bool {
        self.island_depth > 0
    }

    /// `locale()`: the page's, which is `ctx.locale`.
    pub fn locale(&self) -> &str {
        self.i18n.as_deref().map_or(&*self.look.lang, |p| p.locale.as_str())
    }

    /// A preference's value for this reader (`textSize.value`).
    pub fn preference(&self, name: &str) -> Value {
        self.prefs.iter().find(|(k, _)| k == name).map_or(Value::Undefined, |(_, v)| Value::str(v.as_str()))
    }

    /// Sets the size of island props that gets a warning in dev (`app.islands.propsWarn`; `0`: never).
    pub fn with_props_warn(mut self, bytes: Option<u64>) -> Render {
        if let Some(bytes) = bytes {
            Arc::make_mut(&mut self.look).props_warn = usize::try_from(bytes).unwrap_or(usize::MAX);
        }
        self
    }

    /// Sets the `images` options `<Image>` renders with.
    pub fn with_image_options(mut self, options: Arc<Value>) -> Render {
        Arc::make_mut(&mut self.look).image_options = options;
        self
    }

    /// The `images` options.
    pub fn image_options(&self) -> Arc<Value> {
        self.look.image_options.clone()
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

    /// `<ErrorBoundary fallback={...}>children</ErrorBoundary>`: `fallback` in place of children that fail. A region
    /// among them that streams has it too.
    pub async fn error_boundary<C, F>(&self, children: C, fallback: F) -> Result<Value>
    where
        C: FnOnce(Render) -> Html,
        F: Fn(Render, Value) -> Html + MaybeSend + MaybeSync + 'static,
    {
        let boundary = Arc::new(Boundary { show: Arc::new(fallback), outside: self.clone() });
        match children(Render { boundary: Some(boundary.clone()), ..self.clone() }).await {
            Err(e) => (boundary.show)(self.clone(), caught(e)).await,
            shown => shown,
        }
    }

    /// `<Suspense fallback={...}>children</Suspense>`. When streaming and the children wait for
    /// data, sends the fallback now and the children later (`<template data-fq>` + `<fyrqo-swap>`).
    pub async fn suspense<C, F, FF>(&self, children: C, fallback: F) -> Result<Value>
    where
        C: FnOnce(Render) -> Html,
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
            s.deferred.push(Region { id, html: fut, boundary: self.boundary.clone() });
            id
        };
        let fb = fallback(self.clone()).await?;
        Ok(Value::html(format!("<fyrqo-suspense id=\"fq{id}\">{}</fyrqo-suspense>", esc(&fb))))
    }

    /// Writes a dynamic child of an element (`hole` in the TS runtime). Inside an island it goes
    /// between `<!--[-->` and `<!--]-->`, so the browser can adopt it when hydrating.
    pub fn hole(&self, out: &mut String, v: &Value) {
        self.open(out);
        esc_into(out, v);
        self.close(out);
    }

    /// Begins such a child, for code that writes it piece by piece.
    #[inline]
    pub fn open(&self, out: &mut String) {
        if self.island_depth > 0 {
            out.push_str("<!--[-->");
        }
    }

    /// Ends it.
    #[inline]
    pub fn close(&self, out: &mut String) {
        if self.island_depth > 0 {
            out.push_str("<!--]-->");
        }
    }

    /// A select scopes its value to its own options and nested option groups.
    pub fn with_selection(&self, attrs: &Value) -> Self {
        let selection = match crate::js::read(attrs.get("value")) {
            Value::Null | Value::Undefined => None,
            Value::Array(values) => Some(Arc::new(values.iter().map(Value::to_js_string).collect())),
            value => Some(Arc::new(std::collections::HashSet::from([value.to_js_string()]))),
        };
        Self { selection, ..self.clone() }
    }

    /// An attribute of a custom element (`ssrAttr` with `own`). In an island the browser gives it its data. Elsewhere
    /// only the HTML reaches the element, which reads the data from JSON.
    pub fn attr(&self, name: &str, value: &Value) -> String {
        let mut out = String::new();
        self.attr_into(&mut out, name, value);
        out
    }

    /// The same at the end of `out`.
    pub fn attr_into(&self, out: &mut String, name: &str, value: &Value) {
        crate::html::attribute(out, name, value, self.island_depth == 0);
    }

    /// Intrinsic elements with merged props, special text or form controls.
    pub fn element(&self, name: &str, attrs: &Value, children: Option<String>, void: bool) -> String {
        let data = name.contains('-') && self.island_depth == 0;
        let mut start = format!("<{name}{}", crate::html::element_attrs(attrs, name, self.selection.is_some(), data));
        if void {
            start.push('>');
            return start;
        }
        let value = crate::js::read(attrs.get("value"));
        let has = |key: &str| matches!(attrs, Value::Object(o) if o.contains_key(key));
        let mut text = if name == "textarea" && !value.is_nullish() {
            escape(&value.to_js_string()).into_owned()
        } else if let Some(body) = children {
            body
        } else if has("innerHTML") {
            crate::html::raw(&attrs.get("innerHTML"))
        } else if let Some(key) = ["textContent", "innerText", "children"].into_iter().find(|key| has(key)) {
            let child = attrs.get(key);
            let mut s = String::new();
            if key != "children" || matches!(name, "textarea" | "title") {
                text_into(&mut s, &child);
            } else {
                self.hole(&mut s, &child);
            }
            s
        } else {
            String::new()
        };
        if name == "option"
            && self.selection.as_ref().is_some_and(|selection| {
                selection.contains(&if value.is_nullish() { option_text(&text) } else { value.to_js_string() })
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

    /// The props that the code of island `id` gets: its children know their place, so that they render between marks
    /// (`readChildren` in the TS runtime). Children that show nothing stay as they are, so the island can ask whether
    /// it has any.
    pub fn island_props(&self, id: &str, props: &Value) -> Value {
        let children = props.get("children");
        if self.island_depth > 0 || !self.look.manifest.islands.contains_key(id) || shows_nothing(&children) {
            return props.clone();
        }
        let mark = |value, first, last| Value::Children(Arc::new(Children { value, first, last }));
        let marked = match &children {
            Value::Array(items) => {
                let end = items.len() - 1;
                Value::array(items.iter().enumerate().map(|(i, v)| mark(v.clone(), i == 0, i == end)).collect())
            }
            _ => mark(children, true, true),
        };
        crate::js::merge(vec![props.clone(), Value::object([("children", marked)])])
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
        let url = self.look.manifest.islands.get(id).cloned();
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
        let catalog = self.i18n.as_ref().and_then(|p| self.look.manifest.i18n.get(id)?.get(&p.locale).cloned());
        if let Ok(mut s) = self.state.lock() {
            s.islands.push(IslandUse {
                id: id.to_string(),
                url: url.clone(),
                strategy: strategy.clone(),
                catalog: catalog.clone(),
            });
        }
        // The browser finds the children by their marks. A list: do not expect any.
        let shown = !only && !shows_nothing(&props.get("children"));
        let tag = if shown { children_tag(&html) } else { None };
        let children = match (&tag, shown) {
            (Some(_), _) => Value::str("{}"),
            (None, true) => Value::array(vec![Value::from(crate::download::etag(&html))]),
            (None, false) => Value::Undefined,
        };
        let data = escape(&serialize_props(&props, children, only, name, self.dev.then_some(self.look.props_warn))?)
            .into_owned();
        let l = catalog.map(|c| format!(" data-l=\"{}\"", escape(&c))).unwrap_or_default();
        let s = format!(
            "{l}{}{}{}",
            if strategy == "visible" { String::new() } else { format!(" data-s=\"{strategy}\"") },
            // The browser makes a URL of `url` again. Without a value it takes the page's own, and renders.
            if only {
                " data-u"
            } else if matches!(props.get("url"), Value::Url(_)) {
                " data-u=\"1\""
            } else {
                ""
            },
            tag.map(|k| format!(" data-k=\"{k}\"")).unwrap_or_default()
        );
        Ok(Value::html(format!(
            "<fyrqo-island data-c=\"{}\" data-e=\"{}\" data-p=\"{data}\"{s}>{html}</fyrqo-island>",
            escape(&url),
            escape(name)
        )))
    }
}

/// What an option without a `value` stands for: its text as a browser reads it, white space collapsed.
fn option_text(html: &str) -> String {
    let mut parts = html.split('<');
    let mut text = parts.next().unwrap_or_default().to_string();
    for part in parts {
        text.push_str(part.split_once('>').map_or("", |(_, rest)| rest));
    }
    let text = crate::html::unescape(&text);
    text.split([' ', '\t', '\n', '\x0c', '\r']).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Whether the children of an island show nothing (`nothing` in the TS runtime).
fn shows_nothing(v: &Value) -> bool {
    !v.truthy() || matches!(v, Value::Bool(_)) || matches!(v, Value::Array(items) if items.is_empty())
}

/// A tag of the children in the HTML of an island (`data-k`): a navigation keeps the island and puts in only what is new
/// among them. Empty while some of the HTML is still to come: then they are compared each time. `None` if the HTML has
/// no marks of them, or their text elsewhere too, in a label for example: the browser cannot write that, so the island
/// starts again when they change. As `childrenTag` in the TS runtime.
fn children_tag(html: &str) -> Option<String> {
    let mark = "<!--{-->";
    let start = html.find(mark)?;
    let end = html.rfind("<!--}-->")?;
    let children = html.get(start + mark.len()..end)?;
    // (Around them only: a long text takes a while to find in itself.)
    if !children.is_empty() && (html[..start].contains(children) || html[end..].contains(children)) {
        return None;
    }
    if html.contains("<fyrqo-suspense ") {
        return Some(String::new());
    }
    Some(crate::download::etag(children).trim_start_matches("W/\"").trim_end_matches('"').to_string())
}

/// `children`: what the browser gets in place of HTML. `warn`: in dev, the size of props that gets a warning.
fn serialize_props(props: &Value, children: Value, only: bool, name: &str, warn: Option<usize>) -> Result<String> {
    let dev = warn.is_some();
    let mut out = Vec::new();
    for (key, v) in props.entries() {
        if key.starts_with("client:") || (only && key == "url") {
            continue;
        }
        if key == "children" {
            if !only {
                out.push((key, if shows_nothing(&v) { v } else { children.clone() }));
            }
            continue;
        }
        if matches!(v, Value::Html(_)) {
            if dev {
                eprintln!("[fyrqo] island <{name}> prop \"{key}\" is not serializable and is dropped on the client");
            }
            continue;
        }
        out.push((key, crate::js::read(v)));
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

    /// What a select has selected, and the HTML of the option for it. The TS runtime has the same cases
    /// (`packages/fyrqo/test/server/forms.test.ts`).
    const OPTIONS: [(&str, &str); 6] = [
        ("Bosnia & Herzegovina", "Bosnia &amp; Herzegovina"),
        ("Côte d'Ivoire", "Côte d&#39;Ivoire"),
        ("\"5 < 6\" > 4", "&quot;5 &lt; 6&quot; &gt; 4"),
        ("&amp; itself", "&amp;amp; itself"),
        ("New York", "\n  New\t York <!--[--><!--]-->"),
        ("Bold one", "<b title=\"a\">Bold</b> one"),
    ];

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
        // Without a `value` an option stands for its text, as a browser reads it.
        for (value, label) in OPTIONS {
            let within = r.with_selection(&Value::object([("value", Value::str(value))]));
            let html = within.element("option", &Value::Undefined, Some(label.to_string()), false);
            assert_eq!(html, format!("<option selected>{label}</option>"), "{value}");
            let other = r.with_selection(&Value::object([("value", Value::str(label))]));
            let html = other.element("option", &Value::Undefined, Some(label.to_string()), false);
            assert_eq!(html, format!("<option>{label}</option>"), "{value}");
        }
        let text = Value::object([("type", Value::str("application/ld+json"))]);
        assert_eq!(
            r.element("script", &text, Some(r#"{"name":"A & B </script>"}"#.to_string()), false),
            r#"<script type="application/ld+json">{"name":"A & B \u003c/script>"}</script>"#
        );
    }

    /// What the browser finds the children of an island by, as in `packages/fyrqo/test/dom/hydrate-slots.test.ts`.
    #[test]
    fn the_children_of_an_island_are_marked_where_the_island_renders_them() {
        let manifest = serde_json::json!({ "islands": { "/box.tsx": "/_fyrqo/box.js" }, "loader": "" });
        let r = Render::new(std::sync::Arc::new(serde_json::from_value(manifest).unwrap()), false, false);
        let show = |children: Value| {
            let props = Value::object([("children", children)]);
            let own = r.island_props("/box.tsx", &props);
            let html = futures_executor::block_on(r.island(
                "/box.tsx",
                "Box",
                props,
                move |r| async move {
                    let kids = own.get("children");
                    let mut out = String::from("<b>");
                    r.hole(&mut out, &kids);
                    crate::html::attr_into(&mut out, "title", &kids);
                    crate::html::text_into(&mut out, &kids);
                    Ok(Value::html(out))
                },
                None,
            ))
            .unwrap()
            .to_js_string();
            let data = html.split("data-p=\"").nth(1).unwrap().split("\">").next().unwrap().to_string();
            (data, html.split_once("<b>").unwrap().1.replace("</fyrqo-island>", ""))
        };
        let p = || Value::html("<p>x</p>");
        assert_eq!(show(p()).1, "<!--[--><!--{--><p>x</p><!--}--><!--]--><p>x</p>");
        assert_eq!(
            show(Value::array(vec![p(), Value::str("a > b"), Value::from(2)])).1,
            "<!--[--><!--{--><p>x</p>a &gt; b2<!--}--><!--]--><p>x</p>a &gt; b2"
        );
        // Their text is in the HTML a second time: a tag of all of it, in a list.
        assert!(show(p()).0.starts_with("{&quot;children&quot;:[&quot;W/"), "{}", show(p()).0);
        let html = futures_executor::block_on(r.island(
            "/box.tsx",
            "Box",
            Value::object([("children", p())]),
            |_| async { Ok(Value::html("<b>closed</b>")) },
            None,
        ));
        assert_eq!(
            html.unwrap().to_js_string(),
            "<fyrqo-island data-c=\"/_fyrqo/box.js\" data-e=\"Box\" data-p=\"{&quot;children&quot;:[&quot;W/\\&quot;d-113g45i\\&quot;&quot;]}\"><b>closed</b></fyrqo-island>"
        );
        // Shown once, between the marks: these have a tag of their own.
        let once = |children: Value| {
            let props = Value::object([("children", children)]);
            let own = r.island_props("/box.tsx", &props);
            let slot = move |r: Render| async move {
                let mut out = String::from("<b>");
                r.hole(&mut out, &own.get("children"));
                Ok(Value::html(out + "</b>"))
            };
            let html = futures_executor::block_on(r.island("/box.tsx", "Box", props, slot, None));
            html.unwrap().to_js_string()
        };
        let box_of = |tag: &str, children: &str| {
            format!(
                "<fyrqo-island data-c=\"/_fyrqo/box.js\" data-e=\"Box\" data-p=\"{{&quot;children&quot;:&quot;{{}}&quot;}}\" data-k=\"{tag}\"><b><!--[--><!--{{-->{children}<!--}}--><!--]--></b></fyrqo-island>"
            )
        };
        assert_eq!(once(p()), box_of("8-keeiu0", "<p>x</p>"));
        // A component among them that shows nothing here, and something on the next page.
        assert_eq!(once(Value::html("")), box_of("0-ztntfp", ""));
        // Some of it is still to come: no tag tells whether they are the same.
        let late = "<fyrqo-suspense id=\"fq1\">…</fyrqo-suspense>";
        assert_eq!(once(Value::html(late)), box_of("", late));
        // A text is an attribute too, as it was.
        assert_eq!(show(Value::str("a > b")).1, "<!--[--><!--{-->a &gt; b<!--}--><!--]--> title=\"a &gt; b\"a &gt; b");
        // Nothing to show: no marks, and the island gets the value itself.
        for (children, data) in [
            (Value::Bool(false), "{&quot;children&quot;:false}"),
            (Value::Null, "{&quot;children&quot;:null}"),
            (Value::array(vec![]), "{&quot;children&quot;:[]}"),
        ] {
            let (props, html) = show(children);
            assert_eq!(props, data);
            assert!(html.starts_with("<!--[--><!--]-->"), "{html}");
        }
        // An island without browser code is a plain component.
        assert_eq!(
            r.island_props("/other.tsx", &Value::object([("children", p())])).get("children").to_js_string(),
            "<p>x</p>"
        );
        assert!(matches!(
            r.island_props("/other.tsx", &Value::object([("children", p())])).get("children"),
            Value::Html(_)
        ));
    }

    /// As `packages/fyrqo/test/server/client-only.test.ts` says it of the TS runtime.
    #[test]
    fn the_browser_makes_a_url_of_the_address_that_an_island_gets() {
        let manifest = serde_json::json!({ "islands": { "/nav.tsx": "/_fyrqo/nav.js" }, "loader": "" });
        let r = Render::new(std::sync::Arc::new(serde_json::from_value(manifest).unwrap()), false, false);
        let tag = |props: Value| {
            let html =
                futures_executor::block_on(r.island("/nav.tsx", "Nav", props, |_| async { Ok(Value::html("")) }, None));
            html.unwrap().to_js_string().split_once(" data-p=").unwrap().1.replace("></fyrqo-island>", "")
        };
        let url = crate::Url::new("http", "localhost", "/?q=lamp").to_value();
        assert_eq!(
            tag(Value::object([("url", url.clone())])),
            "\"{&quot;url&quot;:&quot;http://localhost/?q=lamp&quot;}\" data-u=\"1\""
        );
        assert_eq!(tag(Value::object([("url", Value::str("/plain"))])), "\"{&quot;url&quot;:&quot;/plain&quot;}\"");
        // A client-only page takes the browser's own.
        assert_eq!(
            tag(Value::object([("url", url), ("client:only", Value::Bool(true))])),
            "\"{}\" data-s=\"load\" data-u"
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
