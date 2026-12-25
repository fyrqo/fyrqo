---
title: Error handling
description: Error and not-found pages at any folder level, rendered inside your layouts, plus ErrorBoundary for components and a dev error overlay.
section: Data & server
order: 3
---

# Error handling

Fyrqo turns every failure into a proper page: the right status code, the error page closest to the route, and your layouts around it. Nothing ever renders as a blank screen or a raw stack trace in production.

## Error pages

Add `+error.tsx` to any folder under `src/routes`. It handles errors thrown by the pages and layouts in that folder and below:

```tsx
// src/routes/+error.tsx
import type { ErrorProps } from 'fyrqo'

export const head = ({ data }: { data: ErrorProps }) => ({ title: `Error ${data.status}` })

export default function ErrorPage({ status, message, stack, requestId }: ErrorProps) {
  return (
    <section>
      <h1>{status === 500 ? 'Something broke' : `Error ${status}`}</h1>
      <p>{message}</p>
      <p>Reference: {requestId}</p>
      {stack && <pre>{stack}</pre>}
    </section>
  )
}
```

`ErrorProps`:

| Prop | What it does |
| --- | --- |
| `status` | HTTP status, e.g. `404`, `403`, `500` |
| `message` | Safe to show. The text you passed to `error()`, or a generic message for crashes |
| `params`, `url` | The request's params and URL. At an address that does not exist, the params are those of the page's folder |
| `stack` | Stack of an unexpected error. **Dev server only** |
| `requestId` | The request's id (`ctx.requestId`): a visitor can quote it, and support finds the request in the logs |

## Reporting errors

