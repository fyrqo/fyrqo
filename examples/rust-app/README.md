# Rust-backend example

The output of `bun create fyrqo rust-app --backend rust`, wired to this repository.

- `bun run dev`: the TS app on Bun; `server/` runs as a native addon.
- `bun run build`: pages, loaders and endpoints compiled to Rust, one binary in `dist/server`.
- `/greet/Ada` (a loader calling Rust) and `/api/hello?name=Ada` (an endpoint calling Rust).
- `/cart?add=pen,cup` and `/api/cart`: stores on the Rust runtime (a request store filled by a hook and a loader, an
  `app` store shared by every request), handed to the island as the TS runtime hands them.
