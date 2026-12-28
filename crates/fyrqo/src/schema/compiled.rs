//! The generated app links validators once, by the exact schema. A separately supplied
//! operations file can never select an incompatible validator.
use super::{Issue, Json, Operation, format_re, matches, matches_pattern, numeric, validate};
pub use super::{
    issues::{Issues, Path},
    uploads::file,
};
use crate::js::{Fields, Key, List, Object, Value};
use std::collections::HashMap;
use std::mem::take;
use std::sync::Arc;

/// Checks a value, and gives it back with its defaults, or as another type where it was a text.
pub type Check = fn(Value, &Path, &mut Issues, bool) -> Value;
pub type Rules = &'static [(&'static str, Check)];
/// What becomes of the fields that a schema does not name.
pub enum Others {
    Kept,
    Refused,
    Checked(Check),
}
type Field = (&'static str, bool, Option<&'static str>, Check);

pub fn error(issues: &mut Issues, path: &Path, message: &str) {
    issues.add(path, || message.to_owned())
}
pub fn accepts(types: &[&str], v: &Value) -> bool {
    types.iter().any(|ty| matches(ty, v))
}
pub fn pattern(p: &str, text: &str) -> bool {
    matches_pattern(p, text)
}
pub fn format(name: &str, text: &str) -> bool {
    format_re(name).is_none_or(|f| f.is_match(text))
}
/// Whether the value is one of these texts.
pub fn word(values: &[&str], v: &Value) -> bool {
    matches!(v, Value::String(s) if values.contains(&&**s))
}
pub fn choice(values: &[&str], v: &Value) -> bool {
    if matches!(v, Value::Object(_) | Value::Array(_)) {
        return values.iter().any(|s| serde_json::from_str::<Json>(s).is_ok_and(|j| super::same(&j, v)));
    }
    v.to_json().is_some_and(|s| values.contains(&s.as_str()))
}

pub fn coerce(types: &[&str], v: Value) -> Value {
    let Value::String(s) = &v else { return v };
    if types.contains(&"string") {
        return v;
    }
    if (types.contains(&"number") || types.contains(&"integer")) && numeric(s) {
        return Value::Number(s.parse::<f64>().unwrap_or(f64::NAN));
    }
    if types.contains(&"boolean") && matches!(&**s, "true" | "false" | "on") {
        return Value::Bool(&**s != "false");
    }
    if types.contains(&"null") && s.is_empty() {
        return Value::Null;
    }
    v
}

/// The value of a field that holds a list: a single text of a URL or a form is a list of one.
pub fn listed(v: Value, strings: bool) -> Value {
    if strings && matches!(v, Value::String(_)) { Value::array(vec![v]) } else { v }
}

/// Each item as `check` gives it back. No longer than up to where the issues are full.
pub fn items(mut list: Arc<List>, path: &Path, issues: &mut Issues, strings: bool, check: Check) -> Value {
    let all = Arc::make_mut(&mut list);
    let mut checked = 0;
    for item in all.iter_mut() {
        if issues.full() {
            break;
        }
        *item = check(take(item), &Path::Item(path, checked), issues, strings);
        checked += 1;
    }
    all.truncate(checked);
    Value::Array(list)
}

pub fn object(
    mut obj: Arc<Object>,
    path: &Path,
    issues: &mut Issues,
    strings: bool,
    fields: &[Field],
    needs: &[&str],
    others: Others,
) -> Value {
    let given = Arc::make_mut(&mut obj);
    let mut out = Object::from(Fields::with_capacity(fields.len()));
    for &(key, required, default, check) in fields {
        if issues.full() {
            break;
        }
        // What is taken out leaves `undefined`, as if it had not been given.
        let value = given.get_mut(key).map(take).unwrap_or_default();
        if !matches!(value, Value::Undefined) {
            out.set(Key::fixed(key), check(value, &Path::Key(path, key), issues, strings));
        } else if let Some(json) = default {
            if let Ok(v) = serde_json::from_str::<Json>(json) {
                out.set(Key::fixed(key), Value::from(v));
            }
        } else if required {
            error(issues, &Path::Key(path, key), "Required");
        }
    }
    for &key in needs {
        if !issues.full() && !given.contains_key(key) {
            error(issues, &Path::Key(path, key), "Required");
        }
    }
    for (key, value) in crate::js::own_properties(given) {
        if issues.full() {
            break;
        }
        if matches!(value, Value::Undefined) {
            continue;
        }
        match others {
            Others::Refused => error(issues, &Path::Key(path, key), "Unknown property"),
            Others::Checked(check) => {
                out.set(key.clone(), check(value.clone(), &Path::Key(path, key), issues, strings));
            }
            Others::Kept => {
                out.set(key.clone(), value.clone());
            }
        }
    }
    Value::Object(Arc::new(out))
}

#[derive(Default)]
pub(crate) struct Program {
    pub params: Option<Check>,
    pub query: Option<Check>,
    pub body: Option<Check>,
    pub responses: HashMap<String, Check>,
}

pub(crate) struct Prepared {
    pub op: Operation,
    pub program: Program,
}

pub(crate) fn link(ops: HashMap<String, Operation>, rules: Rules) -> HashMap<String, Prepared> {
    let compiled: HashMap<String, Check> = rules
        .iter()
        .filter_map(|&(key, check)| {
            let parsed: Json = serde_json::from_str(key).ok()?;
            Some((parsed.to_string(), check))
        })
        .collect();
    let lookup = |json: &Json| if compiled.is_empty() { None } else { compiled.get(&json.to_string()).copied() };
    ops.into_iter()
        .map(|(key, op)| {
            let program = Program {
                params: op.params.as_ref().and_then(lookup),
                query: op.query.as_ref().and_then(lookup),
                body: op.body.as_ref().and_then(lookup),
                responses: op
                    .responses
                    .iter()
                    .flatten()
                    .filter_map(|(status, json)| lookup(json).map(|v| (status.clone(), v)))
                    .collect(),
            };
            (key, Prepared { op, program })
        })
        .collect()
}

pub(super) fn run(check: Option<Check>, schema: &Json, value: Value, path: &str, strings: bool) -> (Value, Vec<Issue>) {
    let Some(check) = check else { return validate(schema, &value, path, strings) };
    let mut issues = Issues::List(Vec::new());
    let v = check(value, &Path::Root(path), &mut issues, strings);
    (v, issues.into_list())
}

#[test]
fn only_exact_schemas_link() {
    fn marker(_: Value, _: &Path, _: &mut Issues, _: bool) -> Value {
        Value::Bool(true)
    }
    let ops = serde_json::from_str(
        r#"{"post":{"body":{"minimum":1,"type":"number"},"query":{"minimum":2,"type":"number"}}}"#,
    )
    .unwrap();
    let linked = link(ops, &[(r#"{"minimum":1,"type":"number"}"#, marker)]);
    let item = &linked["post"];
    assert!(item.program.body.is_some());
    assert!(item.program.query.is_none());
    let (_, issues) = run(item.program.query, item.op.query.as_ref().unwrap(), Value::Number(1.), "/query", false);
    assert_eq!(issues.len(), 1);
}
