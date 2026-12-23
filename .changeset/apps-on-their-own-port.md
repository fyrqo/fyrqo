---
"fyrqo": minor
---

Changes (Servers): `fyrqo start` with several named apps gives each app an address of its own. Before, apps without a `port` all listened on 3000 (or on `PORT`), and on Linux a visitor got any one of them.

- An app with a `port` or a `server.listen` keeps it, also when `PORT` is set. The others get ports in a row: 3000, 3001, 3002 and so on. `--port`, `PORT` or `server.port` at the top of the config is the first one. The start prints each address.
- Two apps with the same address stop the start, with both names. A `server.admin` at the top of the config is such an address, because all apps have it: give each app its own `server.admin.port`. `fyrqo build` and `fyrqo doctor` warn about it before.
- `start()` from `fyrqo/serve` refuses a second app on an address that is in use by the first.
- An empty `HOST` variable counts as not set, as on the Rust server.

**What to do:** if a proxy or a health check uses one port for all apps, look where each app listens now, or give each app a `port`. Two apps with the same address stop the start, so give each app a `server.admin.port` of its own if `server.admin` is at the top of the config.

`fyrqo start web` alone works as before: `PORT`, the app's `port`, or 3000.
