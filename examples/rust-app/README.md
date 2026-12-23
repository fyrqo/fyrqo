# Rust-backend example

The output of `bun create fyrqo rust-app --backend rust`, wired to this repository.

- `bun run dev`: the TS app on Bun; `server/` runs as a native addon.
- `bun run build`: pages, loaders and endpoints compiled to Rust, one binary in `dist/server`.
- `/greet/Ada` (a loader calling Rust) and `/api/hello?name=Ada` (an endpoint calling Rust).
- `POST /api/stats/12?trim=true` accepts a JSON string and returns word and character counts.
  The `#[fyrqo::api]` function in `server/src/lib.rs` defines this endpoint and its validation.
- `/orgs/acme/members/7`, `/reports/2026` and `/queue`: Rust endpoints covered by the layouts of `src/routes/orgs/[orgId]`
  and the group `src/routes/(staff)`. They answer 403 without `x-member: acme` (or `staff`). `fyrqo routes` lists the
  layouts of each endpoint.
- `/cart?add=pen,cup` and `/api/cart`: stores on the Rust runtime (a request store filled by a hook and a loader, an
  `app` store shared by every request), handed to the island as the TS runtime hands them.
