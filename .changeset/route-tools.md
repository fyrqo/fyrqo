---
'fyrqo': minor
'create-fyrqo': minor
---

`fyrqo routes` lists every route (page, endpoint or both) and whether `backend.routes`, narrowed by `--include` / `--exclude`, serves it, and warns about a path that matches no route. `bun create fyrqo --include /api --exclude /api/internal` writes the lists into the new app's config. In a terminal, `bun create fyrqo` asks for what the flags leave out (name, TypeScript or Rust, where it deploys, which routes it serves); `--yes` or no terminal takes the defaults.
