---
"fyrqo": minor
---

Experimental: call functions of your app's own [Duoryn](https://www.duoryn.com) files from TypeScript. `import { total } from 'duo:lib/prices'` calls `total` of `src/lib/prices.duo`, which the build compiles to WebAssembly: in server code on Bun, Node, Deno, Cloudflare and Vercel's Edge runtime, in islands, in `fyrqo dev`, in `loadApp`, and in the JavaScript beside a Rust server. `fyrqo sync` writes the types. The compiler is yours to install: name it with `duoryn.compiler`, `FYRQO_DUORYN` or the `PATH`. Apps without a `duo:` import are built as before. See the new guide page, "Duoryn functions".
