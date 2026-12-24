//! What compiled TypeScript writes with `console.log(…)` and its like: one line for each call, as the TypeScript servers
//! write it. An object or a list is its JSON here: each JavaScript engine draws those its own way.

use crate::js::{Value, number_to_string, parse_float, parse_int};

/// `console.log(…)`, `console.info(…)` and `console.debug(…)` of these values: to standard output.
pub fn out(values: &Value) {
    crate::log::out(format_args!("{}", line(values)));
}

/// `console.warn(…)` and `console.error(…)` of these values: to standard error.
pub fn err(values: &Value) {
    crate::log::err(format_args!("{}", line(values)));
}

/// The values with a space between them. A text that comes first may have places for those after it: `'%s: %d ms'`.
fn line(values: &Value) -> String {
    let Value::Array(values) = values else { return shown(values) };
    let mut rest = values.iter();
    let mut words = Vec::with_capacity(values.len());
    if let (Some(Value::String(first)), true) = (values.first(), values.len() > 1) {
        rest.next();
        words.push(filled(first, &mut rest));
    }
    words.extend(rest.map(shown));
    words.join(" ")
}

/// `text` with its places (`%s`, `%d`, `%j`…) filled from `values`. One that no value is left for stays as it is.
fn filled<'a>(text: &str, values: &mut impl Iterator<Item = &'a Value>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut parts = text.split('%');
    out.push_str(parts.next().unwrap_or_default());
    while let Some(part) = parts.next() {
        let Some(kind) = part.chars().next() else {
            // `%%`: a percent sign, and the text up to the next one is no place.
            out.push('%');
            out.push_str(parts.next().unwrap_or_default());
            continue;
        };
        let value = if "sdifjoOc".contains(kind) { values.next() } else { None };
        let Some(value) = value else {
            out.push('%');
            out.push_str(part);
            continue;
        };
        out.push_str(&match kind {
            'd' => number_to_string(value.to_number()),
            'i' => parse_int(value).to_js_string(),
            'f' => parse_float(value).to_js_string(),
            // A style, for a browser's console.
            'c' => String::new(),
            _ => shown(value),
        });
        out.push_str(&part[1..]);
    }
    out
}

/// An error further down in an object or a list is written as JSON has it, `{}`.
const LEVELS: usize = 8;

/// A value on its own: a text as it is, an error as its name and message, also in an object or a list.
fn shown(value: &Value) -> String {
    match value {
        Value::Array(_) | Value::Object(_) if has_error(value, LEVELS) => {
            with_messages(value, LEVELS).to_json().unwrap_or_default()
        }
        Value::Array(_) | Value::Object(_) => value.to_json().unwrap_or_default(),
        _ => value.to_js_string(),
    }
}

fn has_error(value: &Value, levels: usize) -> bool {
    match value {
        Value::Error(_) => true,
        Value::Array(items) if levels > 0 => items.iter().any(|v| has_error(v, levels - 1)),
        Value::Object(fields) if levels > 0 => fields.values().any(|v| has_error(v, levels - 1)),
        _ => false,
    }
}

/// `value` with the name and message of each error in its place.
fn with_messages(value: &Value, levels: usize) -> Value {
    match value {
        Value::Error(_) => Value::str(value.to_js_string()),
        Value::Array(items) if levels > 0 => Value::array(items.iter().map(|v| with_messages(v, levels - 1)).collect()),
        Value::Object(fields) if levels > 0 => {
            Value::object(fields.iter().map(|(key, v)| (key.as_str(), with_messages(v, levels - 1))))
        }
        _ => value.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::line;
    use crate::answers::caught;
    use crate::js::{Value, json_parse};

    fn printed(values: &str) -> String {
        line(&json_parse(values).expect("JSON"))
    }

    #[test]
    fn values_are_written_as_javascript_writes_them() {
        assert_eq!(printed(r#"["GET", "/a b", 1.5, 20, true, null]"#), "GET /a b 1.5 20 true null");
        assert_eq!(printed(r#"[{ "a": ["x", 1], "b": null }, [1, "2"], ""]"#), r#"{"a":["x",1],"b":null} [1,"2"] "#);
        assert_eq!(printed("[]"), "");
        assert_eq!(line(&Value::array(vec![Value::Undefined, Value::str("é\n")])), "undefined é\n");
    }

    #[test]
    fn an_error_in_a_list_or_an_object_says_what_it_was() {
        let error = || caught(crate::other("no \"shelf\" 7"));
        assert_eq!(line(&Value::array(vec![Value::str("failed:"), error()])), "failed: Error: no \"shelf\" 7");
        let about = Value::object([("id", Value::from(7)), ("error", error())]);
        let all = Value::array(vec![Value::Null, Value::object([("cause", error())])]);
        assert_eq!(
            line(&Value::array(vec![about, all])),
            r#"{"id":7,"error":"Error: no \"shelf\" 7"} [null,{"cause":"Error: no \"shelf\" 7"}]"#
        );
    }

    #[test]
    fn a_first_text_has_places_for_the_values_after_it() {
        assert_eq!(printed(r#"["%s took %d ms", "/a", 3, "more", 4]"#), "/a took 3 ms more 4");
        assert_eq!(
            printed(r#"["%i%% of %f, %j%c.", "12.7px", "1.5e", { "a": 1 }, "color: red"]"#),
            r#"12% of 1.5, {"a":1}."#
        );
        // Alone, or with too few values, or with a letter that is no place, it is a text like any other.
        assert_eq!(printed(r#"["100% of %s"]"#), "100% of %s");
        assert_eq!(printed(r#"["%s and %s, 5% x, %", "a"]"#), "a and %s, 5% x, %");
        assert_eq!(printed(r#"[1, "%s", 2]"#), "1 %s 2");
    }
}
