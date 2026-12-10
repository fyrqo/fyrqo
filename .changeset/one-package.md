---
'fyrqo': minor
'create-fyrqo': minor
---

Fyrqo is one package (RFC 0010). The adapters and the Tauri target are part of `fyrqo` now, under new import paths, and an app needs no other Fyrqo dependency:

| Before | Now |
| --- | --- |
| `@fyrqo/adapter-node` (and every other adapter) | `fyrqo/adapters/node` |
| `@fyrqo/adapter-cloudflare/runtime` | `fyrqo/adapters/cloudflare/runtime` |
| `@fyrqo/target-tauri`, `@fyrqo/target-tauri/client` | `fyrqo/tauri`, `fyrqo/tauri/client` |

`bunx fyrqo migrate one-package` makes these changes for you (imports, tsconfig and `package.json`).

Every other import (`fyrqo`, `fyrqo/server`, `fyrqo/config`, …) is unchanged. `wrangler`, `@cloudflare/workers-types` and `@tauri-apps/api` are optional peers of `fyrqo`, installed by the apps that deploy there (`fyrqo add cloudflare` does it). The `@fyrqo/*` packages get one last release that re-exports the new paths, and are then deprecated; replace them in your imports and remove them from `package.json`. `fyrqo sync` writes the route, channel and API types for the new paths (`fyrqo/router`, `fyrqo/realtime`, `fyrqo/client`).

`create-fyrqo`: new apps depend on `fyrqo` alone and import their adapter from `fyrqo/adapters/<name>`.
