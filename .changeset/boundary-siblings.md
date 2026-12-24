---
'fyrqo': patch
---

In the browser, `<ErrorBoundary>` also takes the error of an expression, a condition or a `<Show>` that stands beside another child (`<ErrorBoundary><p>…</p>{total()}</ErrorBoundary>`), on the first render and on each later update. Until now the error left the boundary, and the visitor saw an empty or old part of the page instead of the fallback. An expression beside others is also run again only when a signal of its own changes.
