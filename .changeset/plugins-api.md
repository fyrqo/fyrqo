---
'fyrqo': minor
---

Plugins (RFC 0031): `definePlugin()` from `fyrqo/server`, listed in `plugins` in `fyrqo.config.ts`. A plugin can
add `before` and `after` hooks, typed values on `ctx` (`derive`), a key in `rules` with a schema, routes, `onStart`
and `onStop`, build files and a config check. A plugin's key is a route rule like the built-in ones: set in the
config by path, per layout, page or endpoint, and per method, with the same precedence, and `null` turns it off;
`fyrqo routes` shows it. `derive` and `before` run in the list's order and `after` in reverse, around `src/hooks.ts`,
layouts, routes and methods; they enter after the 308, 429, 401, cross-site 403 and 413 refusals, just before the
guards, so a refused request runs no plugin code. The build bundles the config's plugin code into the server (the
config itself stays JSON), so `fyrqo dev`, `fyrqo preview` and every adapter run the same plugin values.
`fyrqo sync` writes `.fyrqo/types/plugins.d.ts`, so `ctx` has each installed plugin's values and `Rules` its keys
(`BuiltinRules` is the built-in keys alone). `onStart` and `onStop` also come to `src/hooks.ts`: on `fyrqo/serve` and
the Rust server `onStart` runs once every listener (and the admin port) is open, with requests waiting and readiness
`starting` meanwhile, and a throw closes the listeners and stops the start; `onStop` runs after the drain, before
the remaining connections close, within `server.shutdown.timeout`. Workers and functions start on the first request.
A page's `action` can now carry its own `route({ rules })`, the built-in keys included, over the page's. On the Rust
runtime a plugin runs through its Rust half, a `fyrqo::Plugin` made by a `#[fyrqo::plugin]` function; a plugin
without one gets a warning. `fyrqo/test` adds `pluginConformance`. An app without plugins runs none of this.
