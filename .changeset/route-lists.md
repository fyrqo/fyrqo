---
'fyrqo': minor
---

`backend.routes` (`include` / `exclude`) chooses which routes a build serves, on both runtimes, replacing `backend.mode`. A path in any rule (route lists, `headers`, `rateLimit`) is now a base covering everything under it, by whole segments (`/api` matches `/api/users`, never `/apiary`); `*` is one segment and `{ path, exact: true }` one path. Routes left out are not bundled or prerendered and answer 404; the static server follows the lists; `--include` / `--exclude` and `FYRQO_ROUTES_INCLUDE` / `FYRQO_ROUTES_EXCLUDE` narrow them at deploy time. Upgrading: `mode: 'api'` becomes `routes: { include: ['/api'] }`, `--mode api` becomes `--include /api`; a header or rate-limit rule like `/feed.xml` now also covers `/feed.xml/…`.
