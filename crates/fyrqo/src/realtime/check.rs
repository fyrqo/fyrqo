//! What a channel sends, compared with its contract: a call's reply and the events, as an endpoint's answers are with
//! their `responses` (`api.validateResponses`). The TS runtime does the same, with the same words
//! (`packages/fyrqo/src/realtime/check.ts`).

use indexmap::IndexMap;
use serde_json::Value as Json;

use super::Channel;
use crate::Value;
use crate::schema::{Issue, validate};

/// What is wrong with `value`, as the client gets it.
fn misfits(schemas: &IndexMap<String, Json>, optional: Option<&Vec<String>>, name: &str, value: &Value) -> Vec<Issue> {
    let Some(schema) = schemas.get(name) else { return Vec::new() };
    let missing = matches!(value, Value::Undefined);
    if missing && optional.is_some_and(|o| o.iter().any(|n| n == name)) {
        return Vec::new();
    }
    match if missing { Ok(Json::Null) } else { value.json_tree() } {
        Ok(json) => validate(schema, &Value::from(json), "", false).1,
        // What has no JSON form fails where it is sent.
        Err(_) => Vec::new(),
    }
}

fn with(detail: &str, issues: &[Issue]) -> String {
    let lines = issues.iter().map(|i| format!("\n  {}: {}", if i.path.is_empty() { "/" } else { &i.path }, i.message));
    format!("{detail}{}", lines.collect::<String>())
}

/// The problem of a reply that breaks its schema, also in the log. `None`: it is as the contract says.
pub(super) fn reply(channel: &Channel, call: &str, value: &Value) -> Option<(String, Vec<Issue>)> {
    let sent = channel.schemas.as_ref()?.sent.as_ref()?;
    let issues = misfits(&sent.replies, sent.replies_optional.as_ref(), call, value);
    if issues.is_empty() {
        return None;
    }
    let detail = format!("The reply to \"{call}\" of channel {} does not match its schema.", channel.name);
    eprintln!("[fyrqo] {}", with(&detail, &issues));
    Some((detail, issues))
}

/// Nobody waits for the answer to an event: it goes out all the same, and the log says what is wrong with it.
pub(super) fn event(channel: &Channel, event: &Value, value: &Value) {
    if let Some(wrong) = misfit_event(channel, event, value) {
        eprintln!("[fyrqo] {wrong}");
    }
}

fn misfit_event(channel: &Channel, event: &Value, value: &Value) -> Option<String> {
    let sent = channel.schemas.as_ref()?.sent.as_ref()?;
    let (event, channel) = (event.to_js_string(), &channel.name);
    if !sent.events.contains_key(&event) {
        return Some(format!("Channel {channel} sends \"{event}\", an event its contract does not name."));
    }
    let issues = misfits(&sent.events, sent.events_optional.as_ref(), &event, value);
    let detail = format!("The event \"{event}\" of channel {channel} does not match its schema.");
    (!issues.is_empty()).then(|| with(&detail, &issues))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The words of `packages/fyrqo/test/realtime/contract.test.ts`.
    #[test]
    fn what_a_channel_sends_is_compared_with_its_contract() {
        let item = json!({ "type": "object", "properties": { "id": { "type": "integer" } }, "required": ["id"] });
        let contract = |sent: Json| serde_json::from_value(json!({ "client": {}, "rpc": {}, "sent": sent })).unwrap();
        let sent = json!({
            "events": { "item": item, "gone": item },
            "replies": { "list": { "type": "array", "items": item }, "latest": item },
            "eventsOptional": ["gone"],
            "repliesOptional": ["latest"],
        });
        let channel = Channel::new("news").schemas(contract(sent));
        let event = |name: &str, value: Json| misfit_event(&channel, &Value::str(name), &Value::from(value));
        let wrong = "The event \"item\" of channel news does not match its schema.";
        assert_eq!(event("item", json!({ "id": 1 })), None);
        assert_eq!(event("item", json!({ "id": "x" })), Some(format!("{wrong}\n  /id: Expected integer")));
        assert_eq!(
            event("itm", json!({ "id": 1 })).as_deref(),
            Some("Channel news sends \"itm\", an event its contract does not name.")
        );
        // Without data: `null` for the client, which only one of the two may be.
        let nothing = |name: &str| misfit_event(&channel, &Value::str(name), &Value::Undefined);
        assert_eq!(nothing("item"), Some(format!("{wrong}\n  /: Expected object")));
        assert_eq!(nothing("gone"), None);

        let (detail, issues) = reply(&channel, "list", &Value::from(json!([{ "id": 1 }, { "id": "two" }]))).unwrap();
        assert_eq!(detail, "The reply to \"list\" of channel news does not match its schema.");
        assert_eq!(issues, [Issue { path: "/1/id".into(), message: "Expected integer".into() }]);
        assert!(reply(&channel, "list", &Value::from(json!([{ "id": 1 }]))).is_none());
        assert!(reply(&channel, "latest", &Value::Undefined).is_none());

        // A build that does not ask for it has none of these schemas.
        let production = Channel::new("news").schemas(contract(Json::Null));
        assert_eq!(misfit_event(&production, &Value::str("itm"), &Value::Null), None);
        assert!(reply(&production, "list", &Value::Null).is_none());
    }
}
