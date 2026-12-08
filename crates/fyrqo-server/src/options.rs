//! Server options: the same keys as `@fyrqo/serve` (`server` in `fyrqo.config.ts`), read
//! from the JSON the build writes. Every default comes from `fyrqo::defaults`.

// The shapes come from `@fyrqo/spec` (generated into `spec.rs`); this file adds behaviour.
pub use crate::spec::{
    CompressionOptions, Encoding, Levels, LimitOptions, ServeOptions, ShutdownOptions, StaticOptions,
};

impl ServeOptions {
    pub fn from_json(json: &str) -> Result<ServeOptions, serde_json::Error> {
        serde_json::from_str(json)
    }

    /// Compression settings, unless turned off (`false`, or `enabled: false`).
    pub fn compression(&self) -> Option<CompressionOptions> {
        match &self.compression {
            Some(fyrqo::spec::Toggle::Off) => None,
            Some(fyrqo::spec::Toggle::On(c)) => (c.enabled != Some(false)).then(|| c.clone()),
            None => Some(CompressionOptions::default()),
        }
    }
}

/// The stage (`FYRQO_ENV`): `dev`, `preview` or `production`.
pub fn stage() -> String {
    match std::env::var(fyrqo::defaults::ENV_STAGE).as_deref() {
        Ok("dev") => "dev".into(),
        Ok("preview") => "preview".into(),
        _ => "production".into(),
    }
}

/// A feature that is off by default: `true`, `{ dev, preview, production }`, or settings.
/// Returns the settings object (`{}` for `true`) when on.
pub fn feature(value: Option<&serde_json::Value>) -> Option<serde_json::Map<String, serde_json::Value>> {
    match value? {
        serde_json::Value::Bool(true) => Some(serde_json::Map::new()),
        serde_json::Value::Object(o) => {
            let per_stage = !o.is_empty() && o.keys().all(|k| k == "dev" || k == "preview" || k == "production");
            if per_stage {
                o.get(&stage()).and_then(serde_json::Value::as_bool).unwrap_or(false).then(serde_json::Map::new)
            } else {
                Some(o.clone())
            }
        }
        _ => None,
    }
}
