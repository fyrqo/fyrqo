//! The checks of `validate.ts`, in the same order and with the same words.
use super::issues::{Issues, Miss, Path};
use super::*;
use std::cell::{Cell, RefCell};

/// One call of `validate`.
struct Run<'a> {
    root: &'a Json,
    strings: bool,
    /// How many values were changed so far: a default filled in, a text converted.
    changes: Cell<u64>,
    known: RefCell<Known>,
}

/// What `$ref`s made of the lists and objects met below a union, `allOf` or `not`. Only through a `$ref` can branches
/// lead to the same value with the same schema again, and each level of a recursive schema would double the work.
#[derive(Default)]
struct Known {
    /// By target and value, both by address.
    facts: HashMap<(usize, usize), Fact>,
    /// The value a result came from, when the two say the same: all that is known about one holds for the other.
    origin: HashMap<usize, usize>,
    /// The values known by address: none of these is freed during the call.
    kept: Vec<Value>,
}

#[derive(Clone)]
struct Fact {
    value: Value,
    /// Why the value does not fit. Only a probe can use it again: a list wants every issue.
    miss: Option<Miss>,
    changed: bool,
}

/// Where a check is.
#[derive(Clone, Copy)]
struct At<'a> {
    path: &'a Path<'a>,
    /// The lists and objects around the value. A `$ref` or a branch looks at the same value.
    depth: u64,
    /// Whether several branches or keywords look at this value.
    branches: bool,
    /// The `$ref`s followed to look at this value.
    refs: Option<&'a Refs<'a>>,
}

struct Refs<'a> {
    target: &'a Json,
    before: Option<&'a Refs<'a>>,
}

pub(super) fn check(schema: &Json, value: &Value, path: &str, strings: bool) -> (Value, Vec<Issue>) {
    let run = Run { root: schema, strings, changes: Cell::new(0), known: RefCell::default() };
    let mut issues = Issues::List(Vec::new());
    let at = At { path: &Path::Root(path), depth: 0, branches: false, refs: None };
    let out = run.check(schema, value, at, &mut issues);
    (out, issues.into_list())
}

/// The address of a list or object with another one inside. To check a flat one again costs no more than to
/// remember it.
fn nested(v: &Value) -> Option<usize> {
    let inside = |x: &Value| matches!(x, Value::Array(_) | Value::Object(_));
    match v {
        Value::Array(items) if items.iter().any(inside) => Some(std::sync::Arc::as_ptr(items).addr()),
        Value::Object(fields) if fields.values().any(inside) => Some(std::sync::Arc::as_ptr(fields).addr()),
        _ => None,
    }
}

