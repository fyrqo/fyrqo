---
'fyrqo': patch
---

Changes: `fyrqo sync` declares Cloudflare's own modules for TypeScript (`cloudflare:workers`, `cloudflare:sockets` and the others), and `env` of `cloudflare:workers` has your bindings. So the classes of `src/worker.ts` type-check without a declaration of yours.

**What to do:** nothing, unless your app declares one of these modules itself, or names `@cloudflare/workers-types` in a `/// <reference>`. Remove that line then: TypeScript refuses a module that is declared twice.
