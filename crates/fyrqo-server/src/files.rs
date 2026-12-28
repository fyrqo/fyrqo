//! Static files, with the same rules as `@fyrqo/serve`: pretty URLs, hashed assets cached
//! forever, ETag / Last-Modified with 304, ranges with 206/416, no traversal or dotfiles.

mod kept;

pub(crate) use kept::Kept;

use crate::options::StaticOptions;
use bytes::Bytes;
use futures_util::StreamExt;
use fyrqo::defaults as d;
use fyrqo::paths::PageFile;
use fyrqo::{Body, Response};
use http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

fn media_type(ext: &str) -> &'static str {
    match ext {
        ".html" | ".htm" => "text/html; charset=utf-8",
        ".js" | ".mjs" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" | ".map" => "application/json",
        ".webmanifest" => "application/manifest+json",
        ".xml" => "application/xml",
        ".txt" => "text/plain; charset=utf-8",
        ".md" => "text/markdown; charset=utf-8",
        ".csv" => "text/csv; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".avif" => "image/avif",
        ".ico" => "image/x-icon",
        ".woff" => "font/woff",
        ".woff2" => "font/woff2",
        ".ttf" => "font/ttf",
        ".otf" => "font/otf",
        ".wasm" => "application/wasm",
        ".pdf" => "application/pdf",
        ".zip" => "application/zip",
        ".mp4" => "video/mp4",
        ".webm" => "video/webm",
        ".mp3" => "audio/mpeg",
        ".ogg" => "audio/ogg",
        ".wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

/// The ending of a file's name, with its dot, in lower case: `.txt`.
fn extension(path: &str) -> String {
    ending(path).to_ascii_lowercase()
}

/// The same as it is written, or nothing.
fn ending(path: &str) -> &str {
    let name = path.rfind('/').map_or(path, |i| &path[i + 1..]);
    name.rfind('.').map_or("", |i| &name[i..])
}

use fyrqo::download::parse_http_date;
pub use fyrqo::download::{file_etag, http_date, if_range_holds, parse_range};

/// A whole file of the `static` folder, on its answer: what the compressor keeps one copy of (`compress.rs`).
#[derive(Clone, Debug)]
#[cfg_attr(not(feature = "compression"), allow(dead_code))]
pub(crate) struct WholeFile {
    pub path: PathBuf,
    pub size: u64,
    /// When it last changed, in milliseconds: with the size, its version.
    pub mtime: u64,
    /// Under `immutablePrefix`: its name changes with its content.
    pub hashed: bool,
}

#[cfg(feature = "compression")]
impl WholeFile {
    /// Its bytes, or `None` when the disk has another version by now.
    pub fn read(&self) -> Option<Vec<u8>> {
        let mut file = std::fs::File::open(&self.path).ok()?;
        let meta = file.metadata().ok()?;
        let mut raw = Vec::new();
        std::io::Read::read_to_end(&mut file, &mut raw).ok()?;
        (meta.len() == self.size && mtime(&meta) == self.mtime && raw.len() as u64 == self.size).then_some(raw)
    }
}

/// When a file last changed, in milliseconds since the epoch.
fn mtime(meta: &std::fs::Metadata) -> u64 {
    let since = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    since.map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(0))
}

/// Whether a name on the way begins with a dot. `/.well-known/` is for what everybody may ask for (RFC 8615).
fn hidden(path: &str) -> bool {
    path.strip_prefix("/.well-known").filter(|rest| rest.starts_with('/')).unwrap_or(path).contains("/.")
}

/// The route path of a prerendered page's file: `/about.html` → `/about`, `/blog/index.html` → `/blog`.
fn page_path(file: &str, index: Option<&str>) -> String {
    let path = match index {
        Some(i) if file.ends_with(&format!("/{i}")) => &file[..file.len() - i.len()],
        _ => file,
    };
    let path = path.strip_suffix(".html").unwrap_or(path);
    let path = if path.len() > 1 { path.strip_suffix('/').unwrap_or(path) } else { path };
    if path.is_empty() { "/".to_string() } else { path.to_string() }
}