impl Run<'_> {
    fn check(&self, s: &Json, input: &Value, at: At, issues: &mut Issues) -> Value {
        if issues.full() || s == &Json::Bool(true) {
            return input.clone();
        }
        if at.depth > crate::defaults::SCHEMA_MAX_DEPTH {
            issues.deep(at.path);
            return input.clone();
        }
        let Some(rules) = s.as_object() else {
            issues.add(at.path, || "Value not allowed".into());
            return input.clone();
        };
        let kind = Kind::of(rules);
        if let Some(keyword) = kind.unsupported {
            issues.add(at.path, || format!("Unsupported JSON Schema keyword or value: {keyword}"));
            return input.clone();
        }
        if let Some(v) = uploads::check(s, input, at.path, issues) {
            return v;
        }
        let mut v = if self.strings { coerce(s, input) } else { input.clone() };
        if matches!((&v, input), (Value::Number(_) | Value::Bool(_) | Value::Null, Value::String(_))) {
            self.changed();
        }
        let at = At { branches: at.branches || kind.combines || (kind.refers && kind.descends), ..at };
        if kind.refers {
            let target = rules["$ref"].as_str().and_then(|r| r.strip_prefix('#')).and_then(|p| self.root.pointer(p));
            let Some(target) = target else {
                issues.add(at.path, || "Unresolved schema reference".into());
                return v;
            };
            v = self.refer(target, &v, at, issues);
        }
        if kind.combines {
            v = match self.combined(rules, v, at, issues) {
                Ok(v) => v,
                Err(v) => return v,
            };
        }
        if issues.full() {
            return v;
        }
        if let Some(t) = types(s)
            && !t.iter().any(|x| matches(x, &v))
        {
            issues.add(at.path, || format!("Expected {}", t.join(" or ")));
            return v;
        }
        if let Some(c) = rules.get("const")
            && !same(c, &v)
        {
            issues.add(at.path, || format!("Expected {}", show(c)));
            return v;
        }
        if let Some(Json::Array(options)) = rules.get("enum")
            && !options.iter().any(|e| same(e, &v))
        {
            issues.add(at.path, || {
                format!("Expected one of: {}", options.iter().map(show).collect::<Vec<_>>().join(", "))
            });
            return v;
        }
        scalar_rules(s, &v, at.path, issues);
        match &v {
            Value::Array(items) => self.list(s, &v, items, at, issues),
            Value::Object(fields) => self.object(s, &v, fields, at, issues),
            _ => v,
        }
    }

    fn changed(&self) {
        self.changes.set(self.changes.get() + 1);
    }

    /// `allOf`, `anyOf`, `oneOf` and `not`: what the value becomes, or the value as it was when a union or `not`
    /// refuses it.
    fn combined(
        &self,
        rules: &serde_json::Map<String, Json>,
        mut v: Value,
        at: At,
        issues: &mut Issues,
    ) -> Result<Value, Value> {
        if let Some(Json::Array(all)) = rules.get("allOf") {
            for one in all {
                v = self.check(one, &v, at, issues);
            }
        }
        if issues.full() {
            return Err(v);
        }
        for (key, message) in
            [("anyOf", "Does not match any allowed schema"), ("oneOf", "Expected exactly one matching schema")]
        {
            let Some(Json::Array(options)) = rules.get(key) else { continue };
            match self.choose(key, options, &v, at) {
                Ok(value) => v = value,
                Err(Miss::Deep) => {
                    issues.deep(at.path);
                    return Err(v);
                }
                Err(Miss::Wrong) => {
                    issues.add(at.path, || message.into());
                    return Err(v);
                }
            }
        }
        let Some(negated) = rules.get("not") else { return Ok(v) };
        let changes = self.changes.get();
        let (_, miss) = self.probe(negated, &v, at);
        self.changes.set(changes);
        match miss {
            Some(Miss::Wrong) => return Ok(v),
            Some(Miss::Deep) => issues.deep(at.path),
            None => issues.add(at.path, || "Value not allowed".into()),
        }
        Err(v)
    }

    /// Tries a schema on a value, up to the first issue.
    fn probe(&self, s: &Json, v: &Value, at: At) -> (Value, Option<Miss>) {
        let mut issues = Issues::probe();
        let value = self.check(s, v, at, &mut issues);
        (value, if let Issues::Probe(miss) = issues { miss } else { None })
    }

    /// The first branch of `anyOf` that fits, or the only one of `oneOf`; else what is wrong.
    fn choose(&self, key: &str, options: &[Json], v: &Value, at: At) -> Result<Value, Miss> {
        let changes = self.changes.get();
        let mut found: Option<(Value, u64)> = None;
        let mut deep = false;
        for option in options {
            // What a branch changed counts only when it is the one.
            self.changes.set(changes);
            let (value, miss) = self.probe(option, v, at);
            if let Some(miss) = miss {
                deep |= miss == Miss::Deep;
                continue;
            }
            if key == "anyOf" {
                return Ok(value);
            }
            if found.is_some() {
                return Err(Miss::Wrong);
            }
            found = Some((value, self.changes.get()));
        }
        self.changes.set(found.as_ref().map_or(changes, |(_, n)| *n));
        match found {
            _ if deep => Err(Miss::Deep),
            Some((value, _)) => Ok(value),
            None => Err(Miss::Wrong),
        }
    }

    /// Checks a value by the target of a `$ref`. Below branches, a list or object is checked by each target once.
    fn refer(&self, target: &Json, v: &Value, at: At, issues: &mut Issues) -> Value {
        // A schema that comes back to itself without going into a list or object never ends.
        let mut before = at.refs;
        while let Some(r) = before {
            if std::ptr::eq(r.target, target) {
                issues.deep(at.path);
                return v.clone();
            }
            before = r.before;
        }
        let refs = Refs { target, before: at.refs };
        let at = At { refs: Some(&refs), ..at };
        let Some(address) = nested(v).filter(|_| at.branches) else { return self.check(target, v, at, issues) };
        let origin = self.known.borrow().origin.get(&address).copied().unwrap_or(address);
        let key = (std::ptr::from_ref(target).addr(), origin);
        let probing = matches!(issues, Issues::Probe(_));
        let fact = self.known.borrow().facts.get(&key).filter(|f| f.miss.is_none() || probing).cloned();
        if let Some(fact) = fact {
            match fact.miss {
                Some(Miss::Deep) => issues.deep(at.path),
                Some(Miss::Wrong) => issues.add(at.path, String::new),
                None => {}
            }
            if fact.changed {
                self.changed();
            }
            return fact.value;
        }
        let changes = self.changes.get();
        let before = issues.len();
        let value = self.check(target, v, at, issues);
        let miss = match issues {
            Issues::Probe(miss) => *miss,
            Issues::List(all) if all.len() > before => return value,
            Issues::List(_) => None,
        };
        let changed = self.changes.get() > changes;
        let mut known = self.known.borrow_mut();
        // The result fits as well. One that says the same stands for the value it came from.
        if miss.is_none()
            && let Some(result) = nested(&value)
            && result != address
        {
            if changed {
                let result = known.origin.get(&result).copied().unwrap_or(result);
                known.facts.insert((key.0, result), Fact { value: value.clone(), miss: None, changed: false });
            } else {
                known.origin.insert(result, origin);
            }
        }
        known.kept.push(v.clone());
        known.facts.insert(key, Fact { value: value.clone(), miss, changed });
        value
    }

    fn list(&self, s: &Json, v: &Value, items: &[Value], at: At, issues: &mut Issues) -> Value {
        let n = |k: &str| s.get(k).and_then(Json::as_f64);
        let len = items.len() as f64;
        if let Some(m) = n("minItems").filter(|m| len < *m) {
            issues.add(at.path, || format!("At least {}", plural(m, "item")));
        }
        if let Some(m) = n("maxItems").filter(|m| len > *m) {
            issues.add(at.path, || format!("At most {}", plural(m, "item")));
            return v.clone();
        }
        let Some(item) = s.get("items") else { return v.clone() };
        let mut out = Vec::new();
        for (i, x) in items.iter().enumerate() {
            if issues.full() {
                break;
            }
            out.push(self.check(item, x, at.inside(&Path::Item(at.path, i)), issues));
        }
        Value::array(out)
    }

    fn object(&self, s: &Json, v: &Value, obj: &Object, at: At, issues: &mut Issues) -> Value {
        let empty = serde_json::Map::new();
        let props = s.get("properties").and_then(Json::as_object).unwrap_or(&empty);
        let required: Vec<&str> = s
            .get("required")
            .and_then(Json::as_array)
            .map(|a| a.iter().filter_map(Json::as_str).collect())
            .unwrap_or_default();
        let mut out = Object::new();
        if props.is_empty() && required.is_empty() && s.get("additionalProperties").is_none() {
            return v.clone();
        }
        for (k, p) in props {
            if issues.full() {
                break;
            }
            let path = Path::Key(at.path, k);
            match obj.get(k).filter(|x| !matches!(x, Value::Undefined)) {
                None => {
                    if let Some(d) = p.get("default") {
                        out.insert(k.clone(), Value::from(d.clone()));
                        self.changed();
                    } else if required.contains(&k.as_str()) {
                        issues.add(&path, || "Required".into());
                    }
                }
                Some(x) => {
                    // One branch of a union may want a list where another wants a single value.
                    let one = self.strings && matches!(x, Value::String(_)) && fields::holds_list(p, self.root);
                    let x = if one { &Value::array(vec![x.clone()]) } else { x };
                    out.insert(k.clone(), self.check(p, x, at.inside(&path), issues));
                }
            }
        }
        for k in required {
            if !issues.full() && !props.contains_key(k) && !obj.contains_key(k) {
                issues.add(&Path::Key(at.path, k), || "Required".into());
            }
        }
        for (k, x) in crate::js::own_properties(obj) {
            if issues.full() {
                break;
            }
            if props.contains_key(k.as_str()) || matches!(x, Value::Undefined) {
                continue;
            }
            let path = Path::Key(at.path, k);
            match s.get("additionalProperties") {
                Some(Json::Bool(false)) => issues.add(&path, || "Unknown property".into()),
                Some(extra @ Json::Object(_)) => {
                    out.set(k.clone(), self.check(extra, x, at.inside(&path), issues));
                }
                _ => {
                    out.set(k.clone(), x.clone());
                }
            }
        }
        Value::Object(std::sync::Arc::new(out))
    }
}

