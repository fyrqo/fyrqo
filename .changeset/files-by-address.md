---
"fyrqo": patch
---

Changes (Build): `new URL('./job.ts', import.meta.url)` in browser code gives the address of a file that the build has: a worker's script with everything it imports, a `.wasm` module, a picture. Packages that load their own files this way work too. Before, the address led to a 404, and only files in `public/` could be used. A file that is not there is a warning.
