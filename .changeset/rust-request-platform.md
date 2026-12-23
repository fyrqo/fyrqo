---
"fyrqo": patch
---

Give a Rust function the platform of its own request. In 0.22.0 and earlier, `ctx` in a Rust function could carry the address, client certificate and request id of a request that ran at the same time. This concerns `#[fyrqo::export]` and `#[fyrqo::api]` functions with a `ctx: &fyrqo::Ctx` parameter on the Rust runtime. Update, rebuild and deploy an app that has one. Its code can stay as it is, except in these cases:

- A job, a schedule, `init`, `onStart`, your own cron and queue handlers on Cloudflare, and a page or endpoint cached for everyone (`revalidate`) have no visitor. `client_address()`, `country()`, `tls_peer()`, `request_id()` and `trace_id()` are `None` there. Send a job what it needs in its payload.
- The same goes for a task or thread that a Rust function starts itself (`tokio::spawn`). Read these values before you start it, or hand the work to `ctx.platform.wait_until`, which keeps the platform of the request.
- The handlers of a channel keep the platform of the request that opened the connection. On Cloudflare they run in the room's Durable Object, which knows no visitor: `fetch` and the bindings now always work there.
- If you wrote your own host around the `fyrqo` crate: wrap the tasks that `Platform::wait_until` and `Platform::timer` spawn in `fyrqo::platform::inherit`, and implement `without_visitor` where you implement `as_any`. `fyrqo::platform::set_current` now sets the platform for code outside every request, without a visitor. A request no longer replaces it.
- If your Rust code builds a `fyrqo::js::Promise` from a shared future: use `Promise::new` or `fyrqo::defer` instead. The type of its field changed.

On Cloudflare, the work that `init`, `onStart` and your own cron and queue handlers hand to `ctx.platform.wait_until` now finishes. These handlers have the Worker's bindings also when no request came before them.
