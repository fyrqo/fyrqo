---
'fyrqo': minor
---

Typed forms (RFC 0019, RFC 0021). A page's `action` can `implement` a contract (a `POST` to the page), or be a
`route({ body }, …)`, with a body schema of any source: `s.*`, JSON Schema, or a Standard Schema library. The post is
validated before the action runs, form fields converted by the schema first, on both runtimes. Invalid input renders
the page again with a `400`, and `form.values`, `form.errors` and `form.issues` typed from the schema: a form that
shows its errors without JavaScript. A validation-only library schema in an action fails a Rust build, as a route's
does. See [Typed forms](https://www.fyrqo.com/docs/data-loading#typed-forms).
