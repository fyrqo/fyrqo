---
'fyrqo': patch
---

Keep the older browser targets for `css.transpile` on Bun 1.5. Use a fallback declaration for properties such as `light-dark()` that the bundler can leave intact. Reduce repeated work in DOM bindings, route stylesheet loading and request authentication. Restore a saved preference without writing it back and handle a cleared preference record.
