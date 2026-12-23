---
"fyrqo": patch
---

A Rust build compares the two halves of each plugin. A hook that only the TypeScript half has does nothing on the Rust server, and nothing said so.

Changes (Rust): a Rust build may stop. This happens when the Rust half of a plugin has no `before` and the TypeScript half has one, because the Rust server would let through what the plugin refuses. It also happens when nothing in the Rust half reads the plugin's rule. `fyrqo dev` and `portable: true` stop for the same reasons.

**What to do:** write the hook in the `impl fyrqo::Plugin` of the Rust half: the message names it. Check a Rust half that you copied from the plugins page. The page left out `before` and `after`, and now prints both halves of the example in full.

- Any other hook that only the TypeScript half has is a warning.
- A Rust half whose hooks the source of your crate doesn't show is a warning too, with the hooks to check: its type comes from another crate, or a macro writes its `impl`.
- A plugin without a Rust half is still a warning, which now says when the plugin has a `before`.
