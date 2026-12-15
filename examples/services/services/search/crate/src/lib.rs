//! The search service's crate: the Rust half of the `stamp` plugin (`src/lib/stamp.ts`).

/// The stamp plugin's options, as its TS half passes them (`rust.options`).
#[derive(serde::Deserialize)]
pub struct StampOptions {
    pub service: String,
}

/// Sets `x-service` on every answer, as the TS half does.
pub struct Stamp {
    service: String,
}

/// Makes the plugin from its options; the build calls it where `plugins` lists the TS half.
#[fyrqo::plugin]
pub fn stamp(options: StampOptions) -> Stamp {
    Stamp { service: options.service }
}

impl fyrqo::Plugin for Stamp {
    fn name(&self) -> &str {
        "stamp"
    }

    fn after<'a>(
        &'a self,
        _ctx: &'a std::sync::Arc<fyrqo::Ctx>,
        _rule: &'a fyrqo::Value,
        mut response: fyrqo::Response,
    ) -> fyrqo::BoxFuture<'a, fyrqo::Result<fyrqo::Response>> {
        Box::pin(async move {
            if let Ok(v) = fyrqo::http::HeaderValue::from_str(&self.service) {
                response.headers_mut().insert("x-service", v);
            }
            Ok(response)
        })
    }
}
