---
title: Middleware
description: handle in src/hooks.ts runs for every request; before and after hooks run around routes, layouts and methods, and background work runs after the response.
section: Data & server
order: 9
---

# Middleware

Export `handle` from `src/hooks.ts` and it runs **for every request**: pages, endpoints, form posts and error pages. Only the redirect of [`app.trailingSlash`](/docs/routing#trailing-slashes) comes before it: an address in the other form gets its 308 at once. It gets the request before routing and decides what to do with it:

```ts title="src/hooks.ts"
import type { Handle } from 'fyrqo/server'
import { findUser } from './lib/users.ts'

export const handle: Handle = async ({ ctx, resolve }) => {
  // 1. Share data with every guard, loader, action and endpoint (type it with `Locals`).
  const id = ctx.session.get('userId')
  const user = id && (await findUser(id))
  if (user) ctx.locals.user = user

  // 2. Render the page (or run the endpoint)...
  const response = await resolve(ctx)

  // 3. ...and change the response.
  response.headers.set('x-frame-options', 'DENY')
  return response
}
```

`ctx.session` comes from the [`sessions()` plugin](/docs/sessions#sessions). Declare what it holds in `SessionData`, so
that `id` is a `string` here.

Loaders read the user back from `locals`:

```tsx title="src/routes/account/+page.tsx"
import type { PageProps } from 'fyrqo'
import { type RequestContext, redirect } from 'fyrqo/server'

export function loader({ locals }: RequestContext) {
  if (!locals.user) throw redirect('/login')
  return { name: locals.user.name }
}

export default ({ data }: PageProps<'/account'>) => <h1>Hello {data.name}</h1>
```

`handle` sets `locals` by hand, so they are typed only by [`Locals`](/docs/sessions#guards). A `before` hook that
returns them gets them typed everywhere with no cast: see [Typed `locals`](#typed-locals).

## Protect a section

`handle` shares data and changes responses. Who may open a section is decided by a
[`guard`](/docs/sessions#guards) in the section's layout:

```tsx title="src/routes/admin/+layout.tsx"
import type { LayoutProps } from 'fyrqo'
import { error, type RequestContext, redirect } from 'fyrqo/server'

/** Runs before every page, form post and endpoint under /admin. */
export function guard({ locals }: RequestContext) {
  if (!locals.user) throw redirect('/login')
  if (locals.user.role !== 'admin') throw error(403, 'Admins only')
}

export default function AdminLayout({ children }: LayoutProps<'/admin'>) {
  return <main>{children}</main>
}
```

**Comparing `ctx.url.pathname` in `handle` does not protect a section.** `handle` sees the address as the visitor
wrote it, and one route can have several. `/admin/users` is also `/es/admin/users` with a
[locale prefix](/docs/i18n#routing) and `/es/gestion/usuarios` with
[translated addresses](/docs/i18n#translating-page-urls). `/v1/admin/users` is also `/admin/users` with a
[version header](/docs/openapi#versions). A check of one spelling lets the others pass. A guard belongs to the route,
so it holds for all of them.

The guard covers the error pages of this folder (`+error`, `+404`) too. A visitor it refuses never gets this layout,
and its `loader` does not run for them. A 403 shows the
[error page above the folder](/docs/error-handling#what-a-refused-visitor-sees).

When other code needs to know the route, read `ctx.route.id`, in `handle` and in every other hook. It is
`'/admin/users'` whatever the address was.

To compare paths, read `ctx.path`. It is the path that Fyrqo finds the route by, and the same for each address of a
page: it has the source language's names, no language prefix and no slash at the end.

| Address | `ctx.url.pathname` | `ctx.path` |
| --- | --- | --- |
| `/pricing` | `/pricing` | `/pricing` |
| `/%70ricing` | `/pricing` | `/pricing` |
| `/es/precios` | `/es/precios` | `/pricing` |
| `/es/equipos/a%2Fb` | `/es/equipos/a%2Fb` | `/teams/a%2Fb` |

```ts title="src/hooks.ts"
import type { Handle } from 'fyrqo/server'

/** The pages of the shop are never framed, in any language. */
export const handle: Handle = async ({ ctx, resolve }) => {
  const response = await resolve(ctx)
  if (ctx.path === '/shop' || ctx.path.startsWith('/shop/'))
    response.headers.set('x-frame-options', 'DENY')
  return response
}
```

Every hook has it, and so do guards, loaders, actions and endpoints. A letter outside ASCII stays escaped, as browsers
send it: `/caf%C3%A9`. With a [version header](/docs/openapi#versions) it is the path that was asked for (`/users`).

The OpenAPI document and the [API reference page](/docs/openapi#the-reference-page) are the exception: they are not
routes, so no `guard` and no `before` hook runs for them. Each has one address. There, comparing `ctx.url.pathname` in
`handle` is the right check, and the only one.

In an app with locale prefixes or translated addresses, `fyrqo dev` and `fyrqo build` warn when `src/hooks.ts`, or a
file it imports, compares `url.pathname`. Comparing it with the address of the document or of a reference page gives no
warning.

With [`api.version`](/docs/openapi#versions) an endpoint in a version's folder has a second address: `/v1/admin/users`
also answers at `/admin/users` to a request that names version 1 in the header. They warn there too when a comparison
holds for only one of the two. A folder for every version, `src/routes/[version]/admin/users`, counts as well. A check
that names both addresses gives no warning: `path.startsWith('/admin') || path.startsWith('/v1/admin')`, or a list with both.

## What `handle` can do

| To | Do this |
| --- | --- |
| Continue | `return resolve(ctx)` |
| Answer itself | `return new Response('Too many requests', { status: 429 })` |
| Redirect | `throw redirect('/maintenance')` |
| Show an error page | `throw error(503, 'Back in an hour')`: renders the nearest `+error` page |
| Change the response | `const res = await resolve(ctx)`, then `res.headers.set(…)` |

`ctx` has `request`, `url`, `path`, `route`, `locals`, `platform` (Cloudflare bindings and the like, typed by `fyrqo sync`) and `setHeader`. Route `params` don't exist yet: `resolve` reads them.

After `resolve`, `ctx.locals` has what the route's hooks added. An error or a redirect that `handle` throws then goes out
with the headers and cookies the route set through `ctx`.

## Before and after hooks

`handle` runs for every request, also where no route answers. A hook runs for a route, and has its `params`: export
`before` and `after` lists from `src/hooks.ts` (every route), a `+layout` (every route below it), a `+page` or `+server` (that
route), or a method's `route()` (that method):

```ts title="src/hooks.ts"
import { type After, background, type RequestContext } from 'fyrqo/server'
import { findUser } from './lib/users.ts'

async function session(ctx: RequestContext) {
  const id = ctx.session.get('userId')
  return { locals: { user: id ? await findUser(id) : undefined } }
}

const securityHeaders: After = ({ response }) => {
  response.headers.set('x-frame-options', 'DENY')
}

const countVisit: After = async ({ ctx }) => {
  await ctx.db.run('INSERT INTO visits (route) VALUES (?)', [ctx.route.id])
}

export const before = [session]
export const after = [securityHeaders, background(countVisit)]
```

```ts title="src/routes/orders/+server.ts"
import { route, s } from 'fyrqo/openapi'
import { error, json, type RequestContext } from 'fyrqo/server'

async function signedIn(ctx: RequestContext) {
  const { user } = ctx.locals // from `session` above
  if (!user) throw error(401, 'Sign in to order')
  return { locals: { user } }
}

export const POST = route(
  { body: s.object({ sku: s.string() }), before: [signedIn] },
  async (ctx, { body }) => {
    await ctx.db.run('INSERT INTO orders (user, sku) VALUES (?, ?)', [ctx.locals.user.id, body.sku])
    return json({ ok: true }, { status: 201 })
  },
)
```

Take the user from `ctx.session`, which only the server can write. A plain cookie such as `ctx.cookies.get('user')`
holds whatever the visitor put in it, so it is never an identity.

They run from the outside in:

1. rate limits;
2. the global `before` (`src/hooks.ts`);
3. each layout from the outermost in: its [`guard`](/docs/sessions#guards), then its `before`;
4. the page or endpoint: its `guard`, then its `before`;
5. for a `route()` method: validation, then the method's `before` (it gets the validated input too);
6. the handler;
7. the `after` hooks in the opposite order: the method's, the route's, the layouts' from the innermost out, the
   global ones. They run on every answer, error pages included, except the method's own: those see what its handler or
   its `before` returned, not a 400 for invalid input and not an error that was thrown. What has to see those too goes
   into the route's `export const after`.

To do something only once a request has succeeded, such as sending a confirmation, call
[`ctx.defer()`](#work-after-the-response) in the handler after the work is done, or test `response.ok` in the hook.

So a guard sees the `locals` that the hooks outside its folder return, such as the `user` of `session` above. A hook in
the same file runs after the guard, only for those it lets in. Where a guard refuses, the hooks outside it have run.

`fyrqo dev` warns when a guard or hook reads a field of `ctx.locals` that a later hook adds. The field was not there
yet, so a check like `if (ctx.locals.user?.banned)` would let everybody in.

| A `before` can | Do this |
| --- | --- |
| Go on | return nothing |
| Add to `locals` | `return { locals: { user } }` |
| Answer itself | `return json({ error: 'busy' }, { status: 429 })`: the hooks after it and the handler don't run; every `after` still does |
| Stop | `throw error(403)` or `throw redirect('/login')`; returned, they count the same |

The headers and cookies a `before` sets on `ctx` go out with the answer, also when the hook answers itself.

An `after` gets `{ ctx, response }`: change the response's headers, or return another response to send instead.

Every hook, loader, action and endpoint has **`ctx.route.id`**: the id of the route the request matched, the one
`href()` and `PageProps<'/x'>` take (`'/blog/[slug]'`, not the URL). Both runtimes set the same one. It is `null` only
where no route matched (a 404 page, and its layouts' loaders), and on a channel connection it is the channel's path
(`'/_fyrqo/ch/chat'`). A guard or `before` hook that runs for an
[error page](/docs/error-handling#what-a-refused-visitor-sees) gets the folder of that page (`'/blog'`).

### Typed `locals`

What a `before` returns in `{ locals }` is typed for what runs after it, with no cast and no declaration:

```ts title="src/hooks.ts"
import type { RequestContext } from 'fyrqo/server'
import { findUser } from './lib/users.ts'

async function session(ctx: RequestContext) {
  const id = ctx.session.get('userId')
  const user = id ? await findUser(id) : undefined // User | undefined
  return { locals: { user } }
}
export const before = [session]
```

```tsx title="src/routes/account/+page.tsx"
import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'

export const loader = (ctx: RequestContext<'/account'>) => ({ name: ctx.locals.user?.name }) // typed

export default ({ data }: PageProps<'/account'>) => <h1>Hello {data.name}</h1>
```

`fyrqo sync` (and `dev` and `build`) writes it down in `.fyrqo/types/routes.d.ts`, from the return types of the hooks:

- **`src/hooks.ts`'s** are typed on every context, `RequestContext` included.
- **A layout's** are typed on `RequestContext<'/route'>` of every route below it, and on the layout's own
  (`RequestContext<'/(app)'>`).
- **A page's or endpoint's** are typed on that route's `RequestContext<'/route'>`.
- **A method's** (`route({ before })`) are typed on its handler's `ctx`. For the others name the route there too, as in a
  plain handler: `route({ body }, async (ctx: RequestContext<'/teams/[id]'>, { body }) => …)`. `implement()` takes the
  same. Such a `ctx` has the method's own when you add `& { locals: HookLocals<typeof hook> }`.

A local no hook adds is `unknown` (`ctx.locals.usr.name` fails to type-check). `Locals` still types what `handle` or
your own code sets ([an example](/docs/sessions#guards)), and `HookLocals<typeof hook>` names
what a hook adds. `sequence(a, b)` keeps what `a` and `b` add.

- A plain array has one element type, and a sync hook that returns nothing absorbs the others' in it (TypeScript
  reduces the union). When a list mixes one with hooks that add locals, write it `as const`:
  `export const before = [requestId, session] as const`.
- A `src/hooks.ts` hook is typed everywhere, even in a hook listed before it, which runs before the value is set.
- A hook whose returned locals are computed from other locals (`{ locals: { admin: ctx.locals.user.role === 'admin' }
  }`) needs its return type written down: TypeScript can't infer a type from itself.
- Don't annotate the list (`export const before: Before[] = …` types nothing); `satisfies Before[]` keeps the types.

### Work after the response

- **`background(hook)`** in a list runs that hook after the response has been sent, never delaying it. A `before` in
  the background can't add `locals` or answer; an `after` in the background sees the status and headers.
- **`ctx.defer(task)`** does the same from a handler or hook: `ctx.defer(() => sendEmail(user))`.
- Read the request's body before you answer. The host drops what is left of it with the response.

The host keeps such work alive (`waitUntil` on Workers, Vercel and Netlify; Fyrqo's server finishes it before a
graceful stop). AWS Lambda has no time after the answer: there the function ends when the work is done, and the visitor waits
for it unless the function streams ([AWS Lambda](/docs/deployment#aws-lambda)). A failure goes to `handleError` with `where: 'background'`. At most `app.deferMaxTasks` (1024) run at
once per process: past that, a response waits for its own deferred work, so nothing is dropped and memory stays bounded.

### Channel connections

Opening a [realtime channel](/docs/realtime) connection runs `src/hooks.ts`'s `before`, then the `before` the channel
module exports (`src/channels/chat.ts`). A hook can refuse the connection (return a `Response`, `throw error(401)`) or
add to `locals`, which the channel reads as `conn.locals`. Guards, layouts and `after` hooks don't apply to a
connection, and an SSE connection's messages (its POSTs) run no hooks: they belong to a connection the hooks let
through.

```ts title="src/channels/chat.ts"
import { error, type RequestContext } from 'fyrqo/server'
import { mayJoin } from '../lib/rooms.ts' // your check

async function member(ctx: RequestContext) {
  const { user } = ctx.locals
  const room = ctx.url.searchParams.get('room') ?? 'lobby' // the visitor's choice, so check it
  if (!user) throw error(401) // refuses the connection
  if (!(await mayJoin(user, room))) throw error(403)
  return { locals: { room } }
}
export const before = [member]
```

### In the Rust build

Hooks compile to Rust like handlers when each one is a function declared in the same file and named in the list
(`[auth, background(audit)]`). A `before` answers with `json()`, `problem()` or `new Response()`, or stops with
`error(…)` or `redirect(…)`. A hook imported from another file, or a list built at runtime, fails the build
with the line to change; put shared hooks in a layout, or wrap the import in a local function.

### Hooks written in Rust

A hook can live in your crate (`backend.crate`, see [Rust backend](/docs/rust-backend)) and be named in any list:

```rust title="server/src/lib.rs"
use std::sync::Arc;

#[fyrqo::before]
pub async fn tenant(ctx: Arc<fyrqo::Ctx>) -> fyrqo::Result<fyrqo::app::Before> {
    let Some(host) = ctx.header("host") else { return Ok(fyrqo::app::Before::Answer(fyrqo::response::text("no host", 400))) };
    Ok(fyrqo::app::Before::Next(fyrqo::Value::object([("locals", fyrqo::Value::object([("tenant", fyrqo::Value::str(host))]))])))
}

#[fyrqo::after]
pub async fn stamp(_ctx: Arc<fyrqo::Ctx>, mut response: fyrqo::Response) -> fyrqo::Result<fyrqo::Response> {
    response.headers_mut().insert("x-served-by", fyrqo::http::HeaderValue::from_static("rust"));
    Ok(response)
}
```

```ts title="src/hooks.ts"
import { stamp, tenant } from 'rust:server'
export const before = [tenant]
export const after = [stamp]
```

The Rust runtime calls them directly. The TS runtime calls them through the same addon (or Wasm build) as
`#[fyrqo::export]` functions, with the context as JSON: the request's method, URL and headers (not its body), the
params, `locals`, `ctx.route.id`, the locale and the request id. So `locals` must be JSON there, and an `after` hook
gets the response's status and headers: a response it returns with no body keeps the original's. Write the attribute
as `#[fyrqo::before]` / `#[fyrqo::after]` (the build finds the hooks by it). What a Rust hook adds to `locals` is not
typed on the TS side.

A hook that refuses a request returns the error: `Err(fyrqo::error(401, "Sign in"))`, `Err(fyrqo::not_found())` or
`Err(fyrqo::redirect("/login", 303))`. The visitor gets the same answer on both runtimes. Any other `Err` is a 500, and
its text is [for the log](/docs/rust-backend#errors-of-a-rust-function).

## Before the first request: `init`

`init` in the same file runs before the first request is answered: open a connection, warm a cache, check that a
service answers. It runs once in each process: the TypeScript server starts one per core
([`server.workers`](/docs/deployment#capacity)). Both runtimes run it.

```ts title="src/hooks.ts"
import type { Init } from 'fyrqo/server'

export const init: Init = async ({ env }) => {
  const answer = await fetch(`${env.SEARCH_URL}/health`)
  if (!answer.ok) throw new Error('search is down')
}
```

- `env` holds the variables of the server's process, and on Cloudflare the Worker's `env`: its vars, secrets and bindings.
- A request that arrives while `init` runs waits for it. On hosts that start per request (Workers, functions),
  the first request runs it, to its end when that visitor leaves. If the host ends that request on the way, one of
  those that wait runs `init` again.
- With `health()`, the readiness check (`/_fyrqo/ready`) answers 503 until `init` has finished, so an
  orchestrator sends no traffic before then. To be asked again later, whether the database still answers, export
  [`ready`](/docs/deployment#your-own-check-ready) too. See [Health, readiness and metrics](/docs/deployment#health-readiness-and-metrics).
- When `init` throws, the error is logged, readiness stays 503 and requests get a 503: an instance that could not
  start never serves half started. It then runs again after 1 second (`server.restartDelay`), 2, 4 and so on, up to 30,
  until it works. Write it so that it can run twice: close what you opened before you throw. On hosts that start per
  request, the next request runs it again.

## Notes

- **Prerendered pages and static files skip `handle`**: hosts serve them as files. `handle` runs once for each prerendered page at build time (with no cookies), never per visitor. Protect pages with a login by keeping them server-rendered.
- **Cached routes.** A route with `revalidate` tells CDNs to keep its answer, unless a `guard` or a `before` hook comes before it ([Behind a guard or a hook](/docs/rendering#behind-a-guard-or-a-hook)). `handle` runs for every request, so it doesn't count. A method's own `before` runs only when the copy is rendered. So refuse the visitors of a cached route in a `guard`.
- Keep it fast: it runs before every response. Load data in loaders, which run in parallel.
- There's one `hooks.ts` per app. To compose several steps, list them in `before` and `after`, or combine them with `sequence(a, b)`. In both, a hook sees the `locals` of those before it.
- Hooks get `ctx` as `HookRequestContext` (`fyrqo/server`): a `RequestContext` whose `route.id` is always set.
