---
"fyrqo": minor
---

Changes (Rust): a `#[fyrqo::api]` function whose first parameter is `ctx: &fyrqo::Ctx` gets the request that it answers, on both servers: its headers, cookies, session, path, parameters and `ctx.locals` from your hooks. What it sets there is the request's too. Behind the TypeScript server the request is a copy: what cannot be copied, such as `ctx.db`, is an error that says so.

Changes (Rust): `Err(fyrqo::error(404, "No such item"))` and `Err(fyrqo::redirect("/login", 303))` of such a function are the answer. Any other error stays a 500 whose text is for the log.

Changes (Rust): `#[fyrqo::api(POST, "/items", status = 201)]` sets the status of a success, 200 to 204, also in the OpenAPI document and in the types of the client.

Changes (Rust): on the Rust server, `ctx.request.text()`, `json()` and `formData()` in the handler of a `route()` that has a `body` are an error, as they always were on the TypeScript server: `route()` has read the body. Before, they gave an empty one there. Use `input.body`.

**What to do:** if a `#[fyrqo::api]` function gives a `fyrqo::Error` that a visitor should not see, give `fyrqo::other("…")` instead of `fyrqo::error(…)`: until now, every error of such a function was a 500 without its text.
