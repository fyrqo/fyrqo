---
title: Loaders, actions & endpoints
description: Load data on the server, handle forms with progressive enhancement, and write API endpoints with web-standard Request and Response.
section: Data & server
order: 1
---

# Loaders, actions & endpoints

Everything on the server takes a `RequestContext`. Give it the route id, `RequestContext<'/products/[id]'>`, and `params` and `search` are typed from the route ([Typed routes](/docs/routing#typed-routes)):

| Field | What it holds |
| --- | --- |
| `request` | The web `Request` |
| `url` | Parsed `URL` |
| `params` | Route params: `{ slug: 'hello' }` |
| `search` | The query string parsed with the route's `search` schema (`{}` without one). See [Search params](/docs/routing#search-params) |
| `platform` | Host bindings from the adapter (Cloudflare `env`, Vercel context, …). Typed by `fyrqo sync` on Cloudflare: `platform.env.DB` |
| `locals` | Per-request storage shared by loaders, actions and endpoints |
| `setHeader(name, value)` | Sets a response header. `set-cookie` is added to the cookies set before it |

A header holds Latin-1 text (`é`, not `日`) without a line break. For any other value `setHeader()` throws a `TypeError`, and so do `json()` and `new Response()` with it in `headers`. Without a `catch` the request ends with a 500, on both runtimes, and never with an answer that lacks the header. Escape text that a visitor chose: `encodeURIComponent(title)`.

## Loaders

```tsx title="src/routes/products/[id]/+page.tsx"
import type { PageProps, RequestContext } from 'fyrqo'
import { notFound } from 'fyrqo/server'

export async function loader(ctx: RequestContext<'/products/[id]'>) {
  const sql = 'SELECT name FROM products WHERE id = ?'
  const [product] = await ctx.db.query<{ name: string }>(sql, [ctx.params.id])
  if (!product) throw notFound()
  ctx.setHeader('cache-control', 'public, max-age=60')
  return product
}

export default function Product({ data }: PageProps<'/products/[id]'>) {
  return <h1>{data.name}</h1>
}
```

`PageProps<'/products/[id]'>` reads `data` from the loader (awaited), so it never drifts from what the loader returns. `PageProps<Product>` (data given by hand) still works.

`params` are decoded, so one can hold any character, `/` and `?` included. Before it goes into another service's address, encode it again: `encodeURIComponent(params.id)`.

A page's loader and all its layouts' loaders run **in parallel**. Throw `notFound()`, `error(403)` or `redirect('/login')` to short-circuit; see [Error handling](/docs/error-handling).

Such an answer counts the same when a loader or an action **returns** it: the visitor gets the redirect or the error page, and the page never renders with it as `data` or `form`. The samples throw, because `throw` also ends the request from inside a function that the loader calls.

### Server code stays on the server

Loaders, actions, `head` and the other options of a page or a layout run only on the server. When the file also defines an [island](/docs/islands), the browser gets the island and what it needs. The options stay out, **with everything only they use**: helper functions, and imports such as your database client or API keys. So do the page's markup and its other exports ([the exact rules](/docs/server-and-browser-code#a-page-or-layout-file-with-an-island)).

The build enforces the rest of the line: a module named `*.server.ts`, in `src/server/` or marked with `import 'fyrqo/server-only'` fails the build if an island reaches it, and so does browser code that reads a server environment variable. [Server and browser code](/docs/server-and-browser-code) lists exactly what the browser receives.

Loader data itself stays on the server too, except what you render or pass to an island as props. A page or layout that is an island itself gets all of it as props, so all of it is in the HTML. Its own source makes it one: an event, a `ref`, a call such as `signal()`, `'use island'` or `ssr = false`. A function it imports does not. A route file can also export a component of another file as its page or layout: if that component is an island, for whatever reason, it gets all loader data too ([Imported hooks](/docs/islands#imported-hooks)). To fetch it from the browser as JSON, add an endpoint next to the page and choose exactly what it returns:

```ts title="src/routes/products/[id]/+server.ts"
import { json, type RequestContext } from 'fyrqo/server'
import { publicProduct } from '../../../lib/products.ts'

export const GET = async ({ params }: RequestContext<'/products/[id]'>) =>
  json(await publicProduct(params.id))
```

Browsers asking for HTML get the page; `fetch('/products/42')` gets the JSON. Both answers carry `Vary: Accept`, so a CDN or browser cache keeps them apart. Beside an endpoint without a `GET`, the page answers every `GET`.

An endpoint returns a `Response`: `json(data)` for data. Data alone is an error (500) that says so, unless the app has [codecs](/docs/openapi#body-codecs).

## Actions (forms)

Forms work without JavaScript. A `POST` to a page runs its `action`, then renders the page with the result as `form`:

```tsx title="src/routes/subscribe/+page.tsx"
import type { PageProps, RequestContext } from 'fyrqo'
import { redirect } from 'fyrqo/server'

export async function action(ctx: RequestContext<'/subscribe'>) {
  const data = await ctx.request.formData()
  const email = String(data.get('email') ?? '')
  if (!email.includes('@')) return { error: 'Enter a valid email', email }
  await ctx.db.run('INSERT INTO subscribers (email) VALUES (?)', [email])
  return redirect('/thanks') // 303
}

export default function Subscribe({ form }: PageProps<'/subscribe'>) {
  return (
    <form method="post">
      <input name="email" type="email" value={form?.email ?? ''} required />
      {form?.error && <p role="alert">{form.error}</p>}
      <button>Subscribe</button>
    </form>
  )
}
```

`form` is what the action returned (a returned `Response`, like the redirect, is left out of its type), and `undefined` until the form is posted.

> [!IMPORTANT]
> Actions reject cross-site submissions: a `POST` whose `Origin` header doesn't match the site gets a `403` (`app.trustedOrigins` allows some sites, `app.csrf: false` turns the check off; see [Security](/docs/security#cross-site-form-posts)). Pages without an `action` answer `405` to non-GET requests.

### Typed forms

An action can validate its fields with a schema instead of reading them by hand. Write the form's [contract](/docs/openapi#contract-first), a `POST` to the page, and `implement` it:

```tsx title="src/routes/signup/+page.tsx"
import type { PageProps } from 'fyrqo'
import { contract, implement, s } from 'fyrqo/openapi'
import { redirect } from 'fyrqo/server'

const signup = contract({
  method: 'POST',
  path: '/signup',
  body: s.object({ email: s.string().email(), age: s.integer().min(18) }),
})

export const action = implement(signup, async (ctx, { body }) => {
  // body: { email: string; age: number }, already valid. `age` arrived as text and is a number here.
  const sql = 'INSERT INTO accounts (email, age) VALUES (?, ?) ON CONFLICT (email) DO NOTHING'
  const { changes } = await ctx.db.run(sql, [body.email, body.age])
  if (changes === 0) return { taken: true }
  throw redirect('/welcome')
})

export default function Signup({ form }: PageProps<'/signup'>) {
  return (
    <form method="post">
      <input name="email" value={form?.values?.email ?? ''} />
      {form?.errors?.email && <p role="alert">{form.errors.email}</p>}
      <input name="age" value={form?.values?.age ?? ''} />
      {form?.errors?.age && <p role="alert">{form.errors.age}</p>}
      {form?.taken && <p role="alert">That email has an account</p>}
      <button>Sign up</button>
    </form>
  )
}
```

The post is read and checked before the action runs, with the same rules and messages on the [TS and Rust runtimes](/docs/runtimes):
- **Form fields are text.** Each one is converted to the type the schema asks for (`"36"` to `36` for an integer), then validated. An empty optional field becomes `null` where the schema allows it: see [Empty fields](/docs/openapi#empty-fields).
- **Valid input** runs the action with typed `params`, `query` and `body`. What it returns becomes `form`, as for any action, and a thrown or returned `Response` (a redirect) is sent as is.
- **Invalid input** doesn't run the action. The page renders again with a `400`, and `form` holds:

| Field | What it holds |
| --- | --- |
| `form.values` | What was sent, as text, by field name: put it back in the inputs. A field that takes a list, such as checkboxes with one name, has a list of texts |
| `form.errors` | The first message of each invalid field: `form.errors.email` |
| `form.issues` | Every issue, as `{ path, message }`, like a `400` problem's `errors`: also those of the params, the query and the body as a whole |

`PageProps<'/signup'>` types all of it from the schema: `form.errors.emial` is a type error, `form.values.age` is a `string`, and `form.values.tags` a list of them where the schema has a list. Each side's fields read as `undefined` on the other: `form.errors` on what the action returned, `form.taken` on the invalid state. So `form?.errors?.email` and `form?.taken` work without narrowing.

It works without JavaScript: the browser posts the form and gets the page back with the errors. With [client navigation](/docs/navigation#forms), the same answer is swapped in place.

**Any schema source.** The body can be `s.*`, a JSON Schema object (TypeBox, a generated file), or any [Standard Schema](https://standardschema.dev) library, such as Zod or Valibot. A library's JSON Schema (from Standard JSON Schema, or the `api.toJsonSchema` converter) converts the fields before the library validates them, so the field errors are the library's own messages. On the Rust runtime that JSON Schema is the validator, with Fyrqo's messages. A library rule with no JSON Schema form still works on the TS runtime, which gets the fields as text. The Rust runtime can't run it, so a build for it fails and names the action (`ACTION /signup body`), as it does for an [endpoint](/docs/openapi#schemas-from-any-library) and for a [rule it does not check](/docs/openapi#portable-validation). A TS-only app sets `portable: false`.

The contract's path is the page's route, and its method is `POST`: the build fails on any other. A contract holds only schemas, so a page can share it with the island or test that posts the same form. Without a contract, `export const action = route({ body }, handler)` validates the same way. Its handler returns a `Response`, usually a redirect.

## Endpoints

`+server.ts` exports one function per HTTP method:

```ts title="src/routes/api/hello/+server.ts"
import type { RequestContext } from 'fyrqo'
import { json } from 'fyrqo/server'

export const GET = ({ url }: RequestContext<'/api/hello'>) => json({ hello: url.searchParams.get('name') ?? 'world' })

export const POST = async ({ request }: RequestContext<'/api/hello'>) => {
  const body = await request.json()
  return json({ received: body }, { status: 201 })
}
```

The typed API client reads these handlers' `json()` types by route id: `createClient().get('/api/hello')` (see [API client](/docs/openapi)). They are typed as they arrive: what is a `Date` here is a `string` there. `HEAD` falls back to `GET`, and unknown methods get a `405` with an `Allow` header. With the static adapter, `GET` endpoints are prerendered to files (this site's `/search.json` is one).

## Helpers

`redirect()` escapes what is outside ASCII in the address, so `redirect('/café')` works. In a
`Location` that you write yourself, `new Response(null, { status: 303, headers: { location } })`,
Fyrqo escapes such characters too, but on JavaScript hosts a header can't be made with one past
`ÿ`: with `/日本` the `Response` itself throws a `TypeError`. `redirect()` takes every address. It
accepts external destinations. For a return URL from a form or query string,
select a known local path from an allowlist. Passing an unchecked `next` value can send the
visitor to another origin, including when the value starts with `//`.

Typed forms return a `400` for a missing multipart boundary or a truncated body, including
when a schema accepts text fields only. So do `request.json()` and `request.formData()` in your own
code, for a body that is not JSON or not a form: you need no `try` around them.

| Helper (`fyrqo/server`) | What it does |
| --- | --- |
| `json(data, init?)` | JSON `Response` |
| `redirect(location, status = 303)` | Redirect `Response`, to throw or return |
| `error(status, message?)` | HTTP error, to throw or return |