/// The names a folder held when the server started. The address of a page or of an endpoint has no ending and is seldom
/// a file's: this tells so without asking the disk at each request.
#[derive(Default)]
pub(crate) struct Names {
    names: HashMap<String, Name>,
    /// Where a name may come later (the challenge of a certificate), and folders that this does not look into: a link,
    /// and one that cannot be read.
    open: Vec<String>,
}

/// What a name is.
#[derive(Clone, Copy, Default)]
struct Name {
    /// A file's.
    file: bool,
    /// A page's without its ending: `/about` for `/about.html`.
    page: bool,
}

impl Names {
    /// What the folder of these options holds now.
    pub(crate) fn of(options: Option<&StaticOptions>) -> Names {
        options.and_then(|options| options.dir.as_ref()).map(|dir| Names::read(dir.as_ref())).unwrap_or_default()
    }

    fn read(dir: &Path) -> Names {
        let mut all = Names { open: vec!["/.well-known/".into()], ..Names::default() };
        all.walk(dir, "/");
        all
    }

    fn walk(&mut self, dir: &Path, folder: &str) {
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) => {
                if e.kind() != std::io::ErrorKind::NotFound {
                    self.open.push(folder.into());
                }
                return;
            }
        };
        for entry in entries.flatten() {
            let name = format!("{folder}{}", entry.file_name().to_string_lossy());
            let kind = entry.file_type();
            if kind.as_ref().is_ok_and(std::fs::FileType::is_dir) {
                self.walk(&entry.path(), &format!("{name}/"));
                continue;
            }
            if !kind.is_ok_and(|kind| kind.is_file()) {
                self.open.push(format!("{name}/"));
            }
            if let Some(page) = name.strip_suffix(".html") {
                self.names.entry(page.to_string()).or_default().page = true;
            }
            self.names.entry(name).or_default().file = true;
        }
    }

    /// Whether the folder can hold a file for this address: one of its name, or its page.
    fn answers(&self, address: &str) -> bool {
        self.names.contains_key(address) || self.comes(address)
    }

    /// Whether the folder can hold a file of this name (`/about.html`).
    fn has(&self, name: &str) -> bool {
        self.names.get(name).is_some_and(|known| known.file) || self.comes(name)
    }

    /// Whether a name like this may come later.
    fn comes(&self, name: &str) -> bool {
        self.open.iter().any(|folder| name.starts_with(folder))
    }
}

/// A file on disk.
struct Found {
    path: PathBuf,
    size: u64,
    /// When it was written, in milliseconds.
    mtime: u64,
    /// The file itself, whose size and date these are: another one that takes its name later changes nothing here.
    open: Option<std::fs::File>,
    /// All of it, when that was asked for and it is small.
    bytes: Option<Bytes>,
    /// Which one these bytes are of.
    version: Option<kept::Version>,
}

/// What a request needs of a file.
#[derive(Clone, Copy, PartialEq)]
enum Want {
    /// Its size and date.
    Look,
    /// A part of it.
    Part,
    /// All of it.
    Whole,
}

/// The file at `path`, if there is one, with what is wanted of it. All in one go on a thread that may wait for the disk:
/// the way there and back costs more than what is done there.
async fn find(path: PathBuf, want: Want) -> Option<Found> {
    let look = move || {
        // First what it is: to open a pipe can wait for ever.
        let mut meta = std::fs::metadata(&path).ok().filter(std::fs::Metadata::is_file)?;
        let mut open = None;
        let mut bytes = None;
        if want != Want::Look {
            let mut file = std::fs::File::open(&path).ok()?;
            meta = file.metadata().ok().filter(std::fs::Metadata::is_file)?;
            if want == Want::Whole && (1..=d::STATIC_AT_ONCE_BYTES).contains(&meta.len()) {
                let mut all = vec![0; usize::try_from(meta.len()).ok()?];
                bytes = std::io::Read::read_exact(&mut file, &mut all).is_ok().then(|| all.into());
            }
            if bytes.is_none() {
                std::io::Seek::rewind(&mut file).ok()?;
                open = Some(file);
            }
        }
        let version = bytes.as_ref().and_then(|_| kept::Version::of(&meta));
        Some(Found { path, size: meta.len(), mtime: mtime(&meta), open, bytes, version })
    };
    tokio::task::spawn_blocking(look).await.ok()?
}

