---
'fyrqo': patch
---

A body that `ctx.request.json()` or `ctx.request.formData()` can't read is always a 400. The TypeScript server answered with a 500, and logged an error, when unreadable JSON came without a JSON `Content-Type`, or when a body was no form. The Rust server read a body as a form when its `Content-Type` was another one; it now says `Expected a form` too.

Changes (API): an endpoint such as those under `/api/…` answers with a `400` instead of a `500` when it reads a body as JSON or as a form and the body is neither. Nothing is logged for it any more.

Changes (API): the answer to JSON that can't be read says `Invalid JSON`, where the TypeScript server said `Something went wrong`.

Changes (Rust): a body is read as a form only when its Content-Type is one of a form, URL-encoded or multipart, as on the TypeScript server. With another one, or none, the answer is a 400.

**What to do:** clients that send a form to a Rust server without a Content-Type have to name it. Browsers and `fetch` with a `FormData` or `URLSearchParams` do.
