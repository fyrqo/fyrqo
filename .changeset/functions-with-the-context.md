---
"fyrqo": minor
---

Changes (Languages): in a server in Duoryn, a function of the app may take `ctx`: `const user = await currentUser(ctx)`, from any file, called by endpoints, loaders, guards, `before` hooks and other functions. The headers and cookies that it sets, and that it read a cookie, count for the answer. A function may also throw `redirect()`. Both kept a route in JavaScript before.