impl At<'_> {
    /// At a value of this list or object.
    fn inside<'b>(&self, path: &'b Path<'b>) -> At<'b> {
        At { path, depth: self.depth + 1, branches: self.branches, refs: None }
    }
}

/// An unsupported rule that takes nothing away, which some libraries write out (`idle` in `rules.ts`).
fn idle(key: &str, v: &Json) -> bool {
    match key {
        "uniqueItems" => v == &Json::Bool(false),
        "minProperties" => v.as_f64() == Some(0.0),
        "propertyNames" | "unevaluatedProperties" | "unevaluatedItems" => {
            // Every name is a string.
            let says = |(k, t): (&String, &Json)| !(key == "propertyNames" && k == "type" && t == "string");
            v == &Json::Bool(true) || v.as_object().is_some_and(|s| !s.iter().any(says))
        }
        _ => false,
    }
}

/// The kinds of keywords in a schema, read once.
#[derive(Default)]
struct Kind<'a> {
    refers: bool,
    combines: bool,
    descends: bool,
    unsupported: Option<&'a String>,
}

impl<'a> Kind<'a> {
    fn of(rules: &'a serde_json::Map<String, Json>) -> Self {
        let mut kind = Self::default();
        for (k, v) in rules {
            match k.as_str() {
                "$ref" => kind.refers = true,
                "allOf" | "anyOf" | "oneOf" | "not" => kind.combines = true,
                "properties" | "items" | "additionalProperties" => kind.descends = true,
                "prefixItems"
                | "additionalItems"
                | "patternProperties"
                | "propertyNames"
                | "multipleOf"
                | "uniqueItems"
                | "contains"
                | "minContains"
                | "maxContains"
                | "minProperties"
                | "maxProperties"
                | "dependentRequired"
                | "dependentSchemas"
                | "dependencies"
                | "if"
                | "then"
                | "else"
                | "unevaluatedProperties"
                | "unevaluatedItems"
                | "$dynamicRef"
                | "$recursiveRef"
                    if !idle(k, v) =>
                {
                    kind.unsupported = kind.unsupported.or(Some(k))
                }
                _ => {}
            }
        }
        kind
    }
}

