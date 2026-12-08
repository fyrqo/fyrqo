---
title: OpenAPI & validation
description: Describe endpoints once with s.* schemas: validated input, RFC 9457 problems, an OpenAPI 3.2 document, a reference page and a typed client, on both runtimes.
section: Data & server
order: 9
---

# OpenAPI & validation

`route(spec, handler)` from `fyrqo/openapi` describes an endpoint. The schemas validate the request before your handler runs, document it, and type both the handler and the client.

```ts title="src/routes/api/users/[id]/+server.ts"
import { Problem, problem, route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

const User = s.object({ id: s.string().uuid(), name: s.string() }).named('User')

export const GET = route(
  {
    summary: 'Get a user',
    tags: ['users'],
    params: s.object({ id: s.string().uuid() }),
    query: s.object({ limit: s.integer().min(1).max(50).default(10) }),
    responses: { 200: User, 404: Problem },
  },
  async (ctx, { params, query }) => {
    const user = await findUser(params.id)
    return user ? json(user) : problem(404, { detail: `No user ${params.id}` })
  },
)
```

- **Schemas:** `s.string()` (`.min`, `.max`, `.email()`, `.uuid()`, `.url()`, `.pattern()`), `s.number()`, `s.integer()`, `s.boolean()`, `s.enum([...])`, `s.array()`, `s.object()` (`.strict()`), `s.union()`, `s.unknown()`, plus `.optional()`, `.nullable()`, `.default()`, `.describe()`, `.named()`. They emit **JSON Schema 2020-12** and implement **Standard Schema**.
- **Validation:** bad params, query or body get `400 application/problem+json` (**RFC 9457**) listing each failing field. Query strings are coerced (`"10"` → `10`). The TS and Rust runtimes give identical messages.

## The document and the reference page

Both are off until enabled:

```ts title="fyrqo.config.ts"
export default defineConfig({
  api: {
    openapi: { enabled: true, info: { title: 'Notes API', version: '1.0.0' } },
    docs: { enabled: { dev: true, production: false } },
  },
})
```

- `/openapi.json`: an **OpenAPI 3.2** (`3.2.1`) document, generated at build time and validated against the official schema in Fyrqo's tests.
- `/docs/api`: a searchable reference (⌘K) with schema trees, code samples and a **Try it** panel. `api.docs.staticExport` also writes it as a file.

## Typed client

`fyrqo build` writes `.fyrqo/types/api.d.ts`. Then, in an island or a separate frontend:

```ts
import { createClient } from 'fyrqo/client'
const api = createClient({ baseUrl: 'https://api.example.com' })
const user = await api.get('/api/users/{id}', { params: { id }, query: { limit: 5 } })
// typed from the route's schemas; a problem response throws ApiError
```
