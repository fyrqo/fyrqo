use super::*;
pub(super) fn check(
    root: &Json,
    s: &Json,
    input: &Value,
    path: &str,
    issues: &mut Vec<Issue>,
    strings: bool,
    depth: u64,
) -> Value {
    if compiled::full(issues) || s == &Json::Bool(true) {
        return input.clone();
    }
    if depth > crate::defaults::SCHEMA_MAX_DEPTH {
        issue(issues, path, "Schema depth exceeded");
        return input.clone();
    }
    if !s.is_object() {
        issue(issues, path, "Value not allowed");
        return input.clone();
    }
    if let Some(keyword) = unsupported(s) {
        issue(issues, path, format!("Unsupported JSON Schema keyword or value: {keyword}"));
        return input.clone();
    }
    let next = |p: &Json, v: &Value, at: &str, list: &mut Vec<Issue>| check(root, p, v, at, list, strings, depth + 1);
    if let Some(v) = uploads::check(s, input, path, issues) {
        return v;
    }
    let mut v = if strings { coerce(s, input) } else { input.clone() };
    if let Some(r) = s.get("$ref") {
        if let Some(target) = r.as_str().and_then(|s| s.strip_prefix('#')).and_then(|p| root.pointer(p)) {
            v = next(target, &v, path, issues);
        } else {
            issue(issues, path, "Unresolved schema reference");
            return v;
        }
    }
    if let Some(Json::Array(options)) = s.get("allOf") {
        for option in options {
            v = next(option, &v, path, issues);
        }
    }
    for key in ["anyOf", "oneOf"] {
        if let Some(Json::Array(options)) = s.get(key) {
            let mut matched = None;
            for option in options {
                let mut sub = Vec::new();
                let result = next(option, &v, path, &mut sub);
                if sub.is_empty() {
                    if matched.is_some() {
                        matched = None;
                        break;
                    }
                    matched = Some(result);
                    if key == "anyOf" {
                        break;
                    }
                }
            }
            let Some(out) = matched else {
                issue(
                    issues,
                    path,
                    if key == "anyOf" {
                        "Does not match any allowed schema"
                    } else {
                        "Expected exactly one matching schema"
                    },
                );
                return v;
            };
            v = out;
        }
    }
    if let Some(negated) = s.get("not") {
        let mut sub = Vec::new();
        next(negated, &v, path, &mut sub);
        if sub.is_empty() {
            issue(issues, path, "Value not allowed");
            return v;
        }
    }
    if let Some(t) = types(s)
        && !t.iter().any(|x| matches(x, &v))
    {
        issue(issues, path, format!("Expected {}", t.join(" or ")));
        return v;
    }
    if let Some(c) = s.get("const")
        && !same(c, &v)
    {
        issue(issues, path, format!("Expected {}", show(c)));
        return v;
    }
    if let Some(Json::Array(options)) = s.get("enum")
        && !options.iter().any(|e| same(e, &v))
    {
        let list: Vec<String> = options.iter().map(show).collect();
        issue(issues, path, format!("Expected one of: {}", list.join(", ")));
        return v;
    }
    scalar_rules(s, &v, path, issues);
    containers(s, v, path, issues, next)
}

fn unsupported(s: &Json) -> Option<&String> {
    s.as_object().and_then(|obj| {
        obj.keys().find(|k| {
            matches!(
                k.as_str(),
                "prefixItems"
                    | "patternProperties"
                    | "multipleOf"
                    | "uniqueItems"
                    | "contains"
                    | "minProperties"
                    | "maxProperties"
                    | "dependentRequired"
                    | "dependentSchemas"
                    | "if"
                    | "then"
                    | "else"
                    | "unevaluatedProperties"
                    | "unevaluatedItems"
            )
        })
    })
}

