//! Object field extraction for query strings and forms.
use super::{Issue, Json, Object, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

#[derive(Default)]
struct Fields<'a> {
    props: HashMap<&'a str, &'a Json>,
    /// The schemas of a field that has more than one, from the branches of a union or the parts of `allOf`.
    others: Vec<(&'a str, &'a Json)>,
    required: HashSet<&'a str>,
    extra: Option<&'a Json>,
    strict: bool,
}

impl<'a> Fields<'a> {
    fn read(root: &'a Json) -> Self {
        let mut plan = Fields::default();
        plan.visit(root, root, 0);
        plan
    }
    fn visit(&mut self, root: &'a Json, s: &'a Json, depth: u64) {
        if depth > crate::defaults::SCHEMA_MAX_DEPTH {
            return;
        }
        if let Some(target) =
            s.get("$ref").and_then(Json::as_str).and_then(|r| r.strip_prefix('#')).and_then(|p| root.pointer(p))
        {
            self.visit(root, target, depth + 1);
        }
        for k in ["anyOf", "allOf", "oneOf"] {
            if let Some(branches) = s.get(k).and_then(Json::as_array) {
                if k == "allOf" {
                    for b in branches {
                        self.visit(root, b, depth + 1);
                    }
                } else {
                    let mut common: Option<HashSet<&'a str>> = None;
                    for b in branches {
                        let mut fields = Self::default();
                        fields.visit(root, b, depth + 1);
                        for (name, field) in fields.props {
                            self.add(name, field);
                        }
                        self.others.extend(fields.others);
                        self.extra = fields.extra.or(self.extra);
                        self.strict |= fields.strict;
                        if let Some(required) = common.as_mut() {
                            required.retain(|key| fields.required.contains(key));
                        } else {
                            common = Some(fields.required);
                        }
                    }
                    if let Some(required) = common {
                        self.required.extend(required);
                    }
                }
            }
        }
        if let Some(props) = s.get("properties").and_then(Json::as_object) {
            for (k, v) in props {
                self.add(k, v);
            }
        }
        if let Some(required) = s.get("required").and_then(Json::as_array) {
            self.required.extend(required.iter().filter_map(Json::as_str));
        }
        match s.get("additionalProperties") {
            Some(Json::Bool(false)) => self.strict = true,
            Some(extra) => self.extra = Some(extra),
            None => {}
        }
    }
    fn add(&mut self, name: &'a str, field: &'a Json) {
        if let Some(other) = self.props.insert(name, field) {
            self.others.push((name, other));
        }
    }
    fn get(&self, name: &str) -> Option<&'a Json> {
        self.props.get(name).copied().or(self.extra)
    }
    /// The schemas a field can have: one from each place that names it, else the one of all other names.
    fn all<'b>(&'b self, name: &'b str) -> impl Iterator<Item = &'a Json> + 'b {
        let others = self.others.iter().filter(move |(k, _)| *k == name).map(|(_, schema)| *schema);
        self.get(name).into_iter().chain(others)
    }
    /// Whether a field may hold a list, beside other things.
    fn may_list(&self, root: &Json, name: &str) -> bool {
        self.all(name).any(|s| takes(s, "array", root, 0) == Some(true))
    }
    /// Whether a field holds nothing but a list, so that one value is a list of one.
    fn only_list(&self, root: &Json, name: &str) -> bool {
        self.get(name).is_some() && self.all(name).all(|s| holds_list(s, root))
    }
    /// Whether an empty control clears a field: its schema names `null`. An empty file picker only says "no new file".
    fn clears(&self, root: &Json, name: &str, field: &Json) -> bool {
        if field.get("x-fyrqo-file").is_some() {
            return false;
        }
        let said: Vec<_> = self.all(name).map(|s| takes(s, "null", root, 0)).collect();
        said.contains(&Some(true)) && !said.contains(&Some(false))
    }
}

fn target<'a>(s: &Json, root: &'a Json) -> Option<&'a Json> {
    root.pointer(s.get("$ref")?.as_str()?.strip_prefix('#')?)
}

fn names(s: &Json, kind: &str) -> bool {
    match s.get("type") {
        Some(Json::String(t)) => t == kind,
        Some(Json::Array(all)) => all.iter().any(|t| t == kind),
        _ => false,
    }
}

