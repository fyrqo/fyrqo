---
'fyrqo': patch
---

An answer without a `Content-Type` keeps its bytes behind `revalidate`, on the JavaScript and the Rust server. The cache took
it for a text, so an image or a file without a type came back damaged. Now only what is valid UTF-8 is kept, and everything
else is made anew for each request. The copies that the build makes follow the same rule. A byte order mark at the start of
a text stays there on the JavaScript server.

A repeat with the same `Idempotency-Key` gets a text without a type as `text/plain` again on Bun, like the first request. It
went out as `application/octet-stream`.

Changes (Requests): behind `revalidate`, a text whose bytes are not UTF-8, such as one in `iso-8859-1`, is no longer kept, so
the route runs for each request. It was kept with damaged letters.

**What to do:** send texts in UTF-8 where you want a copy of them.

Changes (Requests): on Node and Deno, a copy of bytes or of a stream without a type has no `Content-Type`, like the answer
itself. It had `text/plain`.
