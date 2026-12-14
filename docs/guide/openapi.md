---
title: OpenAPI & validation
description: Describe endpoints once with s.*, any Standard Schema or JSON Schema: validated input, RFC 9457 problems, an OpenAPI 3.2 document, a reference page and a typed client, on both runtimes.
section: Data & server
order: 10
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

### Schemas from any library

A schema can come from what the app already uses, in `params`, `query`, `body`, `responses` and a route's `search`:

| Source | Example | Validated by | In the document | Rust runtime |
| --- | --- | --- | --- | --- |
| `s.*` | `s.object({ id: s.string().uuid() })` | Fyrqo | yes | yes |
| JSON Schema (TypeBox, a generated file, an object `as const`) | `{ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } as const` | Fyrqo | yes | yes |
| A Standard Schema library with JSON Schema output (Zod 4, ArkType) | `z.object({ id: z.uuid() })` | the library | yes, its JSON Schema | yes, by that JSON Schema |
| A Standard Schema library without it (Valibot, a custom refinement) | `v.object({ id: v.string() })` | the library | `{}`, unless `api.toJsonSchema` converts it | only with `api.toJsonSchema` |
| A type only | `type<User>()` | nothing: trusted input | `{}` | no |

```ts
import { z } from 'zod'
import { route, type } from 'fyrqo/openapi'

export const POST = route({ body: z.object({ title: z.string().min(1) }) }, async (ctx, { body }) => {
  body.title // string
  return json(await save(body))
})
```

- **Types:** the handler's input is typed from each: a Standard Schema's output type, a JSON Schema's own type
  when it is written `as const` (or TypeBox's), and `T` for `type<T>()`.
- **Query and form values** are strings. A library schema with JSON Schema output gets them coerced by it first
  (`?page=2` arrives as `2`), then validates them itself.
- **Fyrqo never depends on a schema library.** For one without Standard JSON Schema, give its converter:
  `api: { toJsonSchema: (schema) => toJsonSchema(schema) }` (Valibot's `@valibot/to-json-schema`, for example).
- **The Rust runtime** validates with JSON Schema. A build for it (or any `portable` build) fails on an input
  whose schema has none, and names it (`POST /api/items body`): give a converter, or set `portable: false` for a
  TS-only app.
- **Built once:** each schema's JSON Schema and validator are worked out on first use and kept, so no request,
  `parse()` or channel message rebuilds them.

### Portable patterns

`.email()`, `.uuid()`, `.url()` and the date formats are one rule each, shared by both runtimes: a value one accepts, the other accepts, whitespace included (JavaScript's `\s`, on both). Compiled patterns are kept, so a schema's `pattern` is compiled once, not per request.

`.pattern()` is matched by JavaScript's engine on the TS runtime and by Rust's `regex-lite` on the native one. The syntax both compile with the same meaning:

- literals and escaped punctuation (`\.`, `\/`, `\-`), `.`, `^`, `$`, `\b`, `\B`
- classes: `[a-z]`, `[^/]`, `\d`, `\w`, `\s` and their negations
- groups: `(…)`, `(?:…)`, `(?<name>…)`; alternation `|`
- quantifiers: `*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}`, and their lazy forms (`*?`)
- code points: `\x41`, `\u0041`, `\u{1F600}`

Lookahead and lookbehind (`(?=`, `(?!`, `(?<=`, `(?<!`), backreferences (`\1`, `\k<name>`), Unicode property escapes (`\p{L}`), `\c`, `\0`, `[\b]`, the empty classes `[]` and `[^]`, an unescaped `[` inside a class, and `&&`, `--` or `~~` in a class are outside it: `regex-lite` can't compile them. Every `pattern` in a `route()`, `search` or channel schema is checked when you build, and one outside the subset stops the build with its operation and schema path. A TS-only app (`portable: false`) keeps them: its validator is JavaScript's. `\d`, `\w` and `\b` are ASCII on both runtimes; `\s` also matches non-ASCII spaces (such as U+00A0) in JavaScript only, so spell out `[ \t\r\n]` when that matters. Likewise `.` stops at `\n` on both but at `\r` only in JavaScript.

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

Inside the app, the client also takes **route ids**, typed from `.fyrqo/types/routes.d.ts` without a build: the same keys as `href()` and `PageProps`.

```ts
const user = await api.get('/api/users/[id]', { params: { id } })
```

A `route()` handler is typed from its schemas; a plain `GET = () => json(data)` endpoint from what it passes to `json()`. Arguments are required when the route has params or a body. Where both name the same URL, the OpenAPI path (`{id}`) and the route id (`[id]`) give the same types.

A `+server.ts` or `+page.tsx` can also export `search` (an `s.object`): the query string is then parsed into `ctx.search` for every method, and the schema appears in the document. See [Search params](/docs/routing#search-params).
