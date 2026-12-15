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

    /// Compression settings when turned on (`true`, or settings without `enabled: false`); off by default.
    pub fn compression(&self) -> Option<CompressionOptions> {
        match self.compression.as_ref().unwrap_or(&serde_json::Value::Bool(fyrqo::defaults::COMPRESSION)) {
            serde_json::Value::Bool(on) => on.then(CompressionOptions::default),
            settings => match serde_json::from_value::<CompressionOptions>(settings.clone()) {
                Ok(c) => (c.enabled != Some(false)).then_some(c),
                Err(e) => {
                    eprintln!("[fyrqo] server.compression is not valid, so responses are not compressed: {e}");
                    None
                }
            },
        }
    }

    /// The required variables (`requiredEnv`, from `env.server` in the config) that are unset or empty: neither
    /// an `env` binding nor in the process environment.
    pub fn missing_env(&self) -> Vec<String> {
        let unset = |name: &String| {
            self.env.get(name).cloned().or_else(|| std::env::var(name).ok()).is_none_or(|v| v.is_empty())
        };
        self.required_env.iter().filter(|name| unset(name)).cloned().collect()
    }
}

/// What a server refuses to start with: every missing variable at once. `@fyrqo/serve` says the same.
pub fn missing_env_message(names: &[String]) -> String {
    format!(
        "[fyrqo] Missing required environment variables: {}. Set them where the server runs, or remove `required` from `env.server` in fyrqo.config.ts.",
        names.join(", ")
    )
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

/// The TLS options in force: `server.tls`, with `FYRQO_TLS_CERT` and `FYRQO_TLS_KEY` (both) taking its place.
pub fn tls_of(options: &ServeOptions) -> Option<crate::spec::TlsOptions> {
    let env =
        |name: &str| options.env.get(name).cloned().or_else(|| std::env::var(name).ok()).filter(|v| !v.is_empty());
    match (env(fyrqo::defaults::ENV_TLS_CERT), env(fyrqo::defaults::ENV_TLS_KEY)) {
        (Some(cert), Some(key)) => {
            Some(crate::spec::TlsOptions { cert, key, ..options.tls.clone().unwrap_or_default() })
        }
        _ => options.tls.clone(),
    }
}
