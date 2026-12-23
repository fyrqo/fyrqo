---
"fyrqo": minor
---

Changes (Hosts): on AWS Lambda, work after the answer is no longer lost: `ctx.defer`, `background()` hooks, the jobs a request
sends and the refresh of a page with `revalidate`. The function now ends when that work is done. With the handler
`index.handler` the visitor waits for it.

**What to do:** give the function a timeout that covers this work (Lambda's default is 3 seconds).

The new handler `index.stream` is for a Function URL with the invoke mode `RESPONSE_STREAM`. The answer goes out as the
page renders, and nobody waits for the work after it.

Scheduled functions on Lambda and Netlify now also finish the jobs that a job sends.
