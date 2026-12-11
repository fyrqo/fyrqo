---
'fyrqo': minor
---

`app.islands` sets when islands start loading: `visibleMargin` (how far outside the viewport a `client:visible` island starts, default `200px`), `idleTimeout` (the longest wait for an idle browser, default 2000 ms) and `idleFallback` (the wait in a browser without `requestIdleCallback`, default 200 ms). The build writes them into the island loader, so they add no bytes.