/// Whether a request is for all of a file. Who has a copy, or asks for a part, seldom gets the whole.
pub(crate) fn wants_whole(method: &Method, headers: &HeaderMap) -> bool {
    use http::header::{IF_MODIFIED_SINCE, IF_NONE_MATCH, RANGE};
    method == Method::GET && ![RANGE, IF_NONE_MATCH, IF_MODIFIED_SINCE].iter().any(|name| headers.contains_key(name))
}

/// Serves a file for this request, or `None` for the app to handle. `path` is the request's, still encoded; `search`
/// its query string (`?a=1`, or empty).
pub async fn serve_static(
    method: &Method,
    path: &str,
    search: &str,
    headers: &HeaderMap,
    options: &StaticOptions,
    served: &(dyn Fn(&str) -> bool + Sync),
) -> Option<Response> {
    let page = |address: &str| served(address).then(|| PageFile { path: address.to_string(), ..PageFile::default() });
    serve_file(method, path, search, headers, (options, None), &page).await
}

/// `server.static.index`: the file that answers for its folder, unless that is off.
fn index_file(options: &StaticOptions) -> Option<String> {
    match &options.index {
        Some(fyrqo::spec::Toggle::Off) => None,
        Some(fyrqo::spec::Toggle::On(name)) => Some(name.clone()),
        None => Some(d::INDEX_FILE.to_string()),
    }
}

/// The files that may answer a request.
struct Candidates<'a> {
    /// Their names from the folder on, the best first.
    names: Vec<String>,
    /// The address as the app reads it, where the request escapes some of it.
    address: Option<String>,
    index: Option<String>,
    /// A page is found by its address without `.html`.
    pretty: bool,
    /// A page asked for here is at the address with a slash.
    add_slash: bool,
    /// The names the folder held, when they can tell of this request.
    held: Option<&'a Names>,
}

/// The files that may answer `method path`; `None` for most requests, which are none of the folder's.
fn candidates<'a>(
    method: &Method,
    path: &str,
    options: &StaticOptions,
    held: Option<&'a Names>,
) -> Option<Candidates<'a>> {
    if method != Method::GET && method != Method::HEAD {
        return None;
    }
    let mut pathname = if path.contains('%') {
        Cow::Owned(fyrqo::router::decode_uri_component(path).ok()?)
    } else {
        Cow::Borrowed(path)
    };
    if pathname.contains("//") || pathname.contains('\0') || pathname.contains('\\') {
        return None;
    }
    // `app.trailingSlash`: a slash the app redirects goes to it; `always` and `ignore` find `/about/`'s page by
    // `/about`, and `always` sends a page asked for without its slash to the URL with it.
    let mode = fyrqo::paths::slash_mode(options.trailing_slash);
    let slash = fyrqo::paths::trailing_slash(&pathname, mode);
    let slashed = match &slash {
        Some(fyrqo::paths::Slash::Redirect(_)) if pathname.ends_with('/') => return None,
        Some(fyrqo::paths::Slash::Path(p)) => {
            pathname = Cow::Owned(p.clone());
            true
        }
        _ => false,
    };
    let add_slash = matches!(slash, Some(fyrqo::paths::Slash::Redirect(_)));
    if !options.dotfiles.unwrap_or(d::STATIC_DOTFILES) && hidden(&pathname) {
        return None;
    }
    // A name with an ending is a file's: the disk says whether it is there now.
    let ending = !self::ending(&pathname).is_empty();
    let held = held.filter(|_| !ending);
    // Most requests are none of the folder's: they end here, with nothing made for them.
    if pathname != "/" && !path.contains('%') && held.is_some_and(|names| !names.answers(&pathname)) {
        return None;
    }
    let index = index_file(options);
    let pretty = !ending && options.html_extension.unwrap_or(d::STATIC_HTML_EXTENSION);
    let mut names: Vec<String> = match (pathname.as_ref(), pretty, slashed) {
        ("/", ..) => index.iter().map(|i| format!("/{i}")).collect(),
        (_, false, true) => Vec::new(),
        (_, false, false) => vec![pathname.to_string()],
        (_, true, true) => vec![format!("{pathname}.html")],
        (_, true, false) => vec![format!("{pathname}.html"), pathname.to_string()],
    };
    // The address as the app reads it. The build keeps some characters escaped in a file name (`/a%3Ab` →
    // `a%3Ab.html`): that file comes before one with the character itself.
    let address = path.contains('%').then(|| fyrqo::paths::canonical_path(path, mode));
    if let Some(address) = &address {
        for ending in [(!slashed).then_some(false), pretty.then_some(true)].into_iter().flatten() {
            let built = format!("/{}", fyrqo::router::file_for(address, ending));
            if !names.contains(&built) {
                names.insert(0, built);
            }
        }
    }
    Some(Candidates { names, address, index, pretty, add_slash, held })
}

