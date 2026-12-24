---
'fyrqo': patch
---

In the browser, `<ErrorBoundary>` also takes the error of an expression, a condition or a `<Show>` that stands beside another child (`<ErrorBoundary><p>…</p>{total()}</ErrorBoundary>`), on the first render and on each later update. Until now the error left the boundary, and the visitor saw an empty or old part of the page instead of the fallback. An expression beside others is also run again only when a signal of its own changes.

Changes (Pages): an app with islands loads other `client code` for it, `at most 0.1 KB more` with Brotli.

Changes (Pages): the small `<script…>` in a page that starts its islands does what it did, with other names for some of its variables.
