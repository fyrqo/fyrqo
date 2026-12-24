---
'fyrqo': minor
---

A Rust build stops when a plugin with a `before` has no Rust half: the Rust server would let through what the plugin refuses. Until now it warned. Write the half, or say `rust: false` in the plugin when the app is safe without it (`{ ...plugin, rust: false }` in `plugins` for one that is not yours). The build then goes on and warns. Plugins without a `before` are a warning, as before.
