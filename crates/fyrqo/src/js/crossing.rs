//! The arguments of a Rust function that compiled TypeScript calls, as JSON: all of a value, or the reason why not. JSON
//! itself makes `{}` of a file and `null` of `NaN`. `notJson` in `packages/fyrqo/src/server/rust-args.ts` says the same on
//! the TypeScript server.

use super::{TREE_LEVELS, Value, number_to_string, own_properties, thrown};
use serde_json::Value as Json;

/// The arguments of a call of the function `name`.
///
/// # Errors
/// A `TypeError` that names the first argument JSON has no form for.
pub(crate) fn arguments(name: &str, args: &[Value]) -> crate::Result<Vec<Json>> {
    args.iter().enumerate().map(|(i, v)| argument(name, i, v, "Rust")).collect()
}

/// Only the look at them, for a call that writes the JSON itself. `to`: the language of the function.
///
/// # Errors
/// As those of [`arguments`].
pub(crate) fn assert_plain(name: &str, args: &[Value], to: &str) -> crate::Result<()> {
    for (i, v) in args.iter().enumerate() {
        if !matches!(v, Value::Undefined | Value::Null | Value::Bool(_) | Value::String(_)) {
            argument(name, i, v, to)?;
        }
    }
    Ok(())
}

fn argument(name: &str, i: usize, v: &Value, to: &str) -> crate::Result<Json> {
    tree(v, 0).map_err(|why| {
        let message = format!("{name}: argument {} {why} and cannot go to {to}: pass plain data", i + 1);
        thrown("TypeError", message)
    })
}

/// `v` as JSON. The look at it is part of the way there, so it costs next to nothing.
fn tree(v: &Value, level: usize) -> Result<Json, String> {
    let inside = |key: &dyn std::fmt::Display, v: &Value| {
        tree(v, level + 1).map_err(|why| if level == 0 { format!("has `{key}`, which {why},") } else { why })
    };
    match v {
        Value::Array(_) | Value::Object(_) if level >= TREE_LEVELS => {
            Err(format!("is nested deeper than {TREE_LEVELS} levels"))
        }
        // Made at their full size: `collect` into a `Result` would grow them step by step.
        Value::Array(items) => {
            let mut list = Vec::with_capacity(items.len());
            for (i, v) in items.iter().enumerate() {
                list.push(inside(&i, v)?);
            }
            Ok(Json::Array(list))
        }
        Value::Object(o) => {
            let mut map = serde_json::Map::with_capacity(o.len());
            for (key, v) in own_properties(o).filter(|(_, v)| !matches!(v, Value::Undefined)) {
                map.insert(key.clone(), inside(key, v)?);
            }
            Ok(Json::Object(map))
        }
        Value::Children(c) => tree(&c.value, level),
        Value::Number(n) if !n.is_finite() => Err(format!("is {}", number_to_string(*n))),
        Value::File(_) => Err("is of the class File".into()),
        Value::Promise(_) => Err("is of the class Promise".into()),
        Value::Response(_) => Err("is of the class Response".into()),
        Value::Error(e) if e.is_response() => Err("is of the class Response".into()),
        Value::Error(_) => Err("is an Error".into()),
        plain => Ok(plain.tree()),
    }
}
