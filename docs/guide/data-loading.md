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
| `setHeader(name, value)` | Adds a response header |

## Loaders

```tsx title="src/routes/products/[id]/+page.tsx"
import type { PageProps, RequestContext } from 'fyrqo'

export const loader = async ({ params, setHeader }: RequestContext<'/products/[id]'>) => {
  setHeader('cache-control', 'public, max-age=60')
  return db.product(params.id)
}

export default function Product({ data }: PageProps<'/products/[id]'>) {
  return <h1>{data.name}</h1>
}
```

`PageProps<'/products/[id]'>` reads `data` from the loader (awaited), so it never drifts from what the loader returns. `PageProps<Product>` (data given by hand) still works.

A page's loader and all its layouts' loaders run **in parallel**. Throw `notFound()`, `error(403)` or `redirect('/login')` to short-circuit; see [Error handling](/docs/error-handling).

### Server code stays on the server

Loaders, actions, `head` and the other page options run only on the server. When a page file also defines an [island](/docs/islands), the client build removes those exports **and everything only they use**: helper functions, and imports such as your database client or API keys. They never reach the browser.

The build enforces the rest of the line: a module named `*.server.ts`, in `src/server/` or marked with `import 'fyrqo/server-only'` fails the build if an island reaches it, and so does browser code that reads a server environment variable. [Server and browser code](/docs/server-and-browser-code) lists exactly what the browser receives.

Loader data itself stays on the server too, except what you render or pass to an island as props. To fetch it from the browser as JSON, add an endpoint next to the page and choose exactly what it returns:

```ts title="src/routes/products/[id]/+server.ts"
import { json } from 'fyrqo/server'
import { publicProduct } from '../../../lib/products.ts'

export const GET = async ({ params }) => json(await publicProduct(params.id))
```

Browsers asking for HTML get the page; `fetch('/products/42')` gets the JSON. Both answers carry `Vary: Accept`, so a CDN or browser cache keeps them apart.

## Actions (forms)

Forms work without JavaScript. A `POST` to a page runs its `action`, then renders the page with the result as `form`:

```tsx
import { redirect } from 'fyrqo/server'

export const action = async ({ request }: RequestContext<'/subscribe'>) => {
  const data = await request.formData()
  const email = String(data.get('email') ?? '')
  if (!email.includes('@')) return { error: 'Enter a valid email', email }
  await subscribe(email)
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
> Actions reject cross-site submissions: a `POST` whose `Origin` header doesn't match the site gets a `403`. Pages without an `action` answer `405` to non-GET requests.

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

The typed API client reads these handlers' `json()` types by route id: `createClient().get('/api/hello')` (see [API client](/docs/openapi)). `HEAD` falls back to `GET`, and unknown methods get a `405` with an `Allow` header. With the static adapter, `GET` endpoints are prerendered to files (this site's `/search.json` is one).

## Helpers

| Helper (`fyrqo/server`) | What it does |
| --- | --- |
| `json(data, init?)` | JSON `Response` |
| `redirect(location, status = 303)` | Redirect `Response` |
| `error(status, message?)` | Throw to answer with an HTTP error |
