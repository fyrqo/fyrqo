---
"fyrqo": patch
---

An `<ErrorBoundary>` around a `<Suspense>` shows its fallback when the slow data fails.

Changes (Pages): when a region that streams fails or passes `renderTimeout`, it is replaced by what the nearest `<ErrorBoundary>` around it shows, on both servers. Only a boundary inside the region was asked, so "Loading…" stayed on the page. As with every error that a boundary shows, the log and `handleError` do not hear of it. Without a boundary the region still keeps its fallback.

Changes (Pages): on the TypeScript server, `useContext` gives a region that streams the value that provide() set around it. It gave the default.

Changes (Rust): on the Rust server, a region that passes `renderTimeout` is reported in the log and to `handleError`, as on the TypeScript server.
