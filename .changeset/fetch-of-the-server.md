---
"fyrqo": patch
---

Changes (Requests): `fetch` of a loader, an endpoint or a job does the same on both runtimes in more cases. A `POST`, `PUT` or `PATCH` without a body says `content-length: 0`, which some servers insist on. And the Rust server reads three kinds of compressed answers that it refused with `fetch failed`: one in several gzip parts, a `deflate` one without its usual header, and one that is filled up with zeros after its end.

Changes (Requests): `fetch` on the server refuses an address with a user name or a password in it (`https://user:secret@host/`) with a `TypeError`, as the Fetch standard says, also when a redirect leads there. Bun sent them, Node refused with an error that named them, and the Rust server left them out.

**What to do:** where your code calls such an address, take the two out of it and send them in the `authorization` header, whose value is `Basic ` and the Base64 of `user:secret`. Keep that finished value in the environment, `headers: { authorization: ctx.platform.env.SHOP_AUTH }`: code for the Rust server has no `btoa`.