/// Whether a file may be the answer at `path`.
pub(crate) fn may_answer(path: &str, options: &StaticOptions, names: &Names) -> bool {
    let found = candidates(&Method::GET, path, options, Some(names));
    found.is_some_and(|found| found.held.is_none() || found.names.iter().any(|name| names.has(name)))
}

/// [`serve_static`], where `page` is what the app knows of the prerendered page at an address (`Fetch::page`), with the
/// names of the folder: without them, the disk is asked for each.
pub(crate) async fn serve_file(
    method: &Method,
    path: &str,
    search: &str,
    headers: &HeaderMap,
    (options, held): (&StaticOptions, Option<&Names>),
    page: &(dyn Fn(&str) -> Option<PageFile> + Sync),
) -> Option<Response> {
    let candidates = candidates(method, path, options, held)?;
    // In a box of its own: every request would carry the room for it.
    Box::pin(first_of(candidates, method, (path, search), headers, options, page)).await
}

/// The answer with the first of these files that is there.
async fn first_of(
    Candidates { names: candidates, address, index, pretty, add_slash, held }: Candidates<'_>,
    method: &Method,
    (path, search): (&str, &str),
    headers: &HeaderMap,
    options: &StaticOptions,
    page: &(dyn Fn(&str) -> Option<PageFile> + Sync),
) -> Option<Response> {
    let asked = address.as_deref().map(|address| page_path(address, index.as_deref()));
    let root = PathBuf::from(options.dir.as_deref().filter(|d| !d.is_empty())?);
    let want = if wants_whole(method, headers) {
        Want::Whole
    } else if method != Method::GET
        || ["if-none-match", "if-modified-since"].iter().any(|name| headers.contains_key(*name))
    {
        // Who has a copy seldom gets the file: its date is enough.
        Want::Look
    } else {
        Want::Part
    };
    for (at, candidate) in candidates.into_iter().enumerate() {
        if held.is_some_and(|names| !names.has(&candidate)) {
            continue;
        }
        let rel = Path::new(candidate.trim_start_matches('/'));
        if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
            return None;
        }
        // Its parts, not its text: `a/./b` is `a/b`.
        let Some(mut file) = find(root.join(rel.components().collect::<PathBuf>()), want).await else { continue };
        // A prerendered endpoint's file, whatever it is called: a route, with the headers of its answer.
        let endpoint = options.endpoints.as_ref().and_then(|all| all.get(&candidate));
        let is_page = endpoint.is_none() && candidate.ends_with(".html");
        let name = if is_page { page_path(&candidate, index.as_deref()) } else { candidate };
        let own = address.as_ref().map(|_| fyrqo::paths::built_address(&name));
        // A prerendered page is a route: one the deployment's lists leave out is not served (the app answers 404),
        // however its address is spelled.
        let known = if is_page || pretty || endpoint.is_some() {
            let own = own.as_deref().unwrap_or(&name);
            if asked.as_deref().is_some_and(|asked| asked != own && page(asked).is_none()) {
                return None;
            }
            Some(page(own)?)
        } else {
            None
        };
        // `always`: a page asked for without its slash goes to the URL with it (files stay where they are), the path
        // as the request wrote it (still encoded).
        if add_slash && is_page {
            return Some(with_slash(path, search));
        }
        // A page's file in the reader's language, beside its own (`about.es.html`). One the build did not write is the
        // app's to render.
        let (locale, vary, no_store) = match &known {
            Some(page) if is_page => (page.locale.as_deref(), page.vary.as_slice(), page.no_store),
            _ => (None, &[][..], false),
        };
        if let Some(locale) = locale {
            file = find(file.path.with_extension(format!("{locale}.html")), want).await?;
        }
        // A header rule names a file as it is called, by its address, or by its page's path.
        let mut names = vec![name.as_str()];
        names.extend(own.as_deref().filter(|own| *own != name));
        names.extend(known.as_ref().map(|page| page.path.as_str()).filter(|path| *path != name));
        // A plain file, before which no other could come: the same for everybody who asks for it.
        let keep = file.version.filter(|_| at == 0 && known.is_none()).map(kept::Keep);
        let mut response = respond(method, file, Said { locale, endpoint }, &names, headers, options).await?;
        if let Some(keep) = keep {
            response.extensions_mut().insert(keep);
        }
        for field in vary {
            response.headers_mut().append(http::header::VARY, HeaderValue::from_static(field));
        }
        if no_store {
            response.headers_mut().insert(http::header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
        }
        return Some(response);
    }
    None
}

