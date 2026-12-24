---
"fyrqo": patch
---

Each part of a page that waits for data shows its own.

Changes (Pages): on the TypeScript servers, an `<Await>` without a `fallback`, or an async component, could show what another part of the page had loaded. It happened when it drew rows, async components or a promise in a list, and an async component or a promise came after it: the rows were that part's content. The Rust server showed the right ones.

Changes (Pages): an `<ErrorBoundary>` also shows its fallback for an async component, a promise or a row right inside it that fails. On the TypeScript servers that error went past the boundary, and the visitor got the error page.
