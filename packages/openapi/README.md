# @fyrqo/openapi

OpenAPI 3.2 for Fyrqo, also available as `fyrqo/openapi`:
- **`s.*` schemas** that emit JSON Schema 2020-12 and implement Standard Schema, so Zod, Valibot and ArkType schemas work too.
- **Validated routes:** bad params, query or body get a `400 application/problem+json` (RFC 9457) naming the failing fields.
- **The OpenAPI document,** generated at build time and optionally served at `/openapi.json`.
- **A typed client** (`fyrqo/client`) for islands and separate frontends.

```ts
// src/routes/api/users/[id]/+server.ts
import { Problem, problem, route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

const User = s.object({ id: s.string().uuid(), name: s.string() }).named('User')

export const GET = route(
  {
    summary: 'Get a user',
    tags: ['users'],
    params: s.object({ id: s.string().uuid() }),
    responses: { 200: User, 404: Problem },
  },
  async (ctx, { params }) => {
    const user = await findUser(params.id)
    return user ? json(user) : problem(404, { detail: `No user ${params.id}` })
  },
)
```

```ts
// fyrqo.config.ts: everything is off until enabled
export default defineConfig({
  api: {
    openapi: { enabled: true, info: { title: 'Notes API', version: '1.0.0' } },
    docs: { enabled: { dev: true, production: false } },
  },
})
```

The Rust runtime produces the same document from the same routes. Docs: https://fyrqo.com/docs/openapi