/// Leads to `path` with a slash at its end.
fn with_slash(path: &str, search: &str) -> Response {
    let mut r = http::Response::new(Body::Empty);
    *r.status_mut() = StatusCode::PERMANENT_REDIRECT;
    let to = format!("{}/{search}", fyrqo::url::local_path(path));
    if let Ok(v) = HeaderValue::from_str(&to) {
        r.headers_mut().insert(http::header::LOCATION, v);
    }
    r
}

/// What is known of a file besides itself: the reader's language it is in, and the headers of the answer of a
/// prerendered endpoint.
#[derive(Clone, Copy)]
struct Said<'a> {
    locale: Option<&'a str>,
    endpoint: Option<&'a HashMap<String, String>>,
}

/// Adds the headers that a prerendered endpoint's answer had. What is left of our own, a header rule may replace.
fn said_headers(h: &mut HeaderMap, endpoint: Option<&HashMap<String, String>>) -> &'static [&'static str] {
    let mut defaults = &["cache-control"][..];
    for (name, value) in endpoint.into_iter().flatten() {
        if let (Ok(name), Ok(value)) = (HeaderName::try_from(name), HeaderValue::from_str(value)) {
            if name == http::header::CACHE_CONTROL {
                defaults = &[];
            }
            h.insert(name, value);
        }
    }
    defaults
}

