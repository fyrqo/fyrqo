---
"fyrqo": minor
---

Changes (Requests): `fetchPublic(url, init)` from `fyrqo/server` is `fetch` for an address that a visitor typed, such as a link to preview or a webhook to call. It reaches public addresses only, on both servers: a name is looked up once, refused when any of its addresses is private, loopback, link-local, shared or reserved, and the connection goes to an address that was checked. Each redirect is checked the same way. The limits of `server.fetch` hold.

Changes (Rust): `fyrqo::fetch::fetch_public` is the same for Rust code. A host with its own `Platform` implements `Platform::fetch_public`; until then such a call is refused.

**What to do:** where your server calls an address that came from a visitor, use `fetchPublic` in place of `fetch`. Vercel's Edge runtime and Deno before 2.9 refuse every call of it.
