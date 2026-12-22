//! `<Image>` from `fyrqo/image`: the same markup as the TypeScript package, byte for byte
//! (`renderImage` in `@fyrqo/image`; shared fixtures in `tests/fixtures/image.json`).
//!
//! Props and options are JS values: compiled TSX passes the props object, and the options are
//! `images` from `options.json` (`AppOptions.images`), or the defaults.

use crate::defaults as d;
use crate::html::escape;
use crate::js::{Value, number_to_string};
#[cfg(feature = "renderer")]
use crate::render::Render;

/// An image import: the `ImageSource` the build wrote into the compiled app.
pub fn source(json: &str) -> Value {
    crate::js::parse(json).unwrap_or_default()
}

/// The `images` options when the build wrote none.
pub fn default_options() -> Value {
    let nums = |v: &[u64]| Value::array(v.iter().map(|n| Value::Number(*n as f64)).collect());
    Value::object([
        ("widths", nums(d::IMAGE_WIDTHS)),
        ("densities", nums(d::IMAGE_DENSITIES)),
        ("sizes", Value::str(d::IMAGE_DEFAULT_SIZES)),
        ("sizesAuto", Value::Bool(d::IMAGE_SIZES_AUTO)),
        ("autoPriority", Value::Bool(d::IMAGE_AUTO_PRIORITY == "first")),
        ("priorityMinWidth", Value::Number(d::IMAGE_PRIORITY_MIN_WIDTH as f64)),
        ("loader", Value::str(d::IMAGE_LOADER)),
        ("quality", Value::Number(d::IMAGE_QUALITY_LOADER as f64)),
        ("public", Value::object(Vec::<(String, Value)>::new())),
    ])
}

/// Renders `<Image>` in a page: the document's automatic priority applies outside islands and
/// Suspense regions.
#[cfg(feature = "renderer")]
pub fn render(r: &Render, props: &Value) -> Value {
    let options = r.image_options();
    let html = if r.image_scope() {
        match r.state.lock() {
            Ok(mut s) => render_html(props, &options, Some(&mut s.image_auto)),
            Err(_) => render_html(props, &options, None),
        }
    } else {
        render_html(props, &options, None)
    };
    Value::html(html)
}

