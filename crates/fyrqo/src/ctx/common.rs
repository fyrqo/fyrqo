//! What a request's context and the copies made of it have in common.

use http::HeaderMap;
use std::sync::{Arc, Mutex};

/// What a request's context and the copies made of it past routing have in common.
#[derive(Default)]
pub(crate) struct Common {
    /// What answers this request, once routed: its rules (RFC 0019 §7).
    pub(crate) answered_by: std::sync::OnceLock<crate::app::AnsweredBy>,
    /// The request's store instances (`useStore`, RFC 0016), which its render has as well: made when first asked for.
    pub(crate) stores: std::sync::OnceLock<Arc<crate::store::Stores>>,
    /// What the app sets for the answer, whatever that will be (`ctx.setHeader`, `ctx.cookies`): when `handle` fails
    /// after `resolve`, its error page has what the route set too.
    pub(crate) out_headers: Mutex<HeaderMap>,
    /// The answer is the visitor's own: the app read a cookie they sent (`ctx.cookies.get`), or a guard that may know
    /// them decides.
    pub(crate) own: std::sync::atomic::AtomicBool,
    /// This request's id (`ctx.requestId`), drawn when first read: most requests are never logged or reported.
    pub(crate) request_id: std::sync::OnceLock<Box<str>>,
}

/// [`Common`], made with the first thing that something puts there: most requests end without.
#[derive(Default)]
pub(crate) struct Commons(std::sync::OnceLock<Arc<Common>>);

impl Commons {
    /// `None`: nothing was put there.
    pub(crate) fn made(&self) -> Option<&Arc<Common>> {
        self.0.get()
    }

    fn all(&self) -> &Arc<Common> {
        self.0.get_or_init(Arc::default)
    }
}

impl std::ops::Deref for Commons {
    type Target = Common;
    fn deref(&self) -> &Common {
        self.all()
    }
}

/// The copy has the same.
impl Clone for Commons {
    fn clone(&self) -> Commons {
        Commons(self.all().clone().into())
    }
}