fn containers(
    s: &Json,
    v: Value,
    path: &str,
    issues: &mut Vec<Issue>,
    next: impl Fn(&Json, &Value, &str, &mut Vec<Issue>) -> Value,
) -> Value {
    let n = |k: &str| s.get(k).and_then(Json::as_f64);
    if let Value::Array(items) = &v {
        let len = items.len() as f64;
        if let Some(m) = n("minItems").filter(|m| len < *m) {
            issue(issues, path, format!("At least {}", plural(m, "item")));
        }
        if let Some(m) = n("maxItems").filter(|m| len > *m) {
            issue(issues, path, format!("At most {}", plural(m, "item")));
            return v;
        }
        if let Some(item) = s.get("items") {
            let mut out = Vec::new();
            for (i, x) in items.iter().enumerate() {
                if compiled::full(issues) {
                    break;
                }
                out.push(next(item, x, &format!("{path}/{i}"), issues));
            }
            return Value::array(out);
        }
    }
    if let Value::Object(obj) = &v {
        let empty = serde_json::Map::new();
        let props = s.get("properties").and_then(Json::as_object).unwrap_or(&empty);
        let required: Vec<&str> = s
            .get("required")
            .and_then(Json::as_array)
            .map(|a| a.iter().filter_map(Json::as_str).collect())
            .unwrap_or_default();
        let mut out = Object::new();
        if props.is_empty() && required.is_empty() && s.get("additionalProperties").is_none() {
            return v;
        }
        for (k, p) in props {
            if compiled::full(issues) {
                break;
            }
            let at = format!("{path}/{k}");
            match obj.get(k).filter(|x| !matches!(x, Value::Undefined)) {
                None => {
                    if let Some(d) = p.get("default") {
                        out.insert(k.clone(), Value::from(d.clone()));
                    } else if required.contains(&k.as_str()) {
                        issue(issues, &at, "Required");
                    }
                }
                Some(x) => {
                    out.insert(k.clone(), next(p, x, &at, issues));
                }
            }
        }
        for k in required {
            if !props.contains_key(k) && !obj.contains_key(k) {
                issue(issues, &format!("{path}/{k}"), "Required");
            }
        }
        for (k, x) in crate::js::own_properties(obj) {
            if compiled::full(issues) {
                break;
            }
            if props.contains_key(k) || matches!(x, Value::Undefined) {
                continue;
            }
            match s.get("additionalProperties") {
                Some(Json::Bool(false)) => issue(issues, &format!("{path}/{k}"), "Unknown property"),
                Some(extra @ Json::Object(_)) => {
                    out.insert(k.clone(), next(extra, x, &format!("{path}/{k}"), issues));
                }
                _ => {
                    out.insert(k.clone(), x.clone());
                }
            }
        }
        return Value::Object(std::sync::Arc::new(out));
    }
    v
}

fn scalar_rules(s: &Json, v: &Value, path: &str, issues: &mut Vec<Issue>) {
    let n = |k: &str| s.get(k).and_then(Json::as_f64);
    if let Value::String(text) = v {
        let len = text.chars().count() as f64;
        if let Some(m) = n("minLength").filter(|m| len < *m) {
            issue(issues, path, format!("At least {}", plural(m, "character")));
        }
        if let Some(m) = n("maxLength").filter(|m| len > *m) {
            issue(issues, path, format!("At most {}", plural(m, "character")));
        }
        if let Some(p) = s.get("pattern").and_then(Json::as_str)
            && !matches_pattern(p, text)
        {
            issue(issues, path, format!("Does not match {p}"));
        }
        if let Some(f) = s.get("format").and_then(Json::as_str)
            && format_re(f).is_some_and(|r| !r.is_match(text))
        {
            issue(issues, path, format!("Invalid {f}"));
        }
    }
    if let Value::Number(x) = v {
        let x = *x;
        if let Some(m) = n("minimum").filter(|m| x < *m) {
            issue(issues, path, format!("At least {}", num(m)));
        }
        if let Some(m) = n("maximum").filter(|m| x > *m) {
            issue(issues, path, format!("At most {}", num(m)));
        }
        if let Some(m) = n("exclusiveMinimum").filter(|m| x <= *m) {
            issue(issues, path, format!("Greater than {}", num(m)));
        }
        if let Some(m) = n("exclusiveMaximum").filter(|m| x >= *m) {
            issue(issues, path, format!("Less than {}", num(m)));
        }
    }
}
