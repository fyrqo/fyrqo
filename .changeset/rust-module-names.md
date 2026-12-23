---
"fyrqo": patch
---

The Rust build takes files whose paths differ only in characters that a Rust name cannot have: `src/routes/日本/+page.tsx` next to `src/routes/+page.tsx`, a folder `[id]` next to `id`, or `a-b.ts` next to `a_b.ts`. It stopped in cargo, with `the name … is defined multiple times`.