async fn respond(
    method: &Method,
    file: Found,
    Said { locale, endpoint }: Said<'_>,
    names: &[&str],
    req: &HeaderMap,
    o: &StaticOptions,
) -> Option<Response> {
    let Found { path, size, mtime, open, bytes, .. } = file;
    let ext = extension(&path.to_string_lossy());
    let prefix = o.immutable_prefix.as_deref().unwrap_or(d::ASSETS_PREFIX);
    // Each validator can be turned off (`server.static.etag`, `lastModified`): then its header is not sent and its
    // request header is not answered.
    let tag = o.etag.unwrap_or(d::STATIC_ETAG).then(|| file_etag(size, mtime));
    // One address, a file per language: two of them can have the same size and date.
    let tag = tag.map(|tag| match locale {
        Some(locale) => format!("{}-{locale}\"", tag.trim_end_matches('"')),
        None => tag,
    });
    let dated = o.last_modified.unwrap_or(d::STATIC_LAST_MODIFIED);
    let mut h = HeaderMap::new();
    let set = |h: &mut HeaderMap, k: &'static str, v: &str| {
        if let Ok(v) = HeaderValue::from_str(v) {
            h.insert(k, v);
        }
    };
    set(&mut h, "content-type", o.types.get(&ext).map_or(media_type(&ext), String::as_str));
    let hashed = names.first().is_some_and(|name| name.starts_with(prefix));
    let cc = if hashed {
        o.immutable_cache_control.as_deref().unwrap_or(d::CACHE_IMMUTABLE)
    } else {
        o.cache_control.as_deref().unwrap_or(d::CACHE_REVALIDATE)
    };
    set(&mut h, "cache-control", cc);
    if let Some(tag) = &tag {
        set(&mut h, "etag", tag);
    }
    if dated {
        set(&mut h, "last-modified", &http_date(mtime / 1000));
    }
    let defaults = said_headers(&mut h, endpoint);
    // `security` and `headers` from the config; the cache-control above is a default they may replace.
    if let Some(rules) = &o.headers {
        fyrqo::headers::apply_file_rules(&mut h, names, rules, defaults);
    }
    let get = |k: &str| req.get(k).and_then(|v| v.to_str().ok());
    let inm = tag.as_deref().and_then(|t| get("if-none-match").map(|inm| (inm, t)));
    let unchanged = match (inm, get("if-modified-since").filter(|_| dated)) {
        (Some((inm, tag)), _) => fyrqo::http_rules::none_match(Some(inm), tag),
        (None, Some(ims)) => parse_http_date(ims).is_some_and(|since| mtime / 1000 <= since),
        _ => false,
    };
    let build = |status: u16, body: Body, h: HeaderMap| {
        let mut r = http::Response::new(body);
        *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
        *r.headers_mut() = h;
        r
    };
    if unchanged {
        return Some(build(304, Body::Empty, h));
    }
    let ranges = o.ranges.unwrap_or(d::STATIC_RANGES);
    if ranges {
        set(&mut h, "accept-ranges", "bytes");
    }
    // Ranges are for GET only (RFC 9110 §14.2): HEAD describes the whole file.
    let range_header = if ranges && method == Method::GET { get("range") } else { None };
    // If-Range: only honour the range when the client's copy is this version.
    let if_range = get("if-range");
    // Against the validators that are on: one that is off never holds, so the whole file is sent.
    let holds = |ir: &str| {
        let v = ir.trim_start();
        if v.starts_with("W/") || v.starts_with('"') {
            tag.as_deref().is_some_and(|t| if_range_holds(ir, t, mtime))
        } else {
            dated && if_range_holds(ir, "", mtime)
        }
    };
    let range = match range_header {
        Some(r) if if_range.is_none_or(holds) => parse_range(r, size),
        _ => Ok(None),
    };
    let Ok(range) = range else {
        set(&mut h, "content-range", &format!("bytes */{size}"));
        return Some(build(416, Body::Empty, h));
    };
    let (start, end) = range.unwrap_or((0, size.saturating_sub(1)));
    let len = if size == 0 { 0 } else { end - start + 1 };
    set(&mut h, "content-length", &len.to_string());
    if range.is_some() {
        set(&mut h, "content-range", &format!("bytes {start}-{end}/{size}"));
    }
    let status = if range.is_some() { 206 } else { 200 };
    if method == Method::HEAD || len == 0 {
        return Some(build(status, Body::Empty, h));
    }
    let body = match bytes.filter(|bytes| bytes.len() as u64 == len) {
        Some(bytes) => Body::Full(bytes),
        None => {
            let now = Found { path: path.clone(), size, mtime, open, bytes: None, version: None };
            let open = match opened(now).await? {
                Ok(open) => open,
                Err(other) => return Box::pin(respond(method, other, Said { locale, endpoint }, names, req, o)).await,
            };
            file_body(open, start, len).await
        }
    };
    let mut r = build(status, body, h);
    if range.is_none() {
        r.extensions_mut().insert(WholeFile { path, size, mtime, hashed });
    }
    Some(r)
}

/// The file itself, or another one that has got its name since the look: what that one is, its own size and date say.
async fn opened(file: Found) -> Option<Result<std::fs::File, Found>> {
    if let Some(open) = file.open {
        return Some(Ok(open));
    }
    let now = find(file.path, Want::Part).await?;
    if (now.size, now.mtime) == (file.size, file.mtime) { now.open.map(Ok) } else { Some(Err(now)) }
}