fn scalar_rules(s: &Json, v: &Value, path: &Path, issues: &mut Issues) {
    let n = |k: &str| s.get(k).and_then(Json::as_f64);
    if let Value::String(text) = v {
        let len = text.chars().count() as f64;
        if let Some(m) = n("minLength").filter(|m| len < *m) {
            issues.add(path, || format!("At least {}", plural(m, "character")));
        }
        if let Some(m) = n("maxLength").filter(|m| len > *m) {
            issues.add(path, || format!("At most {}", plural(m, "character")));
        }
        if let Some(p) = s.get("pattern").and_then(Json::as_str)
            && !matches_pattern(p, text)
        {
            issues.add(path, || format!("Does not match {p}"));
        }
        if let Some(f) = s.get("format").and_then(Json::as_str)
            && format_re(f).is_some_and(|r| !r.is_match(text))
        {
            issues.add(path, || format!("Invalid {f}"));
        }
    }
    if let Value::Number(x) = v {
        let x = *x;
        if let Some(m) = n("minimum").filter(|m| x < *m) {
            issues.add(path, || format!("At least {}", num(m)));
        }
        if let Some(m) = n("maximum").filter(|m| x > *m) {
            issues.add(path, || format!("At most {}", num(m)));
        }
        if let Some(m) = n("exclusiveMinimum").filter(|m| x <= *m) {
            issues.add(path, || format!("Greater than {}", num(m)));
        }
        if let Some(m) = n("exclusiveMaximum").filter(|m| x >= *m) {
            issues.add(path, || format!("Less than {}", num(m)));
        }
    }
}
