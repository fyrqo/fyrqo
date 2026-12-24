---
"fyrqo": patch
---

An async component can show what still waits itself.

Changes (Pages): on the TypeScript servers, another async component, a promise, an `<Await>` or a `<Suspense>` in what an async component returns showed nothing, or its fallback for good. The same held for a page inside an `async` layout, and for what an async component drew before its first `await`. They are shown now, and a `<Suspense>` there streams, as on the Rust server.

Changes (Pages): contexts hold after an `await` in an async component. `useContext` read the default there.

Changes (Pages): an `async` page or layout is called once for each request. It ran again each time something else on the page had arrived.
