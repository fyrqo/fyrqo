---
"fyrqo": patch
---

Client navigation gives a posted form the time it needs, and says when there was no answer.

Changes (Requests): with client navigation, a posted form has no time limit any more, as in a browser without the router. Before, an upload or an action that took longer than 30 seconds was cut off, while the server went on with it. A `navigation.fetchTimeout` in your config counts for forms too, from when the form is sent. For a form with files it starts with the answer.

Changes (Requests): with client navigation, a form that got no answer has the attribute `data-nav-error` until it is sent again. It stays on the page with everything that was typed, also when a proxy answers for your server (`502`, `503`, `504`), or when the answer is no page and has `Retry-After`. Before, an empty form or the bare text of the answer took its place.

**What to do:** show a message next to the button while the form has `data-nav-error`. The navigation guide has an example.

A form that is sent again unchanged is the same request with the same `Idempotency-Key`. A page that exports `idempotent` places one order then, and shows the answer to the first request. Before, each click had a key of its own.

Changes (API): the `409` for an `Idempotency-Key` whose first request still runs has `Retry-After: 1`, on both servers.

Changes (API): an upload (`multipart/form-data`) that a client sends again with the same `Idempotency-Key` is the same request, on both servers. Before, it got a `422`, because a client makes a new boundary each time it sends a form.
