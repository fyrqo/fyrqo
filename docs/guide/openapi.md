---
title: OpenAPI & validation
description: Describe endpoints once with s.*, any Standard Schema or JSON Schema: validated input, RFC 9457 problems, an OpenAPI 3.2 document, a reference page and a typed client, on both runtimes.
section: Data & server
order: 10
---

# OpenAPI & validation

`route(spec, handler)` from `fyrqo/openapi` describes an endpoint. The schemas validate the request before your handler runs, document it, and type both the handler and the client.

[Rust-first endpoints](/docs/rust-backend#rust-first-endpoints) use the same validation, client
types and document. `#[fyrqo::api]` derives their schemas from the function signature.

```ts title="src/routes/api/users/[id]/+server.ts"
import { Problem, problem, route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { findUser } from '../../../../lib/users.ts'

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
- **`ctx.locals`:** the method's own `before` types it. So do the hooks of `src/hooks.ts`. For what a layout or the file itself adds, name the route: `async (ctx: RequestContext<'/api/users/[id]'>, { params }) => …`. See [Typed `locals`](/docs/middleware#typed-locals).
- **Responses:** `responses` maps each status (or `default`) to its body's schema. It documents the endpoint, types the client's errors by status ([Typed errors](#typed-errors)), and checks your handler's answers in development ([Response validation](#response-validation)).

## Response validation

In `fyrqo dev` and in tests (`loadApp`), each endpoint's answer is checked against the schema its `responses` declare for the status, or `default` for a status they don't list. A JSON body that doesn't match is replaced by a `500` problem that names the operation and each wrong field, and the same lines are logged in the terminal:

```json
{
  "type": "about:blank",
  "title": "Internal Server Error",
  "status": 500,
  "detail": "The 200 response of GET /api/users/[id] does not match its schema.",
  "errors": [{ "path": "/name", "message": "Expected string" }]
}
```

- **What is checked:** `application/json` and `+json` bodies (`problem()`'s `application/problem+json` included) whose status has a schema. Other answers, statuses the route doesn't declare, and `HEAD` requests go out as they are.
- **Production:** off in `preview` and production builds, which then carry none of the check (the server entry doesn't import it) and spend nothing on it. `api: { validateResponses: true }` turns it on everywhere, or per stage (`{ dev: true, production: false }` is the default). For tests against a build, [turn it on in a build of its own](/docs/testing#answers-of-a-build).
- **Both runtimes:** the Rust runtime checks the same answers against the JSON Schemas the build writes into `operations.json`, and answers with the same bytes. A library schema without JSON Schema is checked by its library on the TS runtime only.

## Contract first

A contract holds an endpoint's method, path and schemas, and nothing else, so islands, tests and other services can import it. The route implements it:

```ts title="src/contracts/users.ts"
import { contract, Problem, s } from 'fyrqo/openapi'

export const User = s.object({ id: s.string().uuid(), name: s.string() }).named('User')

export const getUser = contract({
  method: 'GET',
  path: '/api/users/[id]', // a route id, or the OpenAPI path '/api/users/{id}'
  params: s.object({ id: s.string().uuid() }),
  query: s.object({ limit: s.integer().min(1).max(50).default(10) }),
  responses: { 200: User, 404: Problem },
})
```

```ts title="src/routes/api/users/[id]/+server.ts"
import { implement, problem } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { getUser } from '../../../../contracts/users.ts'
import { findUser } from '../../../../lib/users.ts'

export const GET = implement(getUser, async (ctx, { params, query }) => {
  const user = await findUser(params.id)
  return user ? json(user) : problem(404, { detail: `No user ${params.id}` })
})
```

`implement` validates and types the input as `route()` does, and the contract's schemas document the endpoint. A `json()` that is not the contract's 2xx body is a type error; other responses (`problem()`, a plain `Response`) are allowed. A contract whose method or path is not the route's fails the build, naming both. Both runtimes serve it: the Rust compiler reads `implement` like `route()`.

A page's `action` can implement a contract too, a `POST` to the page: its form gets typed values and field errors, and works without JavaScript. See [Typed forms](/docs/data-loading#typed-forms).

## Schemas from any library

A schema can come from what the app already uses, in `params`, `query`, `body`, `responses`, a route's `search` and a page's [typed form](/docs/data-loading#typed-forms):

| Source | Example | Validated by | In the document | Rust runtime |
| --- | --- | --- | --- | --- |
| `s.*` | `s.object({ id: s.string().uuid() })` | Fyrqo | yes | yes |
| JSON Schema (TypeBox, a generated file, an object `as const`) | `{ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } as const` | Fyrqo | yes | yes |
| A Standard Schema library with JSON Schema output (Zod 4, ArkType) | `z.object({ id: z.uuid() })` | the library | yes, its JSON Schema | yes, by that JSON Schema |
| A Standard Schema library without it (Valibot, a custom refinement) | `v.object({ id: v.string() })` | the library | `{}`, unless `api.toJsonSchema` converts it | only with `api.toJsonSchema` |
| A type only | `type<User>()` | nothing: trusted input | `{}` | no |

```ts
import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { z } from 'zod'

const Note = z.object({ title: z.string().min(1) })

export const POST = route({ body: Note }, async (ctx, { body }) => {
  await ctx.db.run('INSERT INTO notes (title) VALUES (?)', [body.title]) // body.title: string
  return json(body, { status: 201 })
})
```

- **Types:** the handler's input is typed from each: a Standard Schema's output type, a JSON Schema's own type
  when it is written `as const` (or TypeBox's), and `T` for `type<T>()`.
- **Query and form values** are strings. A library schema with JSON Schema output gets them converted by it
  first (`?page=2` arrives as `2`), then validates them itself, with its own messages and defaults. A text
  that is none of the types asked for is refused in any case: `?active=0` is no boolean, also when the library
  would take it for one.
- **Fyrqo never depends on a schema library.** For one without Standard JSON Schema, give its converter:
  `api: { toJsonSchema: convert }`. [Narrow by vendor](https://github.com/fyrqo/fyrqo/blob/main/recipes/src/drizzle.ts) and return `undefined` for other libraries. The config and server bundle can load distinct copies of a schema.
- **The Rust runtime** validates with the JSON Schema and Fyrqo's messages. A build for it (or any `portable`
  build) fails on an input whose schema has none, and names it (`POST /api/items body`): give a converter, or
  set `portable: false` for a TS-only app. It also fails on a [rule it does not check](#portable-validation).
- **Production builds** compile the selected service's operation schemas into server functions for JavaScript
  or Rust. Identical rules share code. This also works with private API docs. A rule links only to its exact
  schema. Development, dynamic schemas, unmatched operations and schemas that contain themselves use the same
  rules through the interpreter.
  Library validators keep their own transforms on TypeScript. No code is evaluated from a request.
  Schema conversions for `parse()` and channels are cached on first use.

### Portable validation

Object queries support records, strict properties and union branches. The document lists a field of
two branches once, with what each branch takes.
Arrays read repeated fields. A field that takes one value or a list,
`s.union([s.string(), s.array(s.string())])`, is a list when it is sent more than once, and a field
without a schema keeps all its values. Repeating a scalar form control returns a 400. An HTML checkbox’s
`on` becomes `true`. Use strings for identifiers outside the safe integer range. `.nullable()`
preserves optional and defaulted fields in either order. See [Empty fields](#empty-fields) for
form controls without a value.

The portable interpreter accepts local JSON Pointer references, boolean subschemas,
`anyOf`, `oneOf`, `allOf`, `not` and constraints alongside them. Recursive references must
descend into an object or array. Fyrqo stops after 100 diagnostics per validation and skips item
checks when `maxItems` fails. A library checks every item of a list by its own code, so give the lists of
a body a maximum there too: `z.array(Row).max(1000)`.

Some rules are not implemented, such as `multipleOf`, `uniqueItems`, `prefixItems`,
`patternProperties` and a `propertyNames` that limits the names. None is skipped silently:

- **A JSON Schema of your own** is checked by Fyrqo. `route()` refuses it, with the rule and its
  place in the schema.
- **A library's schema** is checked by the library on the TypeScript runtime, so any rule may be in
  its JSON Schema. A Zod record, tuple or `.multipleOf()` works there as Zod defines it.
- **A build for the Rust runtime**, or with `portable: true`, refuses both. It lists every place, as
  in `POST /api/orders /body/properties/n/multipleOf`. This covers routes, page actions, `search`,
  channels and the payloads of jobs.

The time of a check follows the size of the value, also with a recursive schema: a branch of a
union stops at its first issue, and each definition looks at a value once. A value is checked
through 64 lists and objects inside each other. One that goes on deeper is refused with
`Schema depth exceeded`.

### Empty fields

A browser sends every text, number and date control of a form, also an empty one. What an empty
control becomes depends on the schema of its field:

| Field | Example | An empty control gives |
| --- | --- | --- |
| Optional text without rules | `s.string().optional()` | `''` |
| Optional, and it may be `null` | `s.integer().nullable().optional()` | `null`: the visitor cleared it |
| Any other optional field | `s.integer().optional()` | nothing, as if it was not sent, so a default applies |
| Required | `s.string().min(1)` | `''`, which the schema then checks |

So add `.nullable()` to an optional field that a visitor may clear, and treat a missing field as
"leave it as it is". An array counts as empty when all its controls are. An empty file picker
always means that no file was chosen, also when the field may be `null`. An unticked checkbox
sends nothing at all.

### Databases and schemas from another team

The [integration app](https://github.com/fyrqo/fyrqo/tree/main/recipes) exercises these alternatives against
Fyrqo's published declaration format. Install only the library you choose. Keep ORM imports in server modules.
For writes, select the public columns and bind their values as SQL parameters. Keep ownership and role fields
under server control.

- **Drizzle.** With the pinned 0.45 release, import `createInsertSchema` from `drizzle-zod`, `drizzle-valibot`
  or `drizzle-typebox`. Give `createInsertSchema(table)` to `route({ body }, handler)`. For Valibot, use
  `@valibot/to-json-schema` in the converter above. The [Zod](https://orm.drizzle.team/docs/zod),
  [Valibot](https://orm.drizzle.team/docs/valibot) and [TypeBox](https://orm.drizzle.team/docs/typebox)
  integrations also document the import paths for newer Drizzle releases.
- **Prisma.** Set an explicit output in the [client generator](https://www.prisma.io/docs/orm/v7/prisma-schema/overview/generators).
  Run `prisma generate` in `types.generate`. Import `NoteModel` with `import type` and check your database
  result against that model. Give `route` a runtime schema for the fields callers can supply.
- **[Kysely](https://kysely.dev/docs/getting-started) and SQL.** Use `Selectable<Table>` or a row type for
  `ctx.db.query<Row>()`. A trusted result can use `responses: { 200: type<Row[]>() }`. This emits an empty
  schema. Use `s.array(note)` to describe a result that clients need to inspect.
- **External JSON Schema.** Check in a reviewed schema, or extract a self-contained schema from an OpenAPI
  document after resolving references. Emit a literal with `as const` in a build step, as in
  [generate.ts](https://github.com/fyrqo/fyrqo/blob/main/recipes/generate.ts). Use the export directly
  as `body` for both inference and request validation. A plain JSON import widens the keyword types.

```ts title="fyrqo.config.ts"
export default defineConfig({
  types: {
    inputs: ['schema.prisma', 'note.schema.json', 'generate.ts'],
    generate: [['bun', 'run', 'models'], ['bun', 'generate.ts']],
  },
})
```

Here `models` runs `prisma generate --schema schema.prisma`. `fyrqo sync` runs the commands in order.
`fyrqo dev` repeats them on input changes. Keep outputs out of the input list. Run sync before typechecking
a clean checkout.

## Portable patterns

`.email()`, `.uuid()`, `.url()` and the date formats are one rule each, shared by both runtimes: a value one accepts, the other accepts, whitespace included (JavaScript's `\s`, on both). `.date()` and `.datetime()` take a day and a time that exist, as RFC 3339 writes them: `2026-02-30` is refused, and so is a time without an offset. Compiled patterns are kept, so a schema's `pattern` is compiled once, not per request.

`.pattern()` is matched by JavaScript's engine on the TS runtime and by Rust's `regex-lite` on the native one. The syntax both compile with the same meaning:

- literals and escaped punctuation (`\.`, `\/`, `\-`), `.`, `^`, `$`, `\b`, `\B`
- classes: `[a-z]`, `[^/]`, `\d`, `\w`, `\s` and their negations
- groups: `(…)`, `(?:…)`, `(?<name>…)`; alternation `|`
- quantifiers: `*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}`, and their lazy forms (`*?`)
- code points: `\x41`, `\u0041`, `\u{1F600}`

Lookahead and lookbehind (`(?=`, `(?!`, `(?<=`, `(?<!`), backreferences (`\1`, `\k<name>`), Unicode property escapes (`\p{L}`), `\c`, `\0`, `[\b]`, the empty classes `[]` and `[^]`, an unescaped `[` inside a class, and `&&`, `--` or `~~` in a class are outside it: `regex-lite` can't compile them. Every `pattern` in a `route()`, `search` or channel schema is checked when you build, and one outside the subset stops the build with its operation and schema path. A TS-only app (`portable: false`) keeps them: its validator is JavaScript's. `\d`, `\w` and `\b` are ASCII on both runtimes; `\s` also matches non-ASCII spaces (such as U+00A0) in JavaScript only, so spell out `[ \t\r\n]` when that matters. Likewise `.` stops at `\n` on both but at `\r` only in JavaScript.

## Uploads, downloads and streams

Use `createDataClient()` from `fyrqo/client` for multipart files, cursor pages or JSON events. It shares
`createClient()`'s path types, credentials, hooks, cancellation, errors and retries. Importing only the JSON
client leaves the extra transport code out. A route's generated types or an external OpenAPI document
supply the payload types to the data client.

### File fields

```ts
// src/routes/api/notes/+server.ts
import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

export const POST = route({
  body: s.object({
    note: s.file({ maxBytes: 8192, types: ['text/plain'] }),
    revision: s.integer().min(1),
  }),
}, async (_ctx, { body }) => json({ revision: body.revision, text: await body.note.text() }))
```

```ts
import { createDataClient } from 'fyrqo/client'

const api = createDataClient()
const saved = await api.post('/api/notes', {
  body: { note: new Blob(['Draft'], { type: 'text/plain' }), revision: 1 },
})
```

Use a flat form with one file per named file field. The client selects multipart when a field holds a
`File` or `Blob`. Other fields must be scalars. Fetch sets the boundary. Ordinary JSON bodies still work.
Both runtimes compare the declared media type case-insensitively, ignoring parameters such as
`charset=utf-8`. They stop reading at the first file that exceeds its byte limit. An unexpected file, repeated file, malformed form or failed field check gives a `400`.
The server's [`server.limits.bodyBytes` setting](/docs/config) and any route `bodyLimit` still apply, including multipart
framing. An oversized request gives a `413`. A proxy or a body limit enforced before routing can buffer
input earlier. Accepted file data remains available for the handler, so keep those limits bounded.
Treat filenames and media types as user input. Choose storage names yourself and verify the contents
before treating uploaded bytes as a particular file format.

### Download ranges

```ts
import { file } from 'fyrqo/openapi'

export const GET = () => file(new Response('abcdef'), {
  range: true,
  etag: '"revision-7"',
  lastModified: 1767225600000,
})
```

Return `file` from an endpoint. A single satisfiable GET range returns `206` with `Content-Range`, an
unsatisfiable one `416`. A HEAD request describes the entire file. A matching conditional GET can return
`304`. The body stays empty and the server uses the original byte length to match the GET's compression
and ETag. `If-Range` needs the current strong tag or the exact modification date. The helper preserves existing
validators and derives a weak ETag when needed. Provide `lastModified` in Unix milliseconds when the time
is known. A response already encoded is sent whole, and one outside `200` passes through.

`file` sends `X-Content-Type-Options: nosniff`, so the browser keeps to the `Content-Type` you give and does
not guess one from the bytes. A value your response sets stays. For files that visitors uploaded, read
[Files from visitors](/docs/storage#files-from-visitors).

A TypeScript endpoint can also pass a `Blob` or `File` directly. For large response streams supply
`Content-Length` and an ETag or modification time to avoid buffering. A byte window on a stream skips the
prefix and cancels after the requested end. A blob slices directly. Use a bounded `new Response(...)` for
portable code.

What a visitor's browser is told about a blob depends on its date:

- A `File` with a date, a `Bun.file` and a file-like blob with a numeric `lastModified` get `Last-Modified`
  and an ETag from size and date.
- A generated blob (`new Blob([csv])`), an upload and a date in the future have no known date. The blob is not
  hashed and sends no validator, so every visit gets the current content. Give an `etag` or `lastModified` to
  allow a `304`.
- Call `Bun.file(path)` in the handler. An object kept between requests remembers the size and date it first
  read. Once the file has changed, it is sent whole and without validators. A missing file is an error (`500`).

### Cursor pages

```ts title="src/routes/api/items/+server.ts"
import { paginate, route, s } from 'fyrqo/openapi'

export const GET = route({
  query: s.object({ cursor: s.string().optional() }),
  responses: { 200: s.page(s.string()) },
}, (_ctx, { query }) => query.cursor === undefined
  ? paginate({ items: ['first'], cursor: 'after-first', limit: 1 })
  : paginate({ items: ['second'], cursor: null, limit: 1 }))
```

Return at most `limit` items in stable order. Set `cursor` to the opaque cursor for the next page, or
`null` to finish. The JSON body is `{ items, next }`. An intermediate page adds a relative `Link` with
`rel="next"`, carrying the original filters and updated cursor and limit. Validate incoming cursors in
the same authorization scope as the initial query.

```ts
for await (const page of api.pages('/api/items')) {
  for (const item of page.items) console.log(item)
}
```

The iterator requests one page at a time on the original path, reusing the call options. It rejects
malformed pages and repeated cursors. A `break` prevents the next request.

### Server-sent events

```ts title="src/routes/api/events/+server.ts"
import { route, s, stream } from 'fyrqo/openapi'

export const GET = route({
  responses: { 200: s.stream(s.object({ count: s.integer() })) },
}, () => stream([{ count: 1 }, { count: 2 }]))
```

```ts
const events = await api.get('/api/events')
for await (const event of events) console.log(event.count)
```

`stream` encodes JSON into SSE data fields as the host pulls them. TypeScript also accepts an async
iterable. Use an array for native compilation. The [OpenAPI media type](https://spec.openapis.org/oas/v3.2.0.html#media-type-object)
uses `itemSchema` for each event. The response schema types the iterator. A streaming body does not go
through buffered JSON response validation. Validate untrusted events at the source. The iterator reads
UTF-8 across packet boundaries, handles multi-line data and releases the reader on exit. A malformed JSON
event throws. There is no automatic reconnect or replay.


For a TypeScript event source that throws, `handleError` receives the exception with
`where: 'stream'`. Earlier events stay readable and a generic `event: error` frame ends
the response. The data client throws when it reaches that frame. Its `timeout` applies
until the event stream opens. The caller’s abort signal remains active for the full stream.

## Body codecs

JSON, form data, `text/*` and raw bytes are read and written out of the box. For another body type, list a codec in `codecs` of `src/hooks.ts`: a `type`, how to `decode` a request body of that type, and how to `encode` data into it.

```ts title="src/hooks.ts"
import type { Codec } from 'fyrqo/server'

/** One JSON value per line. */
export const ndjson = {
  type: 'application/x-ndjson',
  decode(body: Uint8Array) {
    const lines = new TextDecoder().decode(body).split('\n').filter((l) => l.trim() !== '')
    return lines.map((line, i) => {
      try {
        return JSON.parse(line)
      } catch {
        throw new Error(`line ${i + 1} is not JSON`)
      }
    })
  },
  encode: (data: unknown) => (Array.isArray(data) ? data : [data]).map((v) => `${JSON.stringify(v)}\n`).join(''),
} satisfies Codec

export const codecs = [ndjson]
```

```ts title="src/routes/api/lines/+server.ts"
import { route, s } from 'fyrqo/openapi'

export const POST = route({ body: s.array(s.object({ n: s.integer() })) }, async (_ctx, { body }) => {
  return body.map((line) => ({ n: line.n * 2 }))
})
```

- **Requests:** a body whose `Content-Type` is a codec's type is decoded by it, then validated like a JSON body. A `decode` that throws answers `400`, with `Invalid application/x-ndjson: line 2 is not JSON` at `/body`.
- **Responses:** a handler that returns data instead of a `Response` is answered in the type `Accept` asks for. JSON is offered first, so no `Accept` or `*/*` gets JSON. Each type takes the q value of the most specific range that names it (`application/x-ndjson`, then `application/*`, then `*/*`), and the highest wins; `q=0` refuses one. When `Accept` names none of the types, the answer is a `406` problem that lists them. `undefined` is a `204`. Such answers carry `Vary: Accept`. `json(data)` and other `Response`s go out as they are.
- **Unknown types:** behave as they always did, with one addition: where a route declares a `body` schema, a body of a type neither a codec nor the server reads is a `415` problem that lists the types it does read. An endpoint that reads its own body (`ctx.request`) gets every type, as before.
- **Off by default:** an app without `codecs` reads and writes bodies as before. Codecs are a mechanism: Fyrqo ships none for MessagePack, CBOR or XML. Use a library's, or write one.

**Testing a codec.** `codecConformance` from `fyrqo/test/drivers` runs the checks a codec must pass through a real handler: a round trip, a decode error that answers 400 and says why, `Accept` by q value, and the 415.

```ts title="test/ndjson.test.ts"
import { test } from 'bun:test'
import { codecConformance } from 'fyrqo/test/drivers'
import { ndjson } from '../src/hooks.ts'

const checks = codecConformance(() => ndjson, { samples: [[{ n: 1 }, 'two', null]], invalid: '{"n":1}\nnope\n' })
for (const c of checks) test(c.name, c.run)
```

**On the Rust server**, a codec is a type implementing `fyrqo::codec::Codec` in one of the app's crates, marked with its type. `fyrqo build` registers it on the server and leaves the TS codec of that type out of the compiled code. A handler that returns data is compiled to `fyrqo::codec::returned(value)` and written by `Accept` the same way, with the same bytes and problems.

```rust title="server/src/codecs.rs"
use fyrqo::Value;
use fyrqo::codec::Codec;

#[fyrqo::codec("application/x-ndjson")]
#[derive(Default)]
pub struct Ndjson;

impl Codec for Ndjson {
    fn media_type(&self) -> &str {
        "application/x-ndjson"
    }
    fn decode(&self, body: &[u8]) -> Result<Value, String> {
        let text = String::from_utf8_lossy(body);
        let mut out = Vec::new();
        for (i, line) in text.split('\n').filter(|l| !l.trim().is_empty()).enumerate() {
            let v: fyrqo::serde_json::Value =
                fyrqo::serde_json::from_str(line).map_err(|_| format!("line {} is not JSON", i + 1))?;
            out.push(Value::from(v));
        }
        Ok(Value::array(out))
    }
    fn encode(&self, data: &Value) -> Result<Vec<u8>, String> {
        let items = match data {
            Value::Array(a) => a.to_vec(),
            v => vec![v.clone()],
        };
        Ok(items.iter().map(|v| format!("{}\n", v.to_json().unwrap_or_default())).collect::<String>().into_bytes())
    }
}
```

A TS codec with no Rust codec of its type still builds: it runs on the TS runtime only, and `fyrqo build` warns, naming it. On the Rust server a body of that type is then a `415` where a route declares a body, and `Accept` can't pick it. A hand-written Rust app registers codecs with `App::builder().codec(Arc::new(Ndjson))`, and `fyrqo::codec::conformance::codec(codec, samples, invalid)` runs the checks of the same names and returns the ones that failed.

**With the other server features.** Both runtimes do the same:

- **Order:** a request is refused on its headers before its body is decoded: the trailing-slash `308`, the rate limit's `429`, the missing credential's `401`, the cross-site form's `403` (CSRF, a codec for a form type included), `bodyLimit`'s `413`, then the plugins, the guards and the hooks. A body that doesn't decode is then a `400`, and a type no one reads a `415`, where a JSON parse error would be. A caller with no credential gets the `401`, whatever its body.
- **`bodyLimit`** counts the bytes received, before decoding. A body without `Content-Length` is cut at the limit as it is read, and a codec never sees bytes past it: the answer is the `413`.
- **Plugins** run before the body is decoded: a plugin's `derive` and `before` see the request as sent (`ctx.request`), not `route()`'s input. Their `after` sees the encoded answer, with its `Content-Type`.
- **ETags and compression** (both opt-in) work on the encoded answer. With `etag()`, a `GET` answered in a codec's type is tagged over the encoded body (JSON's tag is JSON's), and `If-None-Match` gets a `304`. A body that isn't UTF-8 is tagged by its bytes. `compression()` compresses the encoded body when its type matches `compression.types`. The default list is text and JSON, so add your type (`/^application\/x-ndjson/`).
- **Versions:** codecs are the app's, not a route's. An endpoint picked by `Api-Version` reads and writes with them and validates against its own version's schema.
- **The document:** the OpenAPI document lists each codec's type beside `application/json` for every request body and every JSON response, with the same schema. The reference page names them all. A handler that returns `json(data)` still answers JSON whatever `Accept` says.
- **Caching:** the response cache (`revalidate`) keeps one copy of an endpoint per type `Accept` picks, each rendered in that type, and every one carries `Vary: Accept`. `revalidatePath` and tags drop them all. A request whose `Accept` names no type the app writes gets its `406`, never a copy. An app without codecs keys its copies as before.
- **A `route()`'s own `after`** sees the encoded answer (its `Content-Type`, headers and body), as the layouts', the hooks' and the plugins' `after` do.

## The document and the reference page

Both are off until enabled:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { apiDocs, openapi } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [
    openapi({ info: { title: 'Notes API', version: '1.0.0' } }),
    apiDocs({ enabled: { dev: true, production: false } }),
  ],
})
```

- `/openapi.json`: an **OpenAPI 3.2** (`3.2.1`) document, generated at build time and validated against the official schema in Fyrqo's tests.
- `/docs/api`: the reference page, below. It follows `app.trailingSlash` like any page (with `'always'`, `/docs/api` redirects to `/docs/api/`). `apiDocs({ staticExport: true })` also writes it as a file.

The document lists named `search` fields alongside query parameters. A method’s explicit
query definition wins for a shared field. Local schema references point into
`components.schemas`. Colliding operation ids receive numeric suffixes. A catch-all
uses `x-fyrqo-catch-all` and yields to the single-segment route when their OpenAPI paths
would be indistinguishable.

**In development only.** Give both plugins `enabled: { dev: true }`. A build then has neither of them, on every server:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { apiDocs, openapi } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [openapi({ enabled: { dev: true } }), apiDocs({ enabled: { dev: true } })],
})
```

To write the document in a build and not serve it, use `openapi({ serve: { dev: true }, output: 'openapi.json' })`.

### The reference page

The page is Fyrqo's own, rendered on the server from the document at build time, so the Rust runtime serves the same bytes. It reads any OpenAPI 3.x document, not only Fyrqo's.

- **Navigation**: groups that nest to any depth, each with its description, collapsed or open; search (`/` or ⌘K) across operations, webhooks and schemas.
- **Each operation**: parameters, body and responses as schema trees with their rules and examples; code samples (curl, `fetch`, `createClient`); its security, rate limit (`x-rate-limit`) and cache (`Cache-Control`); a permalink.
- **The whole API**: environments (`servers`), authentication, webhooks, a schemas section with anchors, and the changelog between versions.
- **Light and dark**: it follows the system, with a toggle (kept in `localStorage`).
- **Small**: about 3.9 kB of script (gzip) for search, the switchers and Try it. Without JavaScript, everything else still reads.

**Who may read it.** Everybody, unless your app refuses. The document and the reference page are not routes: they have no layout, and no `guard` and no `before` hook runs for them. Compare `ctx.url.pathname` in [`handle`](/docs/middleware). Here that is enough, since each has one address, with no locale prefix and no translation:

```ts title="src/hooks.ts"
import { error, type Handle } from 'fyrqo/server'

/** The document, the page, and those of `clients` and other services below it. */
const isReference = (path: string): boolean =>
  path === '/openapi.json' || path === '/docs/api' || path.startsWith('/docs/api/')

export const handle: Handle = async ({ ctx, resolve }) => {
  if (isReference(ctx.url.pathname) && ctx.session.get('role') !== 'admin')
    throw error(403, 'Admins only')
  return resolve(ctx)
}
```

Use your own addresses if you set `path`. `ctx.session` comes from [`sessions()`](/docs/sessions#sessions).

### Groups

Without anything said, the route folders are the groups, below the folders every path shares (`/api`) and without the version (`/v1`). `apiDocs({ groups: 'tags' })` groups by tag instead; tags nest with OpenAPI 3.2's `parent`.

Name a group in `route()`, or in a `docs` export of the route file. In a layout, `docs` covers every route below it: its `group`, `status` and `hidden` apply to them, and its `description` and `order` are its group's.

```ts title="src/routes/api/billing/+layout.ts"
import type { RouteDocs } from 'fyrqo/server'

export const docs: RouteDocs = {
  description: 'Invoices, refunds and **payouts**.',
  order: 1,
}
```

```ts title="src/routes/api/billing/invoices/+server.ts"
import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

export const docs = { group: 'Billing/Invoices', order: 2 }

export const GET = route({ summary: 'List invoices' }, () => json([]))
export const POST = route({ summary: 'Create an invoice', group: 'Billing/Drafts' }, () =>
  json({ id: 1 }, { status: 201 }),
)
```

| Field | In | What it does |
| --- | --- | --- |
| `group` | `route()`, `docs` | The group, nested with `/` (`'Billing/Invoices'`) |
| `order` | `docs` | Sorts a group (in a layout) or a file's operations (in a route file); the rest keep the document order |
| `description` | `docs` | A group's text (in a layout), or the operations' when `route()` has none. Markdown: `**bold**`, `*em*`, `` `code` ``, links |
| `hidden` | `docs` | Left off the page; still in `/openapi.json` (`openapi({ exclude })` removes it from both) |
| `status`, `successor` | `route()`, `docs` | The lifecycle, below |

In the document these are `x-fyrqo-group`, `x-fyrqo-order`, `x-fyrqo-hidden` on each operation, and `x-fyrqo-groups` at the top level (`[{ name | path, order, description, status }]`). Another service's document can carry them too.

### Lifecycle

```ts
export const GET = route({ status: 'beta' }, () => json([]))
export const DELETE = route(
  { deprecated: '2026-12-01', sunset: '2027-06-30', successor: 'archiveNote' },
  () => json({ ok: true }),
)
```

`status` is `live` (the default), `beta`, `experimental` or `retired`; a layout's covers its routes, and a route's own wins. Deprecation is [`deprecated` and `sunset`](#deprecation-and-sunset), which also send the `Deprecation` and `Sunset` headers: the page shows the operation as deprecated, since its date, and when it goes away, with the time left (counted when the page is read). A layout's `docs.status: 'deprecated'` marks its group on the page and sends no header. Each status but `live` has a badge and a banner, and the page filters by status. `successor` links what replaces it: an `operationId`, `METHOD /path`, or a URL.

The document carries them as `x-fyrqo-status`, `x-fyrqo-successor`, `x-fyrqo-deprecated` and `x-fyrqo-sunset` (ISO dates), and OpenAPI's `deprecated: true`.

### Versions

Path versions (`/v1/…`, `/v2/…`) get a switcher, and the page opens on the latest. [`api.version`](#versions) goes into the document as `x-fyrqo-version` (`{ path: '/api/v{version}', header: 'Api-Version', default: '2' }`): each versioned operation then shows the header that reaches it at the path without its version (`Api-Version: 1` at `/api/greeting`). The changelog compares each version with the next using [`fyrqo api diff`](#breaking-changes)'s rules, breaking changes first.

### Try it

Every operation has a request builder: a field per parameter, the body as fields kept in step with its JSON, extra headers. **Send** shows the real response: status, time, size, headers and body (as text).

- **Environment**: the switcher lists the document's `servers`; requests and code samples use the one chosen.
- **Credentials**: one field per scheme of [`api.security`](#security-schemes), entered once under **Credentials**. They stay in this tab (`sessionStorage`) and go only into Try it requests of operations that name the scheme (theirs, else `api.defaultSecurity`), as it says: a header, a query parameter, `Authorization: Basic` or `Bearer`; a cookie scheme is the browser's own cookie. **Forget** clears them.
- An API on another origin must allow the page with CORS.

`tryIt: false` leaves it out, in production for instance: `tryIt: { dev: true, production: false }`.

### Options

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { apiDocs } from 'fyrqo/plugins'

export default defineConfig({
  clients: { billing: { openapi: './contracts/billing.json' } },
  plugins: [
    apiDocs({
      title: 'Notes API',
      logo: '/logo.svg',
      groups: 'folders', // or 'tags'
      codeSamples: ['curl', 'client'],
      theme: { mode: 'system', accent: 'oklch(55% 0.2 260)', stylesheet: '/brand.css', css: '' },
      clients: ['billing'],
      staticExport: { enabled: true, out: 'api/index.html' },
    }),
  ],
})
```

- `theme`: `mode` is `system` (with the toggle), `light` or `dark`. The colors read Prismora's tokens (`--pm-*`) when the page links a Prismora theme through `stylesheet`.
- `clients`: names in [`clients`](#other-services-apis) whose documents get a page too, at `/docs/api/<name>`, from the copy `fyrqo sync` keeps. Every page then has a service switcher, and the `client` code sample uses `createClient<Clients['billing']>`.
- `staticExport`: the page as a file in the build output (`api-docs/index.html` by default), and each client's at `<name>/index.html` beside it, linked to each other.

## Typed client

The client has **end-to-end types**: what an endpoint takes and answers is what its callers see, so a change in one is a
type error in the other. It is as type-safe as tRPC, over plain HTTP that any other program can call too.

`fyrqo build` writes `.fyrqo/types/api.d.ts`. Then, in an island or a separate frontend:

```ts
import { createClient } from 'fyrqo/client'
const api = createClient({ baseUrl: 'https://api.example.com' })
const user = await api.get('/api/users/{id}', { params: { id: 'ada' }, query: { limit: 5 } })
// typed from the route's schemas; a problem response throws ApiError
```

Inside the app, the client also takes **route ids**, typed from `.fyrqo/types/routes.d.ts` without a build: the same keys as `href()` and `PageProps`.

```ts
const user = await api.get('/api/users/[id]', { params: { id } })
```

A `route()` handler and a contract's endpoint are typed from their schemas; a plain `GET = () => json(data)` endpoint from what it passes to `json()`. A `problem()` beside that changes nothing in the type, since the call throws it.

The client asks for what the schemas take, before validation. Params, a body and a required query field must be given. A field with a default may be left out, and one that a schema transforms has its type from before that: a text for `z.string().transform(…)`.

A route id is always typed from the endpoint's own module. A path with `{id}` has the types of the document that the last `fyrqo build` or `fyrqo dev` wrote. After a change in a schema, build again or use the route id.

`call` needs the method and path at runtime. Pass the imported contract directly, or use its type
with a checked method and path to keep the schema library out of the island:

```ts
import { createClient } from 'fyrqo/client'
import type { getUser } from '../contracts/users.ts'

const operation: typeof getUser = { method: 'GET', path: '/api/users/[id]' }
const user = await createClient().call(operation, { params: { id: 'ada' } })
```

**Types for every part of a call**, from `fyrqo/client`. Each takes a route id, an OpenAPI path, a contract (`typeof getUser`) or a `route()` handler (`typeof GET`):

```ts
import type { Body, ErrorOf, Params, Query, RequestOf, ResponseOf } from 'fyrqo/client'
import type { getUser } from '../contracts/users.ts'

type P = Params<'/api/users/[id]'>              // { id: string }
type Q = Query<'/api/users/[id]', 'GET'>        // the validated query: { limit: number }
type B = Body<'/api/users', 'POST'>             // the validated body
type R = ResponseOf<'/api/users/[id]', 'GET'>   // the 2xx body
type C = ResponseOf<'/api/users', 'POST', 201>  // one status' body
type E = ErrorOf<typeof getUser>                // { status: 404; problem: … } | …
type All = RequestOf<typeof getUser>            // { params; query; body; headers }
```

For [another app](/docs/services#types-of-another-apps-api) of the project, or a service of `clients`, name its API and then
the route: `ResponseOf<Services['api'], '/users/[id]'>`.

Pages have the same by route id: `LoaderData<'/blog/[slug]'>` and `ActionData<'/cart'>`, as well as `LoaderData<typeof import('./+page.tsx')>`.

The client keeps a caller’s `Accept` and `Content-Type` headers. It decodes `application/json` and
`+json` media as JSON, text and NDJSON as strings, and binary media as `Blob`.
Missing required path parameters and dot segments fail before fetching. A malformed
JSON error body still produces an `ApiError` with the HTTP status.

A call that may change something (any method but `GET`) and worked also lets go of the pages that
[client navigation](/docs/navigation#client-mode) fetched ahead, so the next click shows the change.

### Typed errors

An answer that isn't 2xx throws `ApiError`, with `status`, `problem` (the RFC 9457 body, `null` when the answer isn't JSON) and `response`. Its `problem` is typed by the statuses the endpoint declares in `responses`: `isApiError` narrows it for the endpoint you name, the way `ErrorOf` takes one.

```ts
import { isApiError } from 'fyrqo/client'

try {
  await api.call(operation, { params: { id } })
} catch (e) {
  if (isApiError<typeof getUser>(e) && e.status === 404) e.problem // the 404 schema's type
  throw e
}
```

After `e instanceof ApiError`, `status` is a number and `problem` is `unknown`: the class does not say which endpoint
answered.

`throw: false` resolves to a result instead, for every status, that you narrow with `ok` and `status`:

```ts
const r = await api.get('/api/users/[id]', { params: { id }, throw: false })
if (r.ok) console.log(r.data.name)                 // the 2xx body
else if (r.status === 404) console.log(r.problem)  // the 404 body the route declares
else console.error(r.status, r.problem)            // any other status: a plain problem, or null
```

- **Undeclared statuses** (a `502` from a proxy, a `429` from a rate limit) get `ProblemBody | null`, the RFC 9457 fields any server may send. Statuses are a finite union (`ErrorStatus`, 300 to 599), so a check for a declared one narrows to its type alone.
- **Types:** `ApiResult<E, M>` is what `throw: false` resolves to and `ApiErrorOf<E, M>` the error a call throws, for a route id, an OpenAPI path, a contract or a `route()` handler.
- **Network failures and timeouts** still reject, also with `throw: false`: there is no answer to describe.

A page often has to say which of them it was. `isNetworkError(error)` is `true` when no answer came. Each browser has other
words for that, so the client notes it where it waits for the answer:

```ts
import { isApiError, isNetworkError } from 'fyrqo/client'

export function messageFor(error: unknown): string {
  if (isNetworkError(error)) return 'No connection. Please try again.'
  if (error instanceof Error && error.name === 'TimeoutError') return 'This takes too long.'
  if (isApiError(error)) return error.message // the problem's `detail` or `title`
  throw error
}
```

- **It is `false`** for a timeout, for a call that its `signal` ended, for an error of a hook, and for an answer, also one that breaks off.
- **An answer that CORS refuses** counts as none. A browser does not tell the page the difference: look at its console.

### Timeouts, retries and hooks

```ts
import { backoff, createClient } from 'fyrqo/client'

const api = createClient({
  timeout: 5_000,                   // each try: AbortSignal.timeout semantics
  retry: backoff(),                 // idempotent methods, exponential backoff with jitter
  onRequest: (req) => req.init.headers.set('x-app', 'web 1.4'),
  onResponse: (res, req) => {},     // return a Response to replace the answer
  onError: (error, req) => console.error(req.url, error),
})
const stop = new AbortController()
await api.get('/api/feed', { timeout: 1_000, signal: stop.signal })
await api.post('/api/orders', { body: { sku: 'tee' }, retry: false })
```

- **`timeout`** (ms) bounds each try: it fails with a `TimeoutError` `DOMException`, as `AbortSignal.timeout()` does. It is combined with the call's own `signal` (`AbortSignal.any`), so either one stops the try. Bound a whole call, retries included, with `signal: AbortSignal.timeout(ms)`.
- **`retry`** is a policy: `(failure) => milliseconds to wait, or undefined to stop`. `backoff()` is the one Fyrqo ships, and only apps that import it carry it:
  - it retries `GET`, `HEAD`, `OPTIONS`, `PUT` and `DELETE` (idempotent, RFC 9110 §9.2.2), and any method sent with an `Idempotency-Key` header;
  - after a network failure or a timeout, also in the middle of an answer, or a `408`, `425`, `429`, `500`, `502`, `503` or `504`;
  - up to `limit` times (2), waiting a random time below a ceiling that starts at `delay` (300 ms) and doubles up to `maxDelay` (10 s), so clients that failed together don't retry together;
  - a `Retry-After` header (seconds or an HTTP-date, RFC 9110 §10.2.3) replaces the wait. One longer than `maxRetryAfter` (60 s) is not waited for: the call fails with that answer.

  Without `retry` nothing is retried: a call is sent once.

  `backoff({ limit, methods, statuses, delay, maxDelay, maxRetryAfter })` changes any of them. A call's `retry` replaces the client's, and `retry: false` turns it off. Aborting the call's `signal` stops a retry and the wait before it.
- **Hooks** take one function or a list:
  - `onRequest(req)` runs before each try, so a token is fresh on a retry. `req` is `{ url, init, attempt }`, and a hook may change `url` and `init` (`init.headers` is a `Headers`).
  - `onResponse(res, req)` runs on each answer before it is read, and may return another `Response` (after refreshing a token, say).
  - `onError(error, req)` runs once when a call fails, after its retries: an `ApiError` (also with `throw: false`), a `TimeoutError` or a network error. The call waits for it. If it throws, the call fails with that error in place of the first one, also with `throw: false`, and the hooks after it do not run.
  - What `onRequest` or `auth` throws is what the call fails with. There is no retry, and `onError` does not hear of it.

The typed client's size is budgeted: `createClient` is {{size:client}} brotli, {{size:client-retry}} with `backoff()` and {{size:client-auth}} with `credentials()` ([budgets](/docs/budgets)).

A `+server.ts` or `+page.tsx` can also export `search` (an `s.object`): the query string is then parsed into `ctx.search` for every method, and the schema appears in the document. See [Search params](/docs/routing#search-params).

## Other services' APIs

Any OpenAPI 3.0, 3.1 or 3.2 document types the same client, whatever the service is written in. Name each one in `clients`:

```ts title="fyrqo.config.ts"
export default defineConfig({
  clients: {
    billing: { openapi: 'https://billing.internal/openapi.json' }, // a URL
    shop: { openapi: './contracts/shop.yaml' },                    // a file, JSON or YAML
    users: { openapi: '@acme/users-contract' },                    // a package: its openapi.json
  },
})
```

`fyrqo sync` reads each document and writes `.fyrqo/types/clients/<name>.d.ts`. The client is then typed: paths, params, query, bodies, responses, and the problem of each error status the document declares.

```ts
import { createClient, type Clients, type ClientSchemas } from 'fyrqo/client'

const billing = createClient<Clients['billing']>({ baseUrl: 'https://billing.internal' })
const invoice = await billing.get('/invoices/{id}', { params: { id: '1042' } })
type Invoice = ClientSchemas['billing']['Invoice'] // a named schema of its document
```

- **Builds stay offline.** Only `fyrqo sync` fetches a URL. It keeps a copy in `clients/<name>.json` (`cache` moves it); commit it. `fyrqo build` and `fyrqo dev` type the client from that copy and never fetch, so a build is reproducible. When the service can't be reached, `fyrqo sync` says so and keeps the last copy.
- **The base URL** is the client's `baseUrl` option, usually from the environment, since each deployment calls its own. The document's first `servers` URL, with its variables set to their defaults, is shown in the generated file.
- **What is read:** `$ref`s inside the document (schemas, parameters, request bodies, responses, and pointers into a schema), `oneOf`/`anyOf` (a union), `allOf` (an intersection), `nullable` (3.0) and `type: [..., 'null']` (3.1), `enum` and `const`, `additionalProperties`, tuples (`prefixItems`), and schemas that contain themselves. A schema with no TypeScript form (`not`, `if`, a `pattern`) is left wider, never wrong.
- **What a caller sends:** a field with a `default` is optional, and so is a `readOnly` one (in an answer, a `writeOnly` one). A body may be left out unless the document says `required`. A `$ref` to another file is `unknown`: bundle the document first.
- **Bodies are sent as JSON.** For another JSON type, such as `application/merge-patch+json`, give it as the `content-type` header of the call. A multipart form with a file is an object with a `Blob`, any other one a `FormData`, and [`createDataClient`](#uploads-downloads-and-streams) sends both. An operation that takes none of these, such as `application/x-www-form-urlencoded`, has `body: never`: use `fetch` for it. `fyrqo sync` says how many of them a client has.
- **A query has the names of the URL.** An object is a name for each field: `'created[gte]'` where the document says `deepObject`. A list that goes into one value (`explode: false`) is a text, `fields: 'id,name'`, and so is a parameter with a media type of its own.
- **An answer** has the type of every 2xx status that the document declares.
- **Not typed:** header and cookie parameters (pass them as `headers`), range statuses (`4XX`) and `default` (they get the plain problem), and the methods the client has no call for (`HEAD`, `OPTIONS`, `TRACE`, `QUERY`).

### Contracts across repositories

A contracts package can export the same `contract()` values that the API implements and the web app
calls. Build a document alongside them in that package. Include `openapi.json` in its published files.
Run the document build before packing it and compare it to the last release with `fyrqo api diff`.

```ts title="scripts/document.ts"
import { openapiDocument } from 'fyrqo/openapi'
import { createItem, listItems } from '../src/items.ts'

const doc = openapiDocument([listItems, createItem], {
  info: { title: 'Items', version: '1.0.0' },
})
await Bun.write('openapi.json', JSON.stringify(doc))
```

In the implementing project, use `api: { implements: ['@example/contracts'] }` in the app or service
config. Each entry names an installed package containing an OpenAPI document or a local document
relative to the project root. This is an offline build check. It uses the selected routes before
public document filters, works with public docs turned off and adds no public endpoint.
Missing operations, incompatible inputs or outputs and changes in credential requirements fail
the build. Additional operations are fine.

A caller can check the deployed API against its own installed package in CI.

```sh
bunx fyrqo api verify https://api.example.org --contracts @example/contracts --json
```

A base URL selects its `/openapi.json`. Give the full JSON or YAML URL for a custom document.
Repeat `--contracts` to check several packages. Exit codes are 0 for compatible, 1 for breaking
changes and 2 for bad arguments, an unreadable document or a contract with no operations. The
check uses the compatibility rules below. Exercise handlers, authorization and behavior in tests too.

### Breaking changes

`fyrqo api diff <old> <new>` compares two documents (files, URLs or packages) and says, for each change, whether a client written against the old one can break on it:

```
breaking      GET /invoices/{id} response 200 (application/json).total: removed
breaking      POST /invoices request body (application/json).currency: added, required
non-breaking  GET /invoices query status: added
2 breaking, 1 non-breaking
```

What a client sends may grow and what it receives may shrink, never the other way:

| Change | In a request (sent) | In a response (received) |
| --- | --- | --- |
| A field removed | not breaking (the server ignores it), unless the object now takes no other fields | breaking |
| A field added | breaking when required | not breaking, unless the object allowed no other fields |
| A field made required | breaking | not breaking |
| A field made optional | not breaking | breaking |
| A type narrowed (`string \| null` → `string`), an enum value or a `oneOf`/`anyOf` branch removed, a stricter limit (`maxLength`, `minimum`), a rule added (`pattern`, `format`, `not`), an object closed for other fields | breaking | not breaking |
| A type widened, an enum value or a `oneOf`/`anyOf` branch added, a looser limit, a rule removed, an object opened for other fields | not breaking | breaking |
| A rule changed (another `pattern`, `multipleOf` or `if`) | breaking | breaking |

A union (`oneOf`, `anyOf`) is compared as a set of alternatives, and a schema without a union is a set of one. In a
request, each old alternative must fit a new one. In a response, each new alternative must fit an old one. An object
that becomes a union breaks the old clients when every branch asks for a new field:

```
breaking      POST /pay request body (application/json) (oneOf 1).kind: added, required
```

The order of the branches does not matter. `nullable: true`, `type: ['string', 'null']` and a union with `null` say the
same, and so do an `enum` and a union of `const`s. A `discriminator` counts too: a new name for a branch is a value
removed and a value added.

**What can't be shown to fit is reported as breaking.** Check such a line by hand. Examples are another `pattern`, an
object with `kind: 'card' | 'bank'` that becomes a union of one object for each kind, and a new branch of `oneOf` that
takes values of the old branches as well, because `oneOf` refuses a value that fits two.

- A schema with a name (`$ref`) is reported once for each body, at the nearest place.
- A body lists up to 100 breaking changes and 100 others, then how many more there are.
- The work has a limit, far above what an API with thousands of schemas takes. A schema past it is reported as
  `too large to compare`, which counts as breaking.
- A `$ref` to another file is compared by its name. Bundle the documents to compare what it holds.

Changes to required credential schemes, locations or scopes are treated as breaking.
An operation, a status (`200` → `201` is a status removed), a response body, a response header or a media type taken away is breaking; one added is not. So is another way to write a parameter (`style`, `explode` or `content`: `tags=a&tags=b` → `tags=a,b`). Webhooks and callbacks are compared the other way round, since the client receives them: a field that is gone from the event is breaking. A path whose parameters were only renamed (`{id}` → `{invoiceId}`) is the same operation.

- `--fail-on breaking` exits with 1 when a change is breaking: a CI gate.
- `--json` prints `{ breaking, nonBreaking, changes: [{ breaking, at, change }] }`.
- It exits with 2 when a document can't be read.

In CI, compare the document of `main` with the pull request's (here `openapi({ output: 'openapi.json' })` writes it at build time and it is committed):

```yaml title=".github/workflows/api.yml"
name: API
on: pull_request
jobs:
  breaking-changes:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
      - run: bun run build
      - run: git fetch --depth=1 origin main
      - run: git show origin/main:openapi.json > /tmp/openapi-main.json
      - run: bunx fyrqo api diff /tmp/openapi-main.json openapi.json --fail-on breaking
```

## Security schemes

Declare the schemes your API accepts once, as OpenAPI Security Scheme objects, and name them per operation:

```ts title="fyrqo.config.ts"
export default defineConfig({
  api: {
    security: {
      bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
    },
    defaultSecurity: ['bearer'], // optional: every endpoint whose route() names none
    securityCheck: 'enforce', // optional: a 401 without the credential (default 'document')
  },
})
```

```ts title="src/routes/api/me/+server.ts"
import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

export const GET = route({ security: ['bearer', 'apiKey'] }, async (ctx) => json(ctx.locals.user))
export const OPTIONS = route({ security: [] }, async () => new Response(null, { status: 204 })) // public
```

- **The document:** `api.security` is `components.securitySchemes`, each operation's `security` its own requirement list (any one of the schemes is enough), and `defaultSecurity` the document's `security`. `openapi({ security })` works too: it is the same map, and `api.security` wins on a name both have.
- **Documented by default:** the schemes go into the document and the typed client, and checking the credential is your app's code, as in Fastify, Hono or NestJS. Nothing else changes for a request.
- **Enforced, if you choose, on both runtimes:** with `api.securityCheck: 'enforce'`, a request to an operation that needs a scheme, without the credential where the scheme says, answers `401` before the guards, hooks and validation run. The body is an RFC 9457 problem of type `tag:fyrqo.com,2026:missing-credential` (the same on both runtimes), and `WWW-Authenticate` holds one challenge per scheme, in order: `Bearer` (an `http` bearer, `oauth2`, `openIdConnect`), `Basic realm="basicAuth"` (the scheme's name in `api.security` is its realm), `ApiKey name="X-Api-Key", in="header"`. Fyrqo checks only that the credential is there and not empty:
  - `http`: `Authorization: <scheme> <credentials>`, the scheme in any case;
  - `apiKey`: the header, query parameter or cookie `name` of `in`;
  - `oauth2` and `openIdConnect`: a bearer token in `Authorization`;
  - `mutualTLS`: the TLS layer's, which the app never sees, so it passes.

  The refusal is an audit event, `security.missing`.
- **Verifying the credential is your app's:** Fyrqo has no token format, user store or identity provider, and `'enforce'` accepts any text in the header. Check the credential in a [`before` hook](/docs/middleware#before-and-after-hooks) in the layout of the API's folder. It then covers every endpoint below it, new ones too, whatever `securityCheck` says. A hook does not see an operation's `security`, and a missing token does not make a route public. So name what differs from your `defaultSecurity`, and refuse everything else:

  ```ts title="src/routes/api/+layout.ts"
  import { problem } from 'fyrqo/openapi'
  import type { HookRequestContext } from 'fyrqo/server'
  import { userOfKey, userOfToken } from '../../lib/auth.ts' // your code
  import type { User } from '../../lib/users.ts'

  /** What a route accepts, as its `security` says. A route that is not listed needs a token. */
  const accepts: Record<string, string[]> = {
    'GET /api/me': ['bearer', 'apiKey'],
    'OPTIONS /api/me': [], // public
  }

  /** How the 401 names each scheme: a client learns from it what to send. */
  const challenges: Record<string, string> = {
    bearer: 'Bearer',
    apiKey: 'ApiKey name="X-Api-Key", in="header"',
  }

  async function signedIn(ctx: HookRequestContext) {
    const method = ctx.request.method === 'HEAD' ? 'GET' : ctx.request.method
    const schemes = accepts[`${method} ${ctx.route.id}`] ?? ['bearer']
    if (schemes.length === 0) return

    let user: User | undefined
    const [type = '', token] = (ctx.request.headers.get('authorization') ?? '').split(' ')
    if (token && type.toLowerCase() === 'bearer' && schemes.includes('bearer'))
      user = await userOfToken(token)
    const key = ctx.request.headers.get('x-api-key')
    if (!user && key && schemes.includes('apiKey')) user = await userOfKey(key)
    if (user) return { locals: { user } }

    ctx.setHeader('www-authenticate', schemes.map((name) => challenges[name]).join(', '))
    return problem(401, { detail: 'Send a valid token or API key.' })
  }

  export const before = [signedIn]
  ```

  `userOfToken` and `userOfKey` give the user, or `undefined`. [API keys and bearer tokens](/docs/sessions#api-keys-and-bearer-tokens) has an example of each: the token's signature is verified, and the key is looked up by its SHA-256 digest. Check what the user may do in the handler, in a `before` hook that runs after this one, or in the `guard` of a folder or endpoint further in. All of them see this `user`. A `guard` in the same `+layout` runs earlier and does not.
- **Types:** `fyrqo sync` writes `.fyrqo/types/security.d.ts`, so `security` takes only the names `api.security` declares. A name it doesn't declare also stops the build, since no request could pass it.

### Credentials in the typed client

`credentials(hook)` gives the client the credential of each operation that asks for one. It is not the `credentials` of
`fetch`: to send the visitor's session cookie to an API on another origin, use
[`init: { credentials: 'include' }`](/docs/services#the-visitors-session).

```ts
import { createClient, credentials } from 'fyrqo/client'

const api = createClient({
  auth: credentials((scheme) => (scheme.type === 'http' ? process.env.API_TOKEN : undefined)),
})
```

The client learns which operations need a credential from the server: the first call to one answers `401` with its challenges, and `hook` is asked for each challenged scheme in order (`{ type: 'http', scheme: 'bearer' }`, `{ type: 'apiKey', in, name }`). From then on, that operation's calls carry the first credential it gives from the start, and `hook` is asked each time, so a refreshed token is the one sent. The refused call itself goes again, once, only when the `401` is Fyrqo's own missing-credential problem (its `type` above): that one comes before guards, hooks and the handler, so nothing ran, and sending a `POST` again is safe; it is sent only under `'enforce'`. Any other `401`, from a guard or a handler that may already have written something, is the call's answer. An operation that never answers `401` never gets a credential. `http` credentials go in `Authorization` (`Bearer <token>`; for `Basic`, return the base64 `user:password`), API keys in their header, query parameter or cookie. A browser sets its own cookies and drops a `cookie` header, so a cookie key reaches the server only from server code.

To send a token with every call instead, `onRequest` sets it (see [hooks](#timeouts-retries-and-hooks)).

## Versions

- **By path:** folders are versions. `src/routes/v1/users/+server.ts` and `src/routes/v2/users/+server.ts` answer `/v1/users` and `/v2/users`, each with its own schemas, document entries and client types. Nothing else is needed.
- **By header:** `api.version` also lets a request name the version in a header, with the same folders:

  ```ts title="fyrqo.config.ts"
  import { defineConfig } from 'fyrqo/config'

  export default defineConfig({
    api: { version: { header: 'Api-Version', default: '1' } },
  })
  ```

  A request to `/users` with `Api-Version: 2` is answered by `src/routes/v2/users`, when that endpoint exists; otherwise the path is routed as it is (so `/health` keeps working, and an unknown version is a 404). `default` is the version of a request without the header; without it, such a request is routed as its path says. A path version wins: `/v1/users` stays version 1 whatever the header says.
  - `path` (default `'/v{version}'`) says where the versions are, below `api.base`: `'/api/v{version}'` for `src/routes/api/v2/…`, `'/{version}'` for date folders such as `src/routes/2026-12-01/…`. A version is letters, digits, `_`, `.` and `-`, a letter or digit first.
  - Every endpoint answer gets `Vary: Api-Version`, so caches keep the versions apart, and an endpoint picked by the header is never served from the [response cache](/docs/caching), which keys on the URL.
  - A browser on another origin sends the header after a CORS preflight: when `cors()`'s `headers` lists the allowed headers, add it there. The preflight itself has no version header, so it gets the CORS of the version a request without one would get (`default`).
  - The endpoint picked has its own [route rules](/docs/routing#route-rules) (its layouts', its own, its method's), over the config's rules by path (`rules`, `rateLimit`, `headers`). Those for the path asked for (`/users`) and those for the endpoint's own path (`/v2/users`) both hold. So write a rule for the versioned path: it holds however a request names its version, and a rate limit counts all of those requests together. A rule for `/users` alone does not hold for a request to `/v2/users`.
  - `ctx.route.id` is the endpoint's own path (`/v2/users`) in every hook, `handle` included; `ctx.url.pathname` is the path asked for (`/users`).
  - Such an endpoint answers at two addresses, `/v2/users` and `/users`. Protect it with a [guard in its folder](/docs/middleware#protect-a-section), which holds for both.

## Deprecation and sunset

```ts
export const GET = route(
  { deprecated: '2026-12-01', sunset: '2027-06-30', responses: { 200: s.array(s.string()) } },
  () => json(['tee']),
)
```

- **`deprecated`:** `true`, or since when: a `Date` or an ISO date (`'2026-12-01'` is the start of that day in UTC; a time needs its offset, `'2026-12-01T09:00:00+01:00'`). The operation is `deprecated` in the document, and a date is sent on every answer of it as `Deprecation: @1796083200` ([RFC 9745](https://www.rfc-editor.org/rfc/rfc9745), a Structured Field date in Unix seconds). `true` sends no header: RFC 9745 has no form without a date.
- **`sunset`:** when the operation goes away, sent as `Sunset: Wed, 30 Jun 2027 00:00:00 GMT` ([RFC 8594](https://www.rfc-editor.org/rfc/rfc8594), an HTTP-date). A sunset before the deprecation date is said when the route is made (RFC 9745 says it must not be), and a value that isn't a date stops it.
- **Every answer:** the handler's, a hook's, a validation `400`, a `401`, an error. A header the handler set itself is kept. Both runtimes send the same bytes: the build writes them into `operations.json`.
- **The typed client** says it once per operation, outside production (`process.env.NODE_ENV`): `[fyrqo] GET /api/old is deprecated since 2026-12-01T00:00:00.000Z, and goes away Wed, 30 Jun 2027 00:00:00 GMT`. Production bundles drop the check. In `.fyrqo/types/api.d.ts`, a deprecated operation is marked `@deprecated`.

## Webhooks

Fyrqo signs and verifies webhooks as the [Standard Webhooks](https://www.standardwebhooks.com) specification writes them, so they work with any sender or receiver that follows it. Each delivery carries three headers: `webhook-id`, `webhook-timestamp` (Unix seconds) and `webhook-signature`, which is `v1,` followed by the base64 HMAC-SHA256 of `id.timestamp.body`. A secret is `whsec_` followed by base64 key bytes (24 to 64 bytes is the spec's range). Both functions come from `fyrqo/server`, use Web Crypto, and work on both runtimes.

### Sending

```ts title="src/jobs/notify.ts"
import { job, s } from 'fyrqo/jobs'
import { sign } from 'fyrqo/server'

export default job({
  payload: s.object({ receiver: s.integer(), order: s.string() }),
  async run(ctx, { receiver, order }) {
    const sql = 'SELECT url, secret FROM receivers WHERE id = ?'
    const [to] = await ctx.db.query<{ url: string; secret: string }>(sql, [receiver])
    if (!to) return // it wants no more events
    const body = JSON.stringify({ type: 'order.paid', timestamp: new Date().toISOString(), data: { order } })
    const signed = await sign(body, to.secret, { id: ctx.job.id }) // a retry keeps its id
    const answer = await fetch(to.url, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', ...signed },
    })
    if (!answer.ok) throw new Error(`receiver ${receiver} answered ${answer.status}`) // so the job runs again
  },
})
```

`sign(payload, secret, { id, timestamp })` returns the three headers for `payload`, which must be the exact body you send (a string or bytes). `id` defaults to `msg_` and 128 random bits, and `timestamp` to now. When you retry a delivery, keep its `id` and sign it again: the receiver uses the id to tell a retry from a new message.

`fetch` follows redirects, and behind a 301 or 302 a `POST` becomes a `GET` without the event. So ask receivers for their final address. On the TypeScript runtime, `redirect: 'manual'` in the call makes a redirect a failure.

**Addresses that customers enter** can name a service inside your own network. Fyrqo doesn't refuse private addresses, and [`server.fetch.allow`](/docs/config) only helps with hosts you know ahead. So take only `https:` addresses, and send from a place that can't reach your internal services, or through a proxy that refuses private addresses. The specification has [a section on this](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#server-side-request-forgery-ssrf).

List the events you send in `api.webhooks`, and the OpenAPI document gets a `webhooks` section with each payload's schema and the three headers:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { s } from 'fyrqo/openapi'
import { openapi } from 'fyrqo/plugins'

const Order = s.object({ id: s.string(), total: s.number() }).named('Order')

export default defineConfig({
  plugins: [openapi()],
  api: {
    webhooks: {
      'order.paid': {
        summary: 'An order was paid',
        payload: s.object({ type: s.literal('order.paid'), timestamp: s.string(), data: Order }),
      },
    },
  },
})
```

Each event is a `post` with a JSON body. A payload can be `s.*`, JSON Schema, or another library's schema, as an endpoint's can. `operationId` defaults to the event name in camel case (`orderPaid`). The generated `.fyrqo/types/api.d.ts` also types each payload by event name, as `ApiWebhooks` in `fyrqo/client`.

### Receiving

```ts title="src/routes/api/hooks/+server.ts"
import { json, type RequestContext, verifyWebhook } from 'fyrqo/server'

export async function POST(ctx: RequestContext) {
  const event = await verifyWebhook<{ type: string; data: { order: string } }>(
    ctx.request,
    ctx.platform.env.WEBHOOK_SECRET,
    { store: ctx.kv },
  )
  // The sender may send an event again: the second time, this changes nothing.
  if (event.payload.type === 'order.paid')
    await ctx.db.run('UPDATE orders SET paid = 1 WHERE id = ?', [event.payload.data.order])
  return json({ ok: true })
}
```

`WEBHOOK_SECRET` is a variable of the server: [name it once](/docs/server-and-browser-code#environment-variables), so
that it is typed.

`verifyWebhook(request, secret, options)` returns `{ id, timestamp, body, payload }`, where `payload` is the body parsed as JSON. It reads a copy of the request, so the handler can still read the body. A delivery that fails a check throws an `HttpError`, as `error()` does, so the sender gets the status without any code of yours. The checks run in this order:

| Check | Status |
| --- | --- |
| a missing or empty `webhook-id`, `webhook-timestamp` or `webhook-signature`, or a timestamp that isn't a whole number of seconds | `400` |
| a timestamp more than `tolerance` seconds from now, either way (default 300, as in the Standard Webhooks libraries) | `401` |
| no `v1` signature in the header matches any of the secrets | `401` |
| a body that isn't JSON | `400` |
| the same delivery received before | `409` |

- **Signatures** are compared in constant time. The header may hold several signatures separated by spaces, and any one may match. Entries of other schemes (`v1a`, `v2a`) or malformed entries are skipped.
- **Rotating a secret:** pass a list, `verifyWebhook(request, [newSecret, oldSecret])`, while senders switch over. A delivery signed with any of them passes.
- **Replays:** a delivery is its id and timestamp. Both are signed, so a copied request can't change either, and a copy that arrives while its timestamp is still within the window gets a `409`. A sender's retry of the same message is signed again with a new timestamp, so it passes. Deduplicate by `event.id` in your own data, inside the transaction that handles the event, if you must process a message only once.
- **Where deliveries are remembered:**
  - by default, in the process's memory, at most 10,000 at a time (the oldest are dropped first). A built TypeScript server runs [one process per core](/docs/deployment#capacity), and each knows only its own;
  - `store: ctx.kv`, or any `KvStore`, when several processes or instances serve the endpoint, each delivery kept only until its timestamp leaves the window. They must share it: set `data.kv` to more than the default memory;
  - `store: false` turns the replay check off.

  A store has no atomic insert-if-absent, so two copies that arrive at the same instant may both pass. A secret that isn't `whsec_` and base64, or an empty list, is a mistake in the app and fails the request with a `500`.

In portable code (the Rust runtime), `verifyWebhook` takes `ctx.request` and an object literal whose `store` is `ctx.kv` or `false`, and `sign` signs a text body. A store of your own is TS-only. The two runtimes are tested against the same vectors, starting with the Standard Webhooks reference libraries' own.