/// Whether a schema takes values of a type; `None` when it says nothing about them.
fn takes(s: &Json, kind: &str, root: &Json, depth: u64) -> Option<bool> {
    if s == &Json::Bool(false) {
        return Some(false);
    }
    let rules = s.as_object().filter(|_| depth <= crate::defaults::SCHEMA_MAX_DEPTH)?;
    let each = |part: &Json| takes(part, kind, root, depth + 1);
    let mut said = Vec::new();
    if rules.contains_key("type") {
        said.push(Some(names(s, kind)));
    }
    said.extend(target(s, root).map(each));
    said.extend(rules.get("allOf").and_then(Json::as_array).into_iter().flatten().map(each));
    if kind == "null" {
        said.extend(rules.get("enum").and_then(Json::as_array).map(|all| Some(all.contains(&Json::Null))));
        said.extend(rules.get("const").map(|v| Some(v.is_null())));
        if rules.get("not").is_some_and(|not| each(not) != Some(false)) {
            said.push(Some(false));
        }
    }
    for key in ["anyOf", "oneOf"] {
        let Some(branches) = rules.get(key).and_then(Json::as_array) else { continue };
        let open: Vec<_> = branches.iter().map(each).filter(|x| *x != Some(false)).collect();
        said.push(match open.len() {
            0 => Some(false),
            // `oneOf` refuses `null` when two branches take it. Of any other type each can take its own values.
            n if kind == "null" && key == "oneOf" && n > 1 => Some(false),
            _ => open.contains(&Some(true)).then_some(true),
        });
    }
    if said.contains(&Some(false)) { Some(false) } else { said.contains(&Some(true)).then_some(true) }
}

/// Whether a field holds a list: also one that may be `null` instead, or that a `$ref` names.
pub(super) fn holds_list(s: &Json, root: &Json) -> bool {
    if s.get("type").is_some() {
        return names(s, "array");
    }
    let takes = |kind| takes(s, kind, root, 0) == Some(true);
    takes("array") && !["string", "number", "integer", "boolean"].into_iter().any(takes)
}

/// Whether a field takes any text, so that an empty control is a value.
fn text(s: &Json, root: &Json, depth: u64) -> bool {
    if s.get("minLength").and_then(Json::as_f64).unwrap_or_default() > 0.0
        || ["format", "pattern", "enum", "const"].iter().any(|name| s.get(*name).is_some())
    {
        return false;
    }
    match target(s, root).filter(|_| depth <= crate::defaults::SCHEMA_MAX_DEPTH) {
        Some(named) => text(named, root, depth + 1),
        None => s.get("type").and_then(Json::as_str) == Some("string"),
    }
}

pub(super) fn query(schema: &Json, ctx: &crate::Ctx) -> Object {
    let plan = Fields::read(schema);
    let mut out = Object::new();
    for (key, value) in crate::url::query_pairs(ctx.url.search.trim_start_matches('?')) {
        let field = plan.get(&key);
        if field.is_none() && !plan.required.contains(key.as_str()) && !plan.strict {
            continue;
        }
        let value = Value::str(value);
        match out.get_mut(&key) {
            Some(Value::Array(items)) => Arc::make_mut(items).push(value),
            Some(first) if plan.may_list(schema, &key) => *first = Value::array(vec![first.clone(), value]),
            // The first value of a field that holds one.
            Some(_) => {}
            None => {
                let value = if plan.only_list(schema, &key) { Value::array(vec![value]) } else { value };
                out.insert(key, value);
            }
        }
    }
    out
}

/// The controls of a form, as `formField` in `fields.ts`. A list stays a list with just one control, and a field that
/// no schema describes keeps all its values. An empty control of an optional field is `null` where the schema takes it,
/// else as if it was not sent. The value holds what was read, also when a field was sent twice that holds one value.
pub(super) fn form(s: &Json, pairs: impl IntoIterator<Item = (String, Value)>, issues: &mut Vec<Issue>) -> Value {
    let plan = Fields::read(s);
    let mut out = Object::new();
    let mut repeated = None;
    for (k, v) in pairs {
        let field = plan.get(&k);
        let empty = matches!(&v, Value::String(t) if t.is_empty());
        if let Some(field) = field.filter(|f| empty && !plan.required.contains(k.as_str()) && !text(f, s, 0)) {
            if !out.contains_key(&k) && plan.clears(s, &k, field) {
                out.insert(k, Value::Null);
            }
            continue;
        }
        let next = match out.get_mut(&k) {
            Some(Value::Array(items)) => {
                Arc::make_mut(items).push(v);
                continue;
            }
            None | Some(Value::Null) if plan.only_list(s, &k) => Value::array(vec![v]),
            None | Some(Value::Null) => v,
            Some(first) if field.is_none() || plan.may_list(s, &k) => Value::array(vec![first.clone(), v]),
            Some(_) => {
                repeated.get_or_insert(k);
                continue;
            }
        };
        out.insert(k, next);
    }
    if let Some(k) = repeated {
        super::issue(issues, &format!("/body/{k}"), "Expected one value");
    }
    Value::Object(Arc::new(out))
}
