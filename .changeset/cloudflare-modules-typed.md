---
'fyrqo': patch
---

Changes (Hosts): `fyrqo sync` declares Cloudflare's own modules for TypeScript (`cloudflare:workers`, `cloudflare:sockets` and the others), and `env` of `cloudflare:workers` has your bindings. So `src/worker.ts` extends `DurableObject` and the other classes without a declaration of yours. An app that has these declarations already keeps them: those of the `types` in its `tsconfig.json`, of the file that `wrangler types` writes, or its own.

**What to do:** nothing, unless a `// @ts-expect-error` stands above such an import. Remove that line.
