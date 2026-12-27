//! What the JavaScript gets of a request whose handler it runs. `packages/fyrqo/src/serve/beside-head.ts` reads it, in
//! the same order.

use super::route::to;
use super::values::{Refused, Writer};
use crate::js::{Fault, Object};
use crate::{Body, Ctx, Error, Result, Value};
use std::sync::atomic::Ordering::Relaxed;

/// The bits of the byte after the id.
mod flag {
    /// It answers the request itself, rather than give data.
    pub const ENDPOINT: u8 = 1;
    /// The request has a body that nobody has read.
    pub const BODY: u8 = 2;
    /// Its body was read before: `route()` did, or a hook.
    pub const READ: u8 = 4;
    /// The app writes the data that an endpoint returns (`codecs`).
    pub const CODECS: u8 = 8;
}

/// The first frame of a call of the handler `id`.
///
/// # Errors
/// For a request that does not fit a frame, or a validated input that is no plain data.
pub(super) fn head(id: &str, endpoint: bool, ctx: &Ctx) -> Result<Vec<u8>> {
    let mut out = Writer(Vec::with_capacity(1024), false);
    out.0.push(to::HEAD);
    write(&mut out, id, endpoint, ctx).map_err(|why| {
        let text = match why {
            Refused::Kind(what, path) => {
                let at = if path.is_empty() { path } else { format!(" at {path}") };
                ("TypeError", format!("{what}{at} of the request can't go to JavaScript"))
            }
            Refused::Deep => ("RangeError", "a value of the request is nested too deep".into()),
            Refused::Large => ("RangeError", format!("the request has {}", super::values::too_large())),
        };
        Error::from(Fault::new(text.0, format!("{}: {}", super::name(id), text.1)))
    })?;
    Ok(out.0)
}

fn write(out: &mut Writer, id: &str, endpoint: bool, ctx: &Ctx) -> Result<(), Refused> {
    out.text(id)?;
    let (unread, read) = ctx
        .body
        .lock()
        .map_or((false, false), |body| (body.as_ref().is_some_and(|b| !matches!(b, Body::Empty)), body.is_none()));
    let codecs = ctx.codecs.get().is_some();
    let bits = [(endpoint, flag::ENDPOINT), (unread, flag::BODY), (read, flag::READ), (codecs, flag::CODECS)];
    out.0.push(bits.iter().filter(|(on, _)| *on).map(|(_, bit)| bit).sum());
    let address = ctx.url.href();
    for text in [
        ctx.method.as_str(),
        &address,
        // As it was asked for, where the app's own form of it is another one.
        ctx.asked.as_deref().unwrap_or(&address),
        ctx.path(),
        &ctx.locale,
        ctx.request_id(),
    ] {
        out.text(text)?;
    }
    // `len` counts the lines, of which one name may have several.
    out.length(ctx.headers.keys_len());
    for name in ctx.headers.keys() {
        out.text(name.as_str())?;
        match ctx.header_value(name.as_str()) {
            Some(Value::String(value)) => out.text(&value)?,
            _ => out.text("")?,
        }
    }
    let platform = &ctx.platform;
    let text = |v: Option<String>| v.map_or(Value::Undefined, Value::from);
    let session = match (&ctx.session, &ctx.session_error) {
        (Some(state), _) => crate::cache::locked(state).told(),
        (None, why) => why.as_deref().map_or(Value::Undefined, Value::str),
    };
    let dialects = std::iter::once(("", ctx.db.as_ref()))
        .chain(ctx.named.dbs.iter().map(|(name, db)| (name.as_str(), Some(db))))
        .filter_map(|(name, db)| Some((name, Value::from(db?.dialect()?))));
    // `ctx.cookies` knows what a hook has set.
    let cookies = ctx.shared.out_headers.lock().map(|set| {
        let lines = set.get_all(http::header::SET_COOKIE).iter();
        lines.filter_map(|line| line.to_str().ok()).map(Value::str).collect()
    });
    let trace = platform.trace().map(|trace| {
        Value::object([
            ("traceId", Value::str(trace.trace_id.as_str())),
            ("spanId", Value::str(trace.span_id.as_str())),
            ("parentId", trace.parent_id.as_deref().map_or(Value::Undefined, Value::str)),
            ("sampled", Value::Bool(trace.sampled)),
            ("traceparent", Value::from(trace.traceparent())),
        ])
    });
    let channels = ctx.channels.iter().flat_map(|all| all.keys()).map(|name| Value::str(name.as_str())).collect();
    for value in [
        ctx.params_value(),
        ctx.search(),
        ctx.route_value(),
        ctx.nonce(),
        Value::array(cookies.unwrap_or_default()),
        text(platform.client_address()),
        trace.unwrap_or_default(),
        ctx.tls_value(),
        session,
        Value::object(dialects),
        Value::array(channels),
    ] {
        out.whole(&value)?;
    }
    for values in [&ctx.locals, &ctx.derived] {
        let values = values.lock().map(|l| l.clone()).unwrap_or_default();
        crossing(out, &values)?;
    }
    out.1 = true;
    out.whole(ctx.input.get().unwrap_or(&Value::Undefined))
}

/// The values that cross, by name, and what each of the others is: the handler fails when it reads one.
fn crossing(out: &mut Writer, values: &Object) -> Result<(), Refused> {
    out.length(values.len());
    for (name, value) in values.iter() {
        out.text(name)?;
        let start = out.0.len();
        out.0.push(1);
        match out.whole(value) {
            Ok(()) => {}
            Err(Refused::Kind(what, _)) => {
                out.0.truncate(start);
                out.0.push(0);
                out.text(what)?;
            }
            Err(why) => return Err(why),
        }
    }
    Ok(())
}

impl Ctx {
    /// The JavaScript read a cookie that the visitor sent.
    pub(super) fn read_cookies(&self) {
        self.shared.own.store(true, Relaxed);
    }
}
