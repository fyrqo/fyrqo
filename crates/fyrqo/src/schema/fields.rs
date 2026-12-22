//! Object field extraction for query strings and forms.
use super::{Issue, Json, Object, Value, is_array_prop};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

#[derive(Default)]
struct Fields<'a> {
    props: HashMap<&'a str, &'a Json>,
    required: HashSet<&'a str>,
    extra: Option<&'a Json>,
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
                        self.props.extend(fields.props);
                        self.extra = fields.extra.or(self.extra);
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
                self.props.insert(k, v);
            }
        }
        if let Some(required) = s.get("required").and_then(Json::as_array) {
            self.required.extend(required.iter().filter_map(Json::as_str));
        }
        if s.get("additionalProperties").is_some() {
            self.extra = s.get("additionalProperties");
        }
    }
}

pub(super) fn query(schema: &Json, ctx: &crate::Ctx) -> Object {
    let plan = Fields::read(schema);
    let mut out = Object::new();
    for (key, value) in crate::url::query_pairs(ctx.url.search.trim_start_matches('?')) {
        let prop = plan.props.get(key.as_str()).copied().or(plan.extra);
        if prop.is_none() && !plan.required.contains(key.as_str()) {
            continue;
        }
        if prop.is_some_and(is_array_prop) {
            push(&mut out, key, Value::str(value));
        } else {
            out.entry(key).or_insert_with(|| Value::str(value));
        }
    }
    out
}

fn push(out: &mut Object, key: String, value: Value) {
    if let Value::Array(items) = out.entry(key).or_insert_with(|| Value::array(Vec::new())) {
        Arc::make_mut(items).push(value);
    }
}

pub(super) fn form(s: &Json, pairs: impl IntoIterator<Item = (String, Value)>, issues: &mut Vec<Issue>) -> Value {
    let plan = Fields::read(s);
    let mut out = Object::new();
    for (k, v) in pairs {
        let prop = plan.props.get(k.as_str()).copied().or(plan.extra);
        if let Some(p) = prop
            && matches!(&v,Value::String(t) if t.is_empty())
            && !plan.required.contains(k.as_str())
            && (p.get("type").and_then(Json::as_str) != Some("string")
                || p.get("minLength").and_then(Json::as_u64).unwrap_or_default() > 0
                || ["format", "pattern", "enum", "const"].iter().any(|name| p.get(*name).is_some()))
        {
            continue;
        }
        if prop.is_some_and(is_array_prop) {
            push(&mut out, k, v);
        } else if out.contains_key(&k) {
            super::issue(issues, &format!("/body/{k}"), "Expected one value");
            return Value::Undefined;
        } else {
            out.insert(k, v);
        }
    }
    Value::Object(Arc::new(out))
}
