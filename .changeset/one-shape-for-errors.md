---
"fyrqo": patch
---

Every error of an API is JSON in one shape, and what a page refuses is the app's error page.

Changes (API): an error answered as JSON is an RFC 9457 problem (`application/problem+json`): `{ type, title, status, detail, message }`. `detail` is the text of `error(404, 'No such order')`, and the error that the typed client throws has it as its `message` (it was `HTTP 404`). `message` repeats it for code that reads the earlier shape. A wrong method, a cross-site form, a body over a limit, a rate limit and what `idempotent` refuses were plain text.

**What to do:** where other code compares the content type of an error with `application/json` before it parses the body, let it accept `application/problem+json` too.

Changes (Pages): the server's own refusals at the address of a page (405, the 403 of a cross-site form, 413, 429, and those of `idempotent`) show the app's `+error` page to a browser. They were plain text. They carry `Cache-Control: no-store`.

Changes (API): an endpoint of the TypeScript server that returns data in place of a `Response` answers with a 500, and the log says `GET /users returned an array, not a Response. For data, return json(data).` (so does the answer in `fyrqo dev`). It was a 200 with an empty body, or an error that named neither. An app with `codecs` still returns data.

Changes (Requests): a page beside a `+server.ts` without a `GET` answers every `GET` and `HEAD`. Clients that do not ask for HTML by name, such as link previews, uptime checks and `curl`, got a 405. `Allow` names what the page answers too.

Changes (Servers): in an app with pages, an error answered as JSON carries `Vary: Accept`, because a browser gets the error page at the same address: a cache that keeps a 404 for a while could give the JSON to a visitor. At an address that has a page and an endpoint with a `GET`, the error page carries it too, as every other answer there does.