/// `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The URL a runtime loader serves `src` at, `w` pixels wide (`loaderUrl`).
pub fn loader_url(loader: &str, src: &str, w: f64, q: f64) -> String {
    let (w, q) = (number_to_string(w), number_to_string(q));
    match loader {
        "vercel" => format!("/_vercel/image?url={}&w={w}&q={q}", encode_uri_component(src)),
        "netlify" => format!("/.netlify/images?url={}&w={w}&q={q}", encode_uri_component(src)),
        "cloudflare" => {
            let mut path = format!("/cdn-cgi/image/width={w},quality={q},format=auto/");
            for c in src.trim_start_matches('/').chars() {
                if c <= ' ' || c == ',' {
                    path.push_str(&format!("%{:02X}", c as u32));
                } else {
                    path.push(c);
                }
            }
            path
        }
        template => template.replace("{src}", src).replace("{w}", &w).replace("{q}", &q),
    }
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn is_undefined(v: &Value) -> bool {
    matches!(v, Value::Undefined)
}

/// `a ?? b`.
fn or(a: Value, b: Value) -> Value {
    if a.is_nullish() { b } else { a }
}

type Files = Vec<(f64, String)>;

fn candidates(src: &Value, loader: &str, o: &Value) -> Vec<(String, Files)> {
    if let Value::String(s) = src {
        if loader == "none" {
            return Vec::new();
        }
        let q = o.get("quality").to_number();
        let files =
            o.get("widths").items().iter().map(|w| (w.to_number(), loader_url(loader, s, w.to_number(), q))).collect();
        return vec![(String::new(), files)];
    }
    src.get("files")
        .entries()
        .into_iter()
        .map(|(format, files)| {
            let mut list: Files = files
                .entries()
                .into_iter()
                .map(|(w, url)| (crate::js::string_to_number(&w), url.to_js_string()))
                .collect();
            list.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            (format, list)
        })
        .collect()
}

/// The HTML of one `<Image>` (`renderImage`). `auto`: the document's automatic priority choice,
/// cleared when this image takes it or has `priority`.
pub fn render_html(props: &Value, options: &Value, auto: Option<&mut bool>) -> String {
    let given = props.get("src");
    let src = match &given {
        Value::String(s) => {
            let p = options.get("public").get(s);
            if p.truthy() { p } else { given.clone() }
        }
        _ => given.clone(),
    };
    let is_str = matches!(src, Value::String(_));
    let pw = props.get("width");
    let ph = props.get("height");
    let mut width = (!is_undefined(&pw)).then(|| pw.clone());
    let mut height = (!is_undefined(&ph)).then(|| ph.clone());
    if !is_str {
        let (sw, sh) = (src.get("width").to_number(), src.get("height").to_number());
        if sw > 0.0 && sh > 0.0 {
            match (&width, &height) {
                (None, None) => {
                    width = Some(src.get("width"));
                    height = Some(src.get("height"));
                }
                (Some(w), None) => height = Some(Value::Number(round(w.to_number() * sh / sw))),
                (None, Some(h)) => width = Some(Value::Number(round(h.to_number() * sw / sh))),
                _ => {}
            }
        }
    }
    let loading = props.get("loading");
    let fetchpriority = props.get("fetchpriority");
    let mut high = matches!(props.get("priority"), Value::Bool(true)) || fetchpriority.as_str() == Some("high");
    if high {
        if let Some(a) = auto {
            *a = false;
        }
    } else if let Some(a) = auto
        && *a
        && options.get("autoPriority").truthy()
        && is_undefined(&loading)
        && is_undefined(&fetchpriority)
        && width.as_ref().is_some_and(|w| w.to_number() >= options.get("priorityMinWidth").to_number())
    {
        high = true;
        *a = false;
    }
    let lazy = !high && loading.as_str() != Some("eager");
    let fallback = if is_str { String::new() } else { src.get("format").to_js_string() };
    let loader = or(props.get("loader"), options.get("loader")).to_js_string();
    let sets = candidates(&src, &loader, options);
    let by_size = !is_undefined(&props.get("sizes")) || is_undefined(&pw);
    let sizes = by_size.then(|| {
        let s = or(props.get("sizes"), options.get("sizes")).to_js_string();
        if lazy && options.get("sizesAuto").truthy() { format!("auto, {s}") } else { s }
    });
    let densities = options.get("densities");
    let srcset = |files: &Files| -> (String, String) {
        let last = files.last().map(|f| f.1.clone()).unwrap_or_default();
        if by_size {
            let set = files.iter().map(|(w, url)| format!("{url} {}w", number_to_string(*w))).collect::<Vec<_>>();
            return (set.join(", "), last);
        }
        let display = width.as_ref().map(Value::to_number).unwrap_or(f64::NAN);
        let mut picked: Vec<String> = Vec::new();
        let mut parts = Vec::new();
        for d in densities.items() {
            let d = d.to_number();
            let want = display * d;
            let url = files.iter().find(|(w, _)| *w >= want).map(|f| f.1.clone()).unwrap_or_else(|| last.clone());
            if picked.contains(&url) {
                continue;
            }
            parts.push(format!("{url} {}x", number_to_string(d)));
            picked.push(url);
        }
        (parts.join(", "), picked.first().cloned().unwrap_or_default())
    };

    let mut img: Vec<(&str, String)> =
        vec![("src", if is_str { src.to_js_string() } else { src.get("src").to_js_string() })];
    let mut sources = String::new();
    for (format, files) in &sets {
        if files.is_empty() {
            continue;
        }
        let (set, first) = srcset(files);
        if *format == fallback || format.is_empty() {
            img[0].1 = first;
            img.push(("srcset", set));
            if let Some(s) = &sizes {
                img.push(("sizes", s.clone()));
            }
        } else {
            sources.push_str(&format!(
                "<source type=\"{}\" srcset=\"{}\"",
                escape(&format!("image/{format}")),
                escape(&set)
            ));
            if let Some(s) = &sizes {
                sources.push_str(&format!(" sizes=\"{}\"", escape(s)));
            }
            sources.push('>');
        }
    }
    if let Some(w) = &width {
        img.push(("width", w.to_js_string()));
    }
    if let Some(h) = &height {
        img.push(("height", h.to_js_string()));
    }
    img.push(("alt", or(props.get("alt"), Value::str("")).to_js_string()));
    for key in ["id", "class", "style"] {
        let v = props.get(key);
        if !is_undefined(&v) {
            img.push((key, v.to_js_string()));
        }
    }
    if high {
        img.push(("fetchpriority", "high".into()));
    } else if lazy {
        img.push(("loading", "lazy".into()));
        img.push(("decoding", "async".into()));
    } else {
        img.push(("loading", "eager".into()));
    }
    if !high && fetchpriority.as_str() == Some("low") {
        img.push(("fetchpriority", "low".into()));
    }
    let mut tag = String::from("<img");
    for (name, value) in &img {
        tag.push_str(&format!(" {name}=\"{}\"", escape(value)));
    }
    tag.push('>');
    if sources.is_empty() { tag } else { format!("<picture>{sources}{tag}</picture>") }
}
