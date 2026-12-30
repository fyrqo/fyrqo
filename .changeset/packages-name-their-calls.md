---
"fyrqo": minor
---

A package with a Duoryn form of its object can say which methods the form has: `calls` in `fyrqo.native` of its `package.json`, beside `asks`. A route that uses any other method stays JavaScript, and the build names it. Without `calls` the form is asked for every method, as before.
