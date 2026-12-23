---
"fyrqo": patch
---

A cache store that fails or hangs no longer stops a page with `revalidate`. The page is rendered when the store gives no copy within a second. A copy is written after the answer is sent, and once a second at most, as Workers KV wants it. A failure is reported once, to `handleError` or the log, until the store works again.

Each build now has its own copies. After a deploy nobody gets a page of the last build any more, whose scripts and styles may be gone. The first request for each page renders it anew. The same app built twice counts as one build.

**What to do:**

- A CDN in front of your app still keeps the pages of the last build. Purge it when you deploy.
- A store of your own should let a copy expire after the `ttl` that `set` gets, in seconds. Otherwise the copies of earlier builds stay in it. In Rust, `CacheStore` has a new method for that, `set_with_ttl`. A store without it works as before.
- With the copies in Workers KV, delete the keys under `cache:` once. No build reads those of earlier versions any more, and some of them never expire: all that the Rust runtime wrote, and those of a route that names only `tags`. New copies expire on both runtimes, after 30 days at the latest.

The copies that the build renders (`prerender` with `revalidate`) stay in memory. They are no longer written to the store.
