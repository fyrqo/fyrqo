---
'fyrqo': patch
---

Six boundaries the earlier fixes left open. Found by the GPT audit of 2026-12-11, findings 01, 03, 04, 09, 17 and 25.

- **Build cleanup (finding 01).** `outDir` is emptied by every build, and it was judged by how its path is written. It is now judged by where it really is: a symlinked parent folder that leads into the sources, or sources that are themselves a symlink, are refused like the folder they point to. The check also knows more of what the build reads: the Rust crate (`backend.crate` and the workspace members), `routesDir`, `channelsDir`, `hooksFile` and `serverOnly.dirs` wherever they really are, the translation catalogs, the files of `data`, the config file and `node_modules`. The build checks again just before it deletes, so a folder given to `build()` directly, or a symlink made after the config was read, is covered too. The Cloudflare adapter and the embedded Tauri app accept only a `dir` that is a folder of its own inside `outDir`, as the static adapter does; `dir: '../src'` used to empty the sources.
