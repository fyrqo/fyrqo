# Rust-backend example

The output of `bun create fyrqo rust-app --backend rust`, wired to this repository.

- `bun run dev`: the TS app on Bun; `server/` runs as a native addon.
- `bun run build`: pages, loaders and endpoints compiled to Rust, one binary in `dist/server`.
- `/greet/Ada` (a loader calling Rust) and `/api/hello?name=Ada` (an endpoint calling Rust).
