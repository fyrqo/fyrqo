//! The session of a request that the TypeScript server hands to a Rust endpoint (`crate::endpoint`).

use super::State;
use serde_json::{Map, Value};

impl State {
    /// `{ id, isNew, data, signedIn }`. Nothing here writes it: the TypeScript server does to its own session what the
    /// endpoint did to this one.
    pub(crate) fn given(session: &Map<String, Value>) -> State {
        State {
            id: session.get("id").and_then(Value::as_str).unwrap_or_default().to_string(),
            data: session.get("data").and_then(Value::as_object).cloned().unwrap_or_default(),
            is_new: session.get("isNew").and_then(Value::as_bool).unwrap_or(true),
            #[allow(clippy::cast_possible_truncation)]
            regenerated: session.get("signedIn").and_then(Value::as_f64).map(|at| at as i64),
            ..State::fresh(0, false)
        }
    }
}

/// The session for the JavaScript beside this server, whose `ctx.session` does the same to its copy of it
/// (`crate::beside`).
impl State {
    /// `{ id, isNew, data, signedIn, alone }`; `alone`: it came without an owner, so nobody knows the others. Telling it
    /// is no use of it.
    pub(crate) fn told(&mut self) -> crate::js::Value {
        use crate::js::Value as Js;
        Js::object([
            ("id", Js::str(self.id())),
            ("isNew", Js::Bool(self.is_new)),
            ("data", Js::from(Value::Object(self.data.clone()))),
            #[allow(clippy::cast_precision_loss)]
            ("signedIn", self.regenerated.map_or(Js::Undefined, |at| Js::Number(at as f64))),
            ("alone", Js::Bool(self.last.is_none() && !self.is_new)),
        ])
    }

    /// A value that was changed in place: that alone does not keep the session.
    pub(crate) fn put(&mut self, key: &str, value: Value) {
        if let Some(kept) = self.data.get_mut(key) {
            *kept = value;
        }
    }

    /// The id that a session has after `destroy()`, which the JavaScript has drawn.
    pub(crate) fn named(&mut self, id: String) {
        if self.destroyed && self.id.is_empty() {
            self.id = id;
        }
    }
}
