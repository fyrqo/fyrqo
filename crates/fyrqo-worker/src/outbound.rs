//! `fetch` in compiled TS on Workers (RFC 0025): `worker::Fetch`, Cloudflare's own client (its connections, HTTP/2
//! and TLS), so the Worker carries no TLS crate. Redirects stay manual and `fyrqo::fetch` follows them, as on every
//! host; Workers decode compressed bodies themselves. Cloudflare caps a Worker's open connections itself, so
//! `server.fetch.connectionsPerHost` and the pool settings don't apply here.

use crate::wire::latin1;
use bytes::Bytes;
use futures_util::StreamExt;
use fyrqo::BoxFuture;
use fyrqo::fetch::{BodyError, Exchange, Request};
use worker::web_sys;

/// Aborts the exchange when the call lets go of it: its deadline passed, or the request it serves went away.
struct Abort(Option<worker::AbortController>);

impl Drop for Abort {
    fn drop(&mut self) {
        if let Some(c) = self.0.take() {
            c.abort();
        }
    }
}

fn js(e: worker::wasm_bindgen::JsValue) -> String {
    format!("{e:?}")
}

/// A request on its way.
pub(crate) type Sent = BoxFuture<'static, Result<Exchange, String>>;

/// The same for `fetchPublic`. A Worker has no private network to reach, and no way to choose the address: `fyrqo::fetch`
/// has checked the one in the URL, if there is one.
pub(crate) fn send_public(request: Request) -> Sent {
    Box::pin(send(request))
}

/// Sends one request with `redirect: 'manual'`, any method as written.
pub(crate) async fn send(request: Request) -> Result<Exchange, String> {
    let headers = web_sys::Headers::new().map_err(js)?;
    for (name, value) in &request.headers {
        headers.append(name.as_str(), &latin1(value.as_bytes())).map_err(js)?;
    }
    let init = web_sys::RequestInit::new();
    init.set_method(request.method.as_str());
    init.set_headers(&headers);
    init.set_redirect(web_sys::RequestRedirect::Manual);
    if let Some(body) = &request.body {
        init.set_body(&worker::js_sys::Uint8Array::from(body.as_ref()).into());
    }
    let req = web_sys::Request::new_with_str_and_init(request.url.as_str(), &init).map_err(js)?;
    let controller = worker::AbortController::default();
    let signal = controller.signal();
    let abort = Abort(Some(controller));
    let mut res = worker::Fetch::Request(worker::Request::from(req))
        .send_with_signal(&signal)
        .await
        .map_err(|e| e.to_string())?;
    let status_text = web_sys::Response::from(&res).status_text();
    let mut out = http::HeaderMap::new();
    for (name, value) in res.headers().entries() {
        let bytes: Vec<u8> = value.chars().map(|c| u8::try_from(u32::from(c)).unwrap_or(b'?')).collect();
        if let (Ok(n), Ok(v)) = (http::HeaderName::from_bytes(name.as_bytes()), http::HeaderValue::from_bytes(&bytes)) {
            out.append(n, v);
        }
    }
    let stream = res.stream().ok();
    Ok(Exchange {
        status: res.status_code(),
        status_text,
        headers: out,
        body: Box::new(Body { stream, _abort: abort }),
    })
}

/// The response's stream, read up to the limit; dropping it aborts the exchange.
struct Body {
    stream: Option<worker::ByteStream>,
    _abort: Abort,
}

impl fyrqo::fetch::Body for Body {
    fn read(self: Box<Self>, limit: usize) -> BoxFuture<'static, Result<Bytes, BodyError>> {
        Box::pin(async move {
            let Body { stream, _abort } = *self;
            let Some(mut stream) = stream else { return Ok(Bytes::new()) };
            let mut out = Vec::new();
            while let Some(chunk) = stream.next().await {
                let chunk = chunk.map_err(|e| BodyError::Failed(e.to_string()))?;
                if out.len() + chunk.len() > limit {
                    return Err(BodyError::TooLarge);
                }
                out.extend_from_slice(&chunk);
            }
            Ok(Bytes::from(out))
        })
    }
}