/// `len` bytes of a file from `start`.
async fn file_body(file: std::fs::File, start: u64, len: u64) -> Body {
    let mut file = tokio::fs::File::from_std(file);
    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return Body::Empty;
    }
    if len <= d::STATIC_AT_ONCE_BYTES {
        let mut buf = vec![0; usize::try_from(len).unwrap_or(0)];
        return match file.read_exact(&mut buf).await {
            Ok(_) => Body::Full(Bytes::from(buf)),
            Err(_) => Body::Empty,
        };
    }
    let stream =
        tokio_util::io::ReaderStream::new(file.take(len)).map(|r| r.map_err(|e| Box::new(e) as fyrqo::body::BoxError));
    Body::stream(stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn if_range_compares_strongly_or_by_exact_date() {
        let tag = file_etag(10, 1_700_000_000_123);
        assert!(!if_range_holds(&tag, &tag, 1_700_000_000_123));
        assert!(!if_range_holds("\"abc\"", &tag, 1_700_000_000_123));
        assert!(if_range_holds("\"abc\"", "\"abc\"", 0));
        let lm = http_date(1_700_000_000);
        assert!(if_range_holds(&lm, &tag, 1_700_000_000_123));
        assert!(!if_range_holds(&http_date(1_699_999_999), &tag, 1_700_000_000_123));
        assert!(!if_range_holds("yesterday", &tag, 1_700_000_000_123));
    }

    #[tokio::test]
    async fn a_small_file_comes_with_its_bytes_when_they_are_asked_for() {
        let dir = std::env::temp_dir().join(format!("fyrqo-files-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, size: usize| {
            std::fs::write(dir.join(name), vec![b'x'; size]).unwrap();
            dir.join(name)
        };
        let found = async |path: PathBuf, want| find(path, want).await.map(|f| (f.size, f.bytes.map(|b| b.len())));
        assert_eq!(found(file("small", 3), Want::Whole).await, Some((3, Some(3))));
        assert_eq!(found(file("small", 3), Want::Part).await, Some((3, None)));
        assert_eq!(found(file("empty", 0), Want::Whole).await, Some((0, None)));
        assert_eq!(found(file("large", 70_000), Want::Whole).await, Some((70_000, None)));
        assert_eq!(found(dir.clone(), Want::Whole).await, None, "a folder");
        assert_eq!(found(dir.join("none"), Want::Whole).await, None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// `packages/fyrqo/test/serve/replaced-files.test.ts` has the same for the other runtimes.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_file_replaced_all_the_time_comes_in_one_piece() {
        const FIRST: u64 = 1_600_000_000;
        // The version `v` of a file has a size, a date and a letter of its own.
        let content = |v: u64, size: usize| vec![b'a' + (v % 26) as u8; size + (v % 100) as usize];
        let dir = std::env::temp_dir().join(format!("fyrqo-replaced-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for (name, size) in [("small.bin", 10), ("large.bin", 300_000)] {
            let write = {
                let dir = dir.clone();
                move |v: u64| {
                    let next = dir.join("next");
                    std::fs::write(&next, content(v, size)).unwrap();
                    let date = UNIX_EPOCH + std::time::Duration::from_secs(FIRST + v);
                    std::fs::File::options().write(true).open(&next).unwrap().set_modified(date).unwrap();
                    std::fs::rename(&next, dir.join(name)).unwrap();
                }
            };
            write(0);
            let ends = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let options = StaticOptions { dir: Some(dir.to_string_lossy().into_owned()), ..Default::default() };
            let asks = [("", ""), ("range", "bytes=3-8"), ("if-none-match", "\"none\""), ("accept", "a")];
            let counts = Arc::new(asks.map(|_| std::sync::atomic::AtomicUsize::new(0)));
            let mut nth = 0..asks.len();
            let asks = asks.map(|(key, value)| {
                let (ends, options) = (Arc::clone(&ends), options.clone());
                let (counts, nth) = (Arc::clone(&counts), nth.next().unwrap());
                let mut headers = HeaderMap::new();
                if !key.is_empty() {
                    headers.insert(key, HeaderValue::from_static(value));
                }
                tokio::spawn(async move {
                    let (mut answers, mut wrong) = (0, Vec::new());
                    while !ends.load(std::sync::atomic::Ordering::Relaxed) {
                        let path = format!("/{name}");
                        let r = serve_static(&Method::GET, &path, "", &headers, &options, &|_| true).await.unwrap();
                        let said = r.headers().clone();
                        let of = |k: &str| said.get(k).map(|v| v.to_str().unwrap().to_string());
                        let v = parse_http_date(&of("last-modified").unwrap()).unwrap() - FIRST;
                        let whole = content(v, size);
                        let wants = if r.status() == 206 { &whole[3..9] } else { &whole[..] };
                        let (length, range) = (of("content-length"), of("content-range"));
                        let bytes = r.into_body().bytes(None).await.unwrap();
                        answers += 1;
                        counts[nth].store(answers, std::sync::atomic::Ordering::Relaxed);
                        if bytes != wants
                            || length != Some(wants.len().to_string())
                            || range.is_some_and(|range| range != format!("bytes 3-8/{}", whole.len()))
                        {
                            wrong.push(format!("{v}: {} of {:?}", bytes.len(), bytes.first()));
                        }
                    }
                    (answers, wrong)
                })
            });
            tokio::task::spawn_blocking(move || {
                // A slow machine gets the time it needs until each of them has seen enough.
                let enough = || counts.iter().all(|n| n.load(std::sync::atomic::Ordering::Relaxed) > 100);
                let since = std::time::Instant::now();
                let mut v = 1;
                while v <= 1200 || !enough() && since.elapsed().as_secs() < 60 {
                    write(v);
                    v += 1;
                    std::thread::sleep(std::time::Duration::from_millis(1));
                }
            })
            .await
            .unwrap();
            ends.store(true, std::sync::atomic::Ordering::Relaxed);
            for ask in asks {
                let (answers, wrong) = ask.await.unwrap();
                assert!(answers > 100, "{name}: {answers} answers");
                assert!(wrong.is_empty(), "{name}: {} of {answers}, such as {:?}", wrong.len(), wrong.first());
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn helpers_match_the_ts_server() {
        assert_eq!(file_etag(10, 1000), "W/\"a-rs\"");
        assert_eq!(parse_range("bytes=-0", 10), Err(()));
        assert_eq!(parse_range("bytes=-1", 0), Err(()));
        assert_eq!(parse_range("bytes=5-2", 10), Err(()));
        assert_eq!(parse_range("bytes=-", 10), Ok(None));
        assert_eq!(parse_range("items=0-1", 10), Ok(None));
        assert_eq!(parse_range("bytes=-20", 10), Ok(Some((0, 9))));
        assert_eq!(parse_range("bytes=2-5", 10), Ok(Some((2, 5))));
        assert_eq!(parse_range("bytes=0-1,4-5", 10), Ok(None));
        // Past u64: past any file, clamped as in TS (it was a 416).
        assert_eq!(parse_range("bytes=2-99999999999999999999999", 10), Ok(Some((2, 9))));
        assert_eq!(parse_range("bytes=-99999999999999999999999", 10), Ok(Some((0, 9))));
        assert_eq!(parse_range("bytes=99999999999999999999999-", 10), Err(()));
        assert_eq!(http_date(1_767_225_600), "Thu, 01 Jan 2026 00:00:00 GMT");
        assert_eq!(parse_http_date("Thu, 01 Jan 2026 00:00:00 GMT"), Some(1_767_225_600));
        // Out of range parts are not a date (they overflowed in debug builds).
        assert_eq!(parse_http_date("Thu, 99999999999999999 Jan 2026 00:00:00 GMT"), None);
        assert_eq!(parse_http_date("Thu, 01 Jan 2026 99999999999999999:00:00 GMT"), None);
        assert_eq!(parse_http_date("Thu, 01 Jan 9223372036854775807 00:00:00 GMT"), None);
    }
}
