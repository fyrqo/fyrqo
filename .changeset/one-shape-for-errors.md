---
"fyrqo": patch
---

Every error of an API is JSON in one shape, and what a page refuses is the app's error page.

Changes (API): an error answered as JSON is an RFC 9457 problem, with the `Content-Type` `application/problem+json`. So is what the server itself refuses, which was plain text: a wrong method, a form from another site, a body over a limit, a rate limit, and an Idempotency-Key that cannot be used.

**What to do:** where other code compares the content type of an error with `application/json` before it parses the body, let it accept `application/problem+json` too. Where it looks for the words of a refusal, such as `Method Not Allowed`, let it read `detail`.

Changes (API): the JSON of an error has two more fields in front, `"type": "about:blank"` and `"title": "…"`, which names the status.

Changes (API): the text of an error is in its `"detail": "…"`, as the RFC has it. The error that the typed client throws has that text as its message (it was HTTP 404). The field message still holds it too, for code that reads the earlier shape.

Changes (Pages): in an app with pages, a browser gets the app's error page (`Content-Type: text/html`) for what the server itself refuses, also at the address of an endpoint: a wrong method, a form from another site, a body over a limit, a rate limit, and an Idempotency-Key that cannot be used. It was plain text.

Changes (Pages): a request of a browser that the server refuses shows a whole page at any address (`/…`), with the status in its title: `<title>…4…</title>` for 403, 405, 413 and 429. It showed a few words.

Changes (Pages): what the server says when it refuses a browser's request (Method Not Allowed, Too Many Requests) stands inside the error page, before its `</body></html>`. It was the whole answer.

**What to do:** a program that looks for these words and asks as a browser does (`Accept: text/html`) sends `Accept: application/json` and reads `detail`, or goes by the status.

Changes (Servers): what the server itself refuses (405, the 403 for a form from another site, 413, 429) says `Cache-Control: no-store`, so that no cache keeps it. It said nothing.

Changes (Servers): the 403 for a form from another site and the 413 for a body over a limit say in `RateLimit` how much is left of the rate limit of their route, as its other answers do.

Changes (Servers): the 403 for a form from another site and the 413 for a body over a limit name the rate limit of their route in `RateLimit-Policy`, as its other answers do.

Changes (Servers): a compressed 429 is sent in one piece, with its `Content-Length`.

Changes (Servers): a compressed 429 has no `Transfer-Encoding: chunked` any more, because its length is known.

Changes (Servers): where compression is on, the page that takes the place of a few words is compressed like any other, and its `Vary: …Accept-Encoding` tells caches so. Those words were too short for it.

Changes (Servers): such a page arrives with `Content-Encoding: br` where the browser takes that.

Changes (API): an endpoint of the TypeScript server that returns data in place of a `Response` answers with a 500, and the log says `GET /users returned an array, not a Response. For data, return json(data).` (so does the answer in `fyrqo dev`). It was a 200 with an empty body, or an error that named neither. An app with `codecs` still returns data.

Changes (Rust): on the Rust server, a body that is no JSON, where an endpoint reads it with ctx.request.json(), is refused with `Invalid JSON`, as on the TypeScript server. The words of its parser stood behind that.

Changes (Requests): a page beside a `+server.ts` without a `GET` answers every `GET` and `HEAD`. Clients that do not ask for HTML by name, such as link previews, uptime checks and `curl`, got a 405.

Changes (Requests): the `Allow` of a 405 names what the page at that address answers too, beside the methods of its endpoint.

Changes (Servers): in an app with pages, an error answered as JSON carries `Vary: Accept`, because a browser gets the error page at the same address: a cache that keeps a 404 for a while could give the JSON to a visitor.

Changes (Servers): at an address that has a page and an endpoint with a `GET`, errors carry `Vary: Accept` as every other answer there does, so a cache keeps the two apart.
