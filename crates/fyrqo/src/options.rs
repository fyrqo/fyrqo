//! App options and the client manifest: the same JSON the TypeScript build writes.

// The shapes come from `@fyrqo/spec` (generated into `spec.rs`); this file adds behaviour.
pub use crate::spec::{
    AppOptions, Builtin, CacheOptions, ClientManifest, Css, PathRule, Prerender, RouteCss, RouteLists,
};

impl AppOptions {
    pub fn from_json(json: &str) -> Result<AppOptions, serde_json::Error> {
        serde_json::from_str(json)
    }
    /// CORS settings, unless off (missing or `false`).
    pub fn cors_options(&self) -> Option<&crate::spec::CorsOptions> {
        self.cors.as_ref().and_then(crate::spec::Toggle::on)
    }
    /// Client navigation settings (`None` in document mode).
    pub fn client_navigation(&self) -> Option<crate::js::Value> {
        match &self.navigation {
            None => None,
            Some(serde_json::Value::String(s)) if s == "document" => None,
            Some(serde_json::Value::String(_)) => Some(crate::js::Value::object([("mode", "client".into())])),
            Some(v) => Some(crate::js::Value::from(v.clone())),
        }
    }
    /// Whether pages have Speculation Rules, so browsers make the next one ahead: not with `prerender: false`, in dev
    /// or with client navigation, which fetches pages itself.
    pub fn pages_ahead(&self) -> bool {
        !self.prerender.as_ref().is_some_and(crate::spec::Toggle::is_off)
            && !self.dev
            && self.client_navigation().is_none()
    }
}

impl ClientManifest {
    pub fn from_json(json: &str) -> Result<ClientManifest, serde_json::Error> {
        serde_json::from_str(json)
    }
}
