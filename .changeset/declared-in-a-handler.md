---
"fyrqo": patch
---

Changes (State): a preference (`preference()`) or a store with `persist.reflect` that nothing but an event handler uses is on `<html>` from the first byte of each page, like every other one: `<html data-text-size="large">`. Before, the build did not find it, so each new page showed the default again, and on the page with the button the first click seemed to do nothing. The build warns when it cannot load the module that declares it. A preference also sets its attribute when it reads a saved choice on a page that came without it.

**What to do:** nothing. If you imported the module in your root layout only to have it found, you can take that import out.