`handleError` in `src/hooks.ts` hears of every unexpected error on the server: loaders, actions, endpoints, an `Err`
of a [Rust function](/docs/rust-backend#errors-of-a-rust-function), an endpoint's own stream that breaks half-way (`where: 'stream'`, once its status has gone out), rendering, streamed regions, [deferred data](/docs/streaming#errors) that no page showed, background regeneration, error
pages that fail themselves, the functions of a [channel](/docs/realtime) (`where: 'channel'`, with the `ctx` of the
request that opened the connection; on Cloudflare they run in a Durable Object, whose errors go to the log), and
[jobs](/docs/jobs#retries-and-dead-letters) that fail their last attempt (`where: 'job'`). Send them to Sentry or your own system:

```ts
// src/hooks.ts
import type { HandleError } from 'fyrqo/server'

export const handleError: HandleError = async ({ error, ctx, status, where }) => {
  const answer = await fetch('https://errors.example.com/report', {
    method: 'POST',
    body: JSON.stringify({
      requestId: ctx.requestId,
      // A job's context has no URL (`where: 'job'`): its `job` says which one failed.
      path: where === 'job' ? undefined : ctx.url.pathname,
      status,
      where,
      message: String(error),
    }),
  })
  if (!answer.ok) throw new Error(`the report was answered ${answer.status}`) // so that the log says it
}
```

**What it hears.**
- Not expected errors: an `error(404)` or a `redirect()` is an answer, not a failure.
- Not a client that went away. When a visitor disconnects mid-request, `ctx.request.signal` aborts, and the abort, or the `AbortError` of work made with that signal (an outbound `fetch`), is neither reported nor logged as an error, as Node's `http`, Fastify and Hono treat it. The answer, which nobody reads, is a 499. `fyrqo dev` prints one line: `[fyrqo] GET /path: the client disconnected`. Any other error the handler throws, even after its client left, is reported as usual. The same holds when the client leaves while a route's `timeout` races the handler (a 499, not the 504), and when it leaves while the first request waits for `onStart` on a host that starts on first request: the app then runs nothing for it.
- Not a request whose body never arrives whole, on the Rust server. When its visitor leaves while sending it, reading the body fails with an `AbortError`, a 499. When it takes longer than `server.limits.requestTimeout`, the answer is a `408`. A handler with a typed body does not run in either case.
- A promise that nobody awaits, as `void audit()`, or the second of two started calls when the first one fails too (`where: 'background'`). The server logs it and goes on. It names the request where the runtime still knows it: not on Bun below 1.5, and not for work that no request began (a timer of your own, a job). Such an error is in the log only. Give work that should outlive its answer to [`ctx.defer`](/docs/middleware#work-after-the-response): a server that stops waits for it too.
- An error that a timer throws, or an `error` event without a listener. Nobody can say what it left half done, so the server logs it, tells `handleError` where it knows the request (Bun and Node), finishes the requests it has and ends with exit code 1. With several workers the main process starts another one. On Deno the workers are threads and the main thread is one of them: such an error there ends the whole server. That server, and a server of one process, need somebody to start them again: a service manager, or the restart policy of their container.
- It can't change the answer. What it returns is ignored, and an error it throws is logged. So is one of its own work that nobody awaits, or that it defers.
- It runs in the background (`waitUntil`), so a slow reporter doesn't slow the page.

Of errors that nobody awaited or caught, a server tells a hundred in ten seconds at most. A line in the log says how many more there were.

**Listeners of your own.** When your app listens to `unhandledRejection` or `uncaughtException` of the process, as some error trackers do, its listener alone gets these errors. It decides whether the process goes on, and `handleError` does not hear of them. With `server.shutdown.signals: false` the process is your program's as well: without a listener such an error ends it, as the runtime does.

**When a visitor leaves.** On Bun, Node, Deno and the Rust server, a request that may change something runs to its end: a closed tab or a second click never stops it between two writes, and a retry with the same [`Idempotency-Key`](/docs/sessions#idempotency-keys) gets its answer. Pass `ctx.request.signal` to a `fetch` that should end when the visitor leaves. On the Rust server a request that only reads (`GET`, `HEAD` or `OPTIONS`, without an `Idempotency-Key`) stops with its connection, and so does one that still waits in [`server.queue`](/docs/config). To limit how long a handler runs, give its route a [`timeout`](/docs/routing#route-rules).

**`ctx.requestId`** names each request, everywhere `ctx` is. It's taken from the host when the server makes ids (`serve`'s
`requestId`), else a valid `X-Request-Id`, else the trace id of a W3C `traceparent`, else a new one. Log lines and
error pages carry it.

**Readable stacks without publishing your source.** `sourcemap: 'hidden'` in `fyrqo.config.ts` writes the browser
build's source maps to `dist/sourcemaps/`, out of what is served, and links none of them. Upload them to your error
reporter at deploy time. `sourcemap: true` puts them next to the files instead, where anyone can read them.

Both settings also write the map of the server file that runs. It leads to your own files and lines.

| Host | The map | A stack in the log |
| --- | --- | --- |
| Bun, Deno, Cloudflare Workers | next to the file: `dist/index.js.map`, `dist/deno/server.js.map`, `dist/cloudflare/worker/index.js.map` | Bun and Deno show your files and lines. For Workers, set `upload_source_maps` in your Wrangler config |
| Node | next to the file: `dist/node/index.js.map` | with `node --enable-source-maps dist/node/index.js` |
| Cloudflare Pages, Vercel, Netlify, AWS Lambda | `dist/sourcemaps/server/`, since these hosts get the whole folder of a function | upload the map to your error reporter |

A server of your own that imports `dist/server/app.js` has the map next to that file.

Production defaults to `sourcemap: false`. Lighthouse can report missing maps for large first-party
scripts with either `false` or `'hidden'`. This diagnostic is unscored. To let browser tools read
maps for one service, set `sourcemap: true` in its `defineService` options and deploy its adjacent
`.js.map` files with the scripts. With client navigation, this includes the hashed router beside its
chunks. The bundler writes its imports and map at the final URL. Remove any post-build script
that moves the router or rewrites those imports. Check each `sourceMappingURL` resolves to JSON. Public maps
can include original source text and paths. Enabling maps does not shrink a script. Use
[`--report files`](/docs/cli#build-reports) to trace a large chunk and its imports.

**On the Rust runtime,** `handleError` is compiled like the rest and gets the same `ctx`, its stores and session
included. `error` has a `message`, the text the log shows, and the `name` `Error`. `String(error)` is both, and there
is no `stack`.

## Not-found pages

`+404.tsx` works the same way, at any level. It's used for URLs that match no route, and for `notFound()` thrown from a loader:

```tsx title="src/routes/blog/[slug]/+page.tsx"
import type { PageProps } from 'fyrqo'
import { notFound, type RequestContext } from 'fyrqo/server'
import { getPost } from '../../../lib/posts.ts'

export async function loader({ params }: RequestContext<'/blog/[slug]'>) {
  const post = await getPost(params.slug)
  if (!post) throw notFound('No post with that name.')
  return post
}

export default ({ data }: PageProps<'/blog/[slug]'>) => <h1>{data.title}</h1>
```

For a URL that matches nothing, Fyrqo uses the deepest folder the URL falls under: `/docs/missing/page` gets `src/routes/docs/+404.tsx` if there is one, with the docs layout around it. Without a `+404`, the nearest `+error` renders with status 404. If the folder is not for everybody, its guards and hooks [run first](#what-a-refused-visitor-sees).

## How a page is chosen

1. The **nearest** `+error.tsx` (or `+404.tsx` for 404s) at or above the route's folder whose layouts [let the visitor in](#what-a-refused-visitor-sees).
2. It renders inside the layouts **above and beside it**, so your header and navigation stay.
3. If a layout itself fails, the error page renders on its own. If the error page fails too, a minimal HTML page is sent. You always get a response.

| Thrown | Status | Message shown |
| --- | --- | --- |
| `error(403, 'Members only')` | 403 | `Members only` |
| `notFound()` | 404 | `Not found` |
| `redirect('/login')` | 303 | (redirects) |
| `error(204)`, `error(205)`, `error(304)` | The same | None: an answer with this status has no body |
| `error(99, 'Too low')`: no answer can have a status below 200 or above 599 | 500 | As for any other exception |
| Any other exception | 500 | `Something went wrong` in production, the real message in dev |

`error()`, `notFound()` and `redirect()` answer the same when a loader, an action, a guard, a hook, an endpoint or a channel's `join` returns them.

Unexpected errors are logged on the server with the route id. Headers you set before the error (cookies, for example) are kept on the error response, and error pages are sent with `cache-control: no-store`.

What the server itself refuses is such an error too: a wrong method (405), a form from another site (403), a body over `bodyLimit` (413), a request past a rate limit (429). Two answers have no body, and no app is asked: 405 for the methods `TRACE`, `TRACK` and `CONNECT`, and 501 for a method in lowercase, such as `get`. Node ends a request with `TRACK` or an unknown method with a 400, and a connection that asks for `CONNECT` without an answer.

Requests that don't accept HTML (`fetch` calls, API clients) get JSON instead, an RFC 9457 problem (`application/problem+json`). `error(404, 'No such order')` is:

```json
{ "type": "about:blank", "title": "Not Found", "status": 404, "detail": "No such order", "message": "No such order" }
```

`message` repeats `detail`. The [typed client](/docs/openapi#typed-errors) has the text as its error's `message`. In an app with pages this JSON carries `Vary: Accept`, so a cache that keeps a 404 gives it to no browser.

### What a refused visitor sees

A layout with a `loader`, a `guard` or `before` hooks may show what is not for everybody. It is drawn around an error page, and its `loader` runs, only for a request that it and the layouts around it let in. Layouts with none of the three are drawn for everybody.

- **A guard or hook of a folder refuses,** with a 403 for example. The visitor gets the error page of a folder further out that lets them in, with the same status. A redirect is sent as it is.
- **An error after that.** Who was let in gets the folder's own error page, inside all its layouts.
- **An address that does not exist,** such as `/admin/nothing`. Who `admin` lets in gets the 404 page of `admin`. Everybody else gets the one above it, as at any address that does not exist. What a guard or hook answers, a redirect to `/login` for example, is not sent there. The headers and cookies it sets are.
- **Refused before any folder is asked:** by `handle`, a [plugin](/docs/plugins) or a `before` hook in `src/hooks.ts`. No layout with a `loader`, a `guard` or hooks is drawn.
- **No layout lets the visitor in.** Then the error page at the root renders on its own, without layouts.

**Each folder is asked for itself.** Its guards and `before` hooks run as they would for a page in that folder, those of `src/hooks.ts` too: `ctx.route.id` is the folder (`'/admin'`), and `ctx.params` has its params. So a request can run a guard more than once, each time for another folder. A guard or hook that refused the page itself is not asked again. What the hooks of a folder put on `ctx.locals` is gone if that folder does not let the visitor in.

**At an address that does not exist, the folder's [rules](/docs/routing#route-rules) come first,** as they do for a page: `rateLimit`, `bodyLimit` and `timeout`. So nobody can guess a password in a guard more often there than on a page. Past one of them no guard or hook runs. The answer stays a 404, without layouts that have a `loader`, a `guard` or hooks.

An error page further out is drawn with the `params` of its own folder: at the root, the `loader`s of its layouts get none. Who was let in gets the nearest error page, with all the `params` of the page they asked for.

Plugins run for routes only. So in an app that has plugins with a `derive`, a `before` or a Rust half, no layout with a `loader`, a `guard` or hooks is drawn at an address that does not exist. The [built-in plugins](/docs/plugins#built-in-plugins) have none of these.

**Private data in a layout needs a `guard`,** in the same file or in a layout above it. The `guard` of a page does not protect what the layouts around it load: they are drawn around its error page. And a layout that loads its data in a component, not in a `loader`, is drawn for everybody until it has a `guard`.

## ErrorBoundary

Catch errors from part of a page, so the rest keeps working:

```tsx
import { ErrorBoundary } from 'fyrqo'

<ErrorBoundary fallback={(error, reset) => (
  <p role="alert">
    Couldn't load the chart. <button onClick={reset}>Retry</button>
  </p>
)}>
  <SalesChart />
</ErrorBoundary>
```

It catches errors thrown while rendering, on the server and in the browser, and errors from reactive updates after an island is live. `reset()` renders the children again, once per call, whether they failed while rendering first or in an update later: a Retry button works even when nothing the children read has changed. `fallback` can also be plain JSX.

## Islands that fail

An island that leaves the document drops its pending interactions. If it returns later, a new
mount owns its events. A late result or error from the previous load is ignored. Moving the same
element within a turn keeps its mount.

Enable [island lifecycle events](/docs/islands#observe-an-island-before-it-mounts) to observe
loading and show a recovery message. The optional `error` state precedes the error event below.

If an island's code fails to download or throws while mounting, its server-rendered HTML **stays on the page**, links and forms inside it keep working natively, and a `fyrqo:island-error` event bubbles from the island:

```ts
addEventListener('fyrqo:island-error', (event) => {
  if (event instanceof CustomEvent) navigator.sendBeacon('/api/errors', String(event.detail))
})
```

## The dev overlay

`fyrqo dev` shows an overlay for build errors, uncaught errors, unhandled promise rejections and failed islands, with the message and stack. Press Esc to dismiss it; the page updates by itself once you save a fix. It's never included in production builds.
