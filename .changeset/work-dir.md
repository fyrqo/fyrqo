---
'fyrqo': minor
---

`workDir` in the config moves Fyrqo's work folder (`.fyrqo`: generated types, generated Rust, caches and the dev server's files) as a whole. Nothing changes for an app that doesn't set it.

- The folder can't be inside `outDir`.
- `rust.genDir` now defaults to `rust` in `workDir` (the same `.fyrqo/rust` as before, unless `workDir` is set).
- An app with a Rust crate that moves the folder sets `FYRQO_WORK_DIR` in `.cargo/config.toml`, so `fyrqo::routes!()` and `fyrqo_worker::bindings!()` find it outside the Fyrqo CLI.
- For adapter authors: `types` and `devPlatform` receive the work folder as `workDir`. The dev session's folder, which was `workDir`, is now `sessionDir`.
