//! The arguments of a Rust function that compiled TypeScript calls, as JSON: all of a value, or the reason why not. JSON
//! itself makes `{}` of a file and `null` of `NaN`. `notJson` in `packages/fyrqo/src/server/rust-args.ts` says the same on
//! the TypeScript server.

use super::{TREE_LEVELS, Value, number_to_string, own_properties, thrown};
use serde_json::Value as Json;

/// The arguments of a call of the function `name`.
///
/// # Errors
/// As [`assert_plain`].
pub(crate) fn arguments(name: &str, args: &[Value]) -> crate::Result<Vec<Json>> {
    assert_plain(name, args, "Rust")?;
    Ok(args.iter().map(Value::tree).collect())
}

/// Only the look at them, for a call that writes the JSON itself. It copies nothing. `to`: the language of the function.
///
/// # Errors
/// A `TypeError` that names the first argument JSON has no form for.
pub(crate) fn assert_plain(name: &str, args: &[Value], to: &str) -> crate::Result<()> {
    for (i, v) in args.iter().enumerate() {
        plain(v, 0).map_err(|why| {
            let message = format!("{name}: argument {} {why} and cannot go to {to}: pass plain data", i + 1);
            thrown("TypeError", message)
        })?;
    }
    Ok(())
}

/// Whether JSON has all of `v`, or why not.
fn plain(v: &Value, level: usize) -> Result<(), String> {
    let inside = |key: &dyn std::fmt::Display, v: &Value| {
        plain(v, level + 1).map_err(|why| if level == 0 { format!("has `{key}`, which {why},") } else { why })
    };
    match v {
        Value::Array(_) | Value::Object(_) if level >= TREE_LEVELS => {
            Err(format!("is nested deeper than {TREE_LEVELS} levels"))
        }
        Value::Array(items) => items.iter().enumerate().try_for_each(|(i, v)| inside(&i, v)),
        Value::Object(o) => own_properties(o).try_for_each(|(key, v)| inside(key, v)),
        Value::Children(c) => plain(&c.value, level),
        Value::Number(n) if !n.is_finite() => Err(format!("is {}", number_to_string(*n))),
        Value::File(_) => Err("is of the class File".into()),
        Value::Function => Err("is a function".into()),
        Value::Promise(_) => Err("is of the class Promise".into()),
        Value::Response(_) => Err("is of the class Response".into()),
        Value::Error(e) if e.is_response() => Err("is of the class Response".into()),
        Value::Error(_) => Err("is an Error".into()),
        _ => Ok(()),
    }
}
