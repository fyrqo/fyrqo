---
"fyrqo": patch
---

A blue-green deployment ends although visitors still hold the old release.

Changes (Servers): behind the built-in proxy of a blue-green deployment, `fyrqo deploy apply` tells the old unit of `runtime.json` to stop as soon as the new release is verified. Its server sends the clients of channels away, and they connect to the new one. After `deploy.drainTimeout` the proxy closes what is left, and the deployment says how many connections that were. Before, `apply` failed when a visitor had a channel or a long stream open. Where `deploy.drainTimeout` is longer than `server.shutdown.timeout`, the unit is told later by the difference, so uploads and downloads keep their time.

**What to do:** restart `fyrqo deploy proxy` with this version before the next `apply`. With `runtime.json`, let the `drain` step of your control program report `idle` for a unit that has stopped.

Changes (Servers): a container of a blue-green deployment gets the time that its server needs to stop (`docker stop -t`, `podman stop -t`). Docker and Podman ended it after ten seconds, whatever `server.shutdown.timeout` said.

Changes (Servers): `fyrqo deploy proxy` warns when the app has limits by address and nothing names the visitors, as they would all count as one.
