---
"fyrqo": patch
---

A blue-green deployment ends although visitors still hold the old release.

Changes (Apps): behind the built-in proxy, `fyrqo deploy apply` tells the old unit of `runtime.json` to stop as soon as the new release is verified. Its server sends the clients of channels away, and they connect to the new one. After `deploy.drainTimeout` the proxy closes what is left, and the deployment says how many connections that were. Before, `apply` failed when a visitor had a channel or a long stream open. `fyrqo deploy proxy` also warns when the app has limits by address and nothing names the visitors: it would take them all for one.

**What to do:** restart `fyrqo deploy proxy` with this version before the next `apply`. With `runtime.json`, let the `drain` step of your control program report `idle` for a unit that has stopped.
