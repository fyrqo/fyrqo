---
"fyrqo": patch
---

Changes (Rust): a `#[fyrqo::api]` endpoint checks a body the way serde reads it. A field with `skip_serializing_if` and no `default` is required, and `#[serde(deny_unknown_fields)]` refuses other names. Both let a wrong body through before, and the answer was a 500 instead of a 400.

Changes (Rust): in the OpenAPI document and in the typed client, the answer of such an endpoint has every field that Rust writes: `Option<T>` is `T | null`, and a field with `default` is always there. Only a field with `skip_serializing_if` can be missing. Both were optional before.

Changes (Rust): the build stops at `#[serde(alias)]` on a body and at a `Serialize` or `Deserialize` written by hand, names what it does not support, and reads `#[cfg]` and `#[cfg_attr]` on fields. A name such as `#[serde(rename = "from")]` no longer stops it.

**What to do:** where the build stops at an `alias`, remove it, or write the endpoint as a `+server.ts` that calls a `#[fyrqo::export]` function. The alias never worked: a request with it was refused.
