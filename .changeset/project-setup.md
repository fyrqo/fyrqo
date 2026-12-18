---
'fyrqo': minor
'create-fyrqo': minor
---

Choose a single app, a workspace or multiple services when creating a project. New projects default to pages and a typed API, install dependencies and initialize Git where needed. Use `--kind app` for pages alone or `--no-install --no-git` to handle setup yourself. Save answers in JSON or use a reviewed local or HTTPS template.

Use `fyrqo sync --workspace` for shared contracts, `fyrqo add` for optional features and `fyrqo g` for files that follow your project's directories and schema library. Preview changes with `--dry-run`. Use `fyrqo add --npm` when a package shares a feature's name. Test one service with `loadApp(root, { service })`. The in-process test handler builds the local Rust addon for `rust:` imports. Keep build-only schema constants out of the Rust runtime and infer response bodies from third-party schemas.
