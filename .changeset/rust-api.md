---
"fyrqo": minor
---

Publish Rust functions as typed JSON endpoints with `#[fyrqo::api(GET, "/items/[id]")]`. Fyrqo generates the route, request validation, OpenAPI contract and client types for the app's backend crate. The same endpoint runs through the development addon and the native compiler.
