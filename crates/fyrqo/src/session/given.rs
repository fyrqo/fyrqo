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
