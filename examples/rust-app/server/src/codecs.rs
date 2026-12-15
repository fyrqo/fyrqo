//! The Rust half of the NDJSON codec in `src/hooks.ts` (RFC 0031 §6): one JSON value per line. `fyrqo build`
//! registers it on the Rust server by its `#[fyrqo::codec]` type; the same bytes and messages as the TS half.

use fyrqo::Value;
use fyrqo::codec::Codec;

#[fyrqo::codec("application/x-ndjson")]
#[derive(Default)]
pub struct Ndjson;

impl Codec for Ndjson {
    fn media_type(&self) -> &str {
        "application/x-ndjson"
    }

    fn decode(&self, body: &[u8]) -> Result<Value, String> {
        let text = String::from_utf8_lossy(body);
        let mut out = Vec::new();
        for (i, line) in text.split('\n').filter(|l| !l.trim().is_empty()).enumerate() {
            let v: fyrqo::serde_json::Value =
                fyrqo::serde_json::from_str(line).map_err(|_| format!("line {} is not JSON", i + 1))?;
            out.push(Value::from(v));
        }
        Ok(Value::array(out))
    }

    fn encode(&self, data: &Value) -> Result<Vec<u8>, String> {
        let items = match data {
            Value::Array(a) => a.to_vec(),
            v => vec![v.clone()],
        };
        Ok(items.iter().map(|v| format!("{}\n", v.to_json().unwrap_or_default())).collect::<String>().into_bytes())
    }
}
