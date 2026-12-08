---
title: API mode
description: Serve only the API from the same build, for separate frontends and mobile apps, with CORS.
section: Deploy
order: 5
---

# API mode

`mode: 'api'` serves endpoints (`+server.ts`), `hooks.ts`, channels and the [OpenAPI document](/docs/openapi), and answers everything else with a JSON 404. It works on both runtimes, and is chosen when the server starts, so one build can run either way:

```bash
./dist/server/app --mode api        # Rust
FYRQO_MODE=api bun dist/index.js    # TS (or a platform var on Cloudflare)
```

```ts title="fyrqo.config.ts"
export default defineConfig({
  backend: {
    mode: { dev: 'app', production: 'api' },
    cors: { origins: ['https://app.example.com'], credentials: true },
  },
})
```

CORS is off unless set. Origins listed there may also post forms (the cross-site form check allows them). For a typed client in the separate frontend, see [OpenAPI](/docs/openapi#typed-client).
