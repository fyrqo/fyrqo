---
'fyrqo': minor
---

Before the first paint (RFC 0014): `app.beforePaint` modules (`export default beforePaint(…)` with helpers from the new `fyrqo/before-paint`) become minified inline scripts in every page's `<head>` on both runtimes, checked for size, `import()` and secrets; `persist.reflect` mirrors a store's fields onto `<html>` from the saved copy with no code; `persist.source` (`'storage'`, `'server'` or a function) says whether the server's snapshot or the saved copy wins; `bootValue(name)` reads what a before-paint script handed over.
