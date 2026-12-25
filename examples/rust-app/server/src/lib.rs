//! Rust the TS app calls: `import { greet } from 'rust:rust_app_server'`.
//! In `fyrqo dev` it runs as a native addon; `fyrqo build` links it into the server binary.

pub mod codecs;

/// A greeting (any Rust crate can be used here).
#[fyrqo::export]
pub fn greet(name: &str) -> String {
    let name = name.trim();
    format!("Hello, {}!", if name.is_empty() { "world" } else { name })
}

#[derive(serde::Serialize)]
pub struct Stats {
    pub words: usize,
    pub chars: usize,
}

/// Async functions and `Result` work too: an `Err` becomes a thrown error in TS.
#[fyrqo::export]
pub async fn stats(text: String) -> Result<Stats, String> {
    if text.len() > 10_000 {
        return Err("text too long".into());
    }
    Ok(Stats { words: text.split_whitespace().count(), chars: text.chars().count() })
}

/// Gives back what it got: any value that JSON has a form for.
#[fyrqo::export]
pub fn echo(value: fyrqo::serde_json::Value) -> fyrqo::serde_json::Value {
    value
}

/// A Rust-first JSON endpoint. Both runtimes validate the path, query and body before dispatch.
#[fyrqo::api(POST, "/api/stats/[limit]")]
pub async fn count(limit: u16, trim: Option<bool>, body: String) -> Result<Stats, String> {
    let text = if trim.unwrap_or(false) { body.trim() } else { &body };
    stats(text.chars().take(usize::from(limit)).collect()).await
}

/// In `src/routes/orgs/[orgId]` by its URL: that folder's guard, rules and hooks cover it. The route has the folder's
/// name for the parameter, `/orgs/[orgId]/members/[id]`; the function keeps its own.
#[fyrqo::api(GET, "/orgs/[org_id]/members/[id]")]
pub fn member(id: u32, org_id: String) -> String {
    format!("member {id} of {org_id}")
}

#[fyrqo::api(PUT, "/orgs/[org_id]/members/[id]")]
pub fn rename_member(org_id: String, id: u32, body: String) -> String {
    format!("member {id} of {org_id} is {body}")
}

/// In `src/routes/(staff)/reports`: a group is not in the URL, so the path need not name it.
#[fyrqo::api(GET, "/reports/[year]")]
pub fn report(year: u16) -> String {
    format!("report of {year}")
}

/// No folder is at `/queue`, so the path names the group to be in it. The URL stays `/queue`.
#[fyrqo::api(GET, "/(staff)/queue")]
pub fn waiting() -> u32 {
    3
}

/// The tenant plugin's options, as its TS half passes them (`rust.options`).
#[derive(serde::Deserialize)]
pub struct TenantOptions {
    pub header: String,
}

/// The Rust half of `src/plugins/tenant.ts` (RFC 0031): the same `derive`, rule and `after`, so both runtimes answer
/// alike.
pub struct Tenant {
    header: String,
}

/// Makes the plugin from its options; the build calls it where `plugins` lists the TS half.
#[fyrqo::plugin]
pub fn tenant(options: TenantOptions) -> Tenant {
    Tenant { header: options.header }
}

impl fyrqo::Plugin for Tenant {
    fn name(&self) -> &str {
        "tenant"
    }

    fn derive<'a>(&'a self, ctx: &'a std::sync::Arc<fyrqo::Ctx>) -> fyrqo::BoxFuture<'a, fyrqo::Result<fyrqo::Value>> {
        let tenant = ctx.headers.get(self.header.as_str()).and_then(|v| v.to_str().ok()).unwrap_or("public");
        let derived = fyrqo::Value::object([("tenant", fyrqo::Value::str(tenant))]);
        Box::pin(async move { Ok(derived) })
    }

    fn before<'a>(
        &'a self,
        ctx: &'a std::sync::Arc<fyrqo::Ctx>,
        rule: &'a fyrqo::Value,
    ) -> fyrqo::BoxFuture<'a, fyrqo::Result<fyrqo::plugin::Before>> {
        Box::pin(async move {
            if rule.get("required").truthy() && ctx.derived("tenant").to_js_string() == "public" {
                let message = format!("{} is required", self.header);
                return Ok(fyrqo::plugin::Before::Answer(fyrqo::json_status(
                    &fyrqo::serde_json::json!({ "message": message }),
                    400,
                )));
            }
            Ok(fyrqo::plugin::Before::Next(fyrqo::Value::Undefined))
        })
    }

    fn after<'a>(
        &'a self,
        ctx: &'a std::sync::Arc<fyrqo::Ctx>,
        _rule: &'a fyrqo::Value,
        mut response: fyrqo::Response,
    ) -> fyrqo::BoxFuture<'a, fyrqo::Result<fyrqo::Response>> {
        Box::pin(async move {
            if let Ok(v) = fyrqo::http::HeaderValue::from_str(&ctx.derived("tenant").to_js_string()) {
                response.headers_mut().insert("x-tenant", v);
            }
            Ok(response)
        })
    }
}

/// Native implementation of the same store as the development server's scratch driver.
pub fn scratch() -> std::sync::Arc<dyn fyrqo::data::KvStore> {
    std::sync::Arc::new(fyrqo::data::MemoryKv::new())
}
