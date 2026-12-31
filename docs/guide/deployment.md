---
title: Deployment
description: One web-standard handler, many hosts. Pick an adapter for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda or any static host.
section: Deploy
order: 1
---

# Deployment

For named apps on dedicated infrastructure see [resource controls and blue-green releases](/docs/blue-green).

A Fyrqo app compiles to one function, `(Request) => Promise<Response>`, plus a folder of static files. Adapters wrap that function for each host. They are part of `fyrqo`: import one from `fyrqo/adapters/<name>`, nothing else to install.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'

export default defineConfig({ adapter: cloudflareAdapter() })
```

| Adapter | Import | Output | Run / deploy |
| --- | --- | --- | --- |
| Bun *(default)* | `fyrqo/adapters/bun` | `dist/index.js` | `NODE_ENV=production bun dist/index.js` |
| Node | `fyrqo/adapters/node` | `dist/node/` | `node dist/node/index.js` |
| Deno | `fyrqo/adapters/deno` | `dist/deno/` | `deno run -A --unstable-net dist/deno/server.js` |
| Static | `fyrqo/adapters/static` | `dist/static/` | any static host. [S3 and GitHub Pages](#what-a-static-host-has-to-do) need a little more |
| Cloudflare | `fyrqo/adapters/cloudflare` | `dist/cloudflare/` | `wrangler deploy` ([Cloudflare](/docs/cloudflare)) |
| Vercel | `fyrqo/adapters/vercel` | `.vercel/output/` | `vercel deploy --prebuilt` |
| Netlify | `fyrqo/adapters/netlify` | `.netlify/functions-internal/` | `netlify deploy` |
| AWS Lambda | `fyrqo/adapters/aws-lambda` | `dist/lambda/` | the function behind a Function URL, API Gateway or a load balancer, and its files on S3 ([AWS Lambda](#aws-lambda)) |
| Rust *(Rust runtime)* | `fyrqo/adapters/rust` | `dist/server/app` + `Dockerfile` | `./dist/server/app --port 8080` |
| Tauri | `fyrqo/tauri` | `dist/tauri/` | `bunx @tauri-apps/cli build` ([Apps](/docs/apps)) |
| Browser extension | `fyrqo/extension` | `dist/extension/` | the zip of each browser, to its store ([Browser extensions](/docs/extension)) |

With `backend: { runtime: 'rust' }` the same app is compiled to native Rust, and with `runtime: 'duoryn'`, which takes no adapter, to a program in Duoryn: see [Runtimes](/docs/runtimes).

The Rust and Duoryn runtimes, browser extensions and the Cloudflare, Vercel, Netlify and AWS Lambda adapters are **experimental**: some rare cases still behave differently there, so try your app on the host before you rely on it ([how each host is tested](/docs/support#hosts)).

Deploy the whole output folder. It holds the npm packages the server uses: most are part of the server's file, and
[those with a native part or files of their own](/docs/containers#packages-with-files-of-their-own) are in
`node_modules` next to it. Workers and edge functions have no files, so such a package doesn't run there.

With several [services](/docs/services#deploying) each one has its own output folder, name and deploy command, on every host.

An API build containing only endpoints and no HTML error pages skips the browser router, islands and app CSS. Layout rules still apply. Files in `public/` are copied as usual.

## Build for another system

The build makes native code for the machine it runs on: the Rust server, the addon with your [Rust functions](/docs/rust-backend#calling-rust-from-ts) and the program with your [Duoryn functions](/docs/duoryn). For a server on another system, name it beside `runtime`, or with `--system`, which wins:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ backend: { system: 'linux-arm64' } })
```

The names are `linux-x64`, `linux-arm64`, `macos-x64`, `macos-arm64`, `windows-x64` and `windows-arm64`. `linux-x64-musl` and `linux-arm64-musl` are Linux with musl as its C library, such as Alpine; the plain names have glibc, such as Debian. With [several services](/docs/services), each can have its own `system`.

- **Rust code** needs what cargo needs for that system on your machine: the target (`rustup target add aarch64-unknown-linux-gnu`), a linker and a C compiler. Fyrqo installs none of them. Without them the build stops and says so. The simple way is to build in the container image, on the system that it is for.
- **Duoryn functions** become WebAssembly where Duoryn has no program for the system.
- **npm packages with a native part** are those of the machine that builds. Build on the system of the server when you have some.
- `fyrqo preview` can't start such a build.
- **Pages with `prerender`** are made by the server, and a Rust server for another system can't run here. The build names them, and the server makes each one when it is asked for. A sitemap (`app.site`) and preview images (`og`) are made of finished pages: an app that has them stops the build. With the TypeScript runtime the pages are made as always, except those that call a Rust function, which stop the build.

**Bun on the host.** The build needs Bun 1.4.5 or newer. A host that builds from your repository brings a version of its own, which may be older: [Cloudflare's](/docs/cloudflare#workers-builds) is. The first line of the build says so then.

Cloudflare, Vercel and static hosting have no system to choose. Netlify runs `linux-x64`.

## Environment variables

Set the server's variables on the host: they win over any `.env` file. Public variables (`FYRQO_PUBLIC_…`) are written into the code by `fyrqo build`, so changing them needs a new build. The variables that your list of `plugins` reads must be set for the build and for the server: [the server makes the list again](/docs/plugins#the-list-on-the-server).

If you keep values in `.env` files on the server, it depends on how the server is started:

| Started with | `.env` files it reads |
| --- | --- |
| `fyrqo start`, `fyrqo preview` | The app's, for `production`, [as `fyrqo build` does](/docs/server-and-browser-code#env-files) |
| `bun dist/index.js` | Those of the folder it is started in, picked by `NODE_ENV`. Set `NODE_ENV=production`: without it Bun reads `.env.development`, and the server warns when there is one |
| `node dist/node/index.js` | None. Name them, the last one wins: `node --env-file=.env --env-file=.env.production dist/node/index.js` |
| `deno run -A dist/deno/server.js` | None. Name them, the last one wins: `deno run -A --env-file=.env --env-file=.env.production dist/deno/server.js` |
| `./dist/server/app` (Rust) | None |

## Static

```ts
import { staticAdapter } from 'fyrqo/adapters/static'
import { defineConfig } from 'fyrqo/config'
export default defineConfig({ adapter: staticAdapter() })
```

Every page and static `GET` endpoint is prerendered. Dynamic routes name their params:

```tsx title="src/routes/blog/[slug]/+page.tsx"
import type { PageProps } from 'fyrqo'
import { posts } from '../../../lib/posts.ts'

export const prerender = { entries: () => posts.map((p) => ({ slug: p.slug })) }

export default function Post({ params }: PageProps<'/blog/[slug]'>) {
  return <h1>{posts.find((p) => p.slug === params.slug)?.title}</h1>
}
```

A static host has no server, so `revalidate` can't refresh anything there: the build warns, naming the route, and the file stays as built until the next build.

What a static host can't serve, the build lists at the end, with why: a dynamic route without
`prerender = { entries }`, an endpoint's `POST`, `PUT`, `PATCH`, `DELETE` and `OPTIONS`, and a page's `action`.
They answer 404 there; a server adapter serves them.

`/about` is written to `about.html`, along with a `404.html` and a `_headers` file. **This site is deployed this way.**
The one `404.html` answers for every address, so a `head` function sees `/404` as its `url` there. Leave out a canonical
link on such a page. It is made from the `+404.tsx` of the deepest folder that holds every page: `src/routes/+404.tsx`, or
`src/routes/admin/+404.tsx` in an app whose pages are all under `/admin`.

A file has the decoded name of its address, because a file server decodes an address before it looks for the file:
`/%C3%BCber-uns` is `über-uns.html`, `/tags/a%20b` is `tags/a b.html`. A character that Windows or a host refuses in
a file name (`" # * : < > ? \ |`), an escaped `/` or `.` and a space at the end of a name keep their escape:
`/tags/a%3Ab` is `tags/a%3Ab.html`. Fyrqo's own servers find that file, but most static hosts don't, so the static
build lists such addresses. Choose other params for them, or use a server adapter.

Each URL needs a file of its own: when two inputs would write the same one (`/` and `/index` both write `index.html`, a `/404` route clashes with the generated `404.html`, a route with a file in `public/`), the build stops and lists every clash with both owners.

A second app of the project can share the address: `services: { admin: { into: 'web' } }` puts its build into that of
`web`, with its own security headers and 404 page. See [two static apps under one address](/docs/services#two-static-apps-under-one-address).

To change the publish folder, use `staticAdapter({ dir: 'site/export' })`. Both `fyrqo build` and
`fyrqo preview` use `site/export` inside `outDir`. Keep it separate from `server`, `client`, `security`
and `sourcemaps`. The preview reports a missing static build if that folder is absent. It serves
compressed files by default and tries the next available port unless you pass `--strict-port`.

The `_headers` file holds long-lived caching for the hashed build files, then the `security` and `headers` rules of
your config: see [Headers & security](/docs/security). A `_headers` file of your own in `public/` is kept, after
them, and each path is in the file once.

A `_redirects` file in `public/` is copied as it is, for Netlify and Cloudflare Pages. The build warns about a rule whose
target it has no file for, and about one for the address of a page: Cloudflare Pages follows that rule and never shows
the page, Netlify shows the page and never follows the rule.

### What a static host has to do

A host needs three things for an export to work as the app does. Netlify and Cloudflare Pages have them all.

| Host | Finds `/about` in `about.html` | Sends the headers in `_headers` | Sends `404.html` for a missing page |
| --- | --- | --- | --- |
| Netlify, Cloudflare Pages | yes | yes | yes |
| GitHub Pages | yes | no | yes |
| S3 website hosting | no | no | when you name it as the error document |

- **S3** looks for a file with exactly the name in the address, or for a folder's `index.html`. Set
  `app: { trailingSlash: 'always' }`: the page is then `about/index.html` at `/about/`, which every host finds. With
  CloudFront in front, use the bucket's *website* address as the origin, since only that one looks into folders.
- **Headers.** Without `_headers`, the rules of `security` and `headers` do nothing, and browsers ask for the build's files
  again and again. Set both at the CDN in front of S3: a long `Cache-Control` for `/_fyrqo/*`, and your security headers.
  GitHub Pages has no place for them.
- **GitHub Pages** leaves out every folder that begins with `_`, unless there is a file `.nojekyll`. The build writes it.
  The site's links start at `/`, so it needs a domain of its own, or a repository named `<you>.github.io`.

## Cloudflare

Wrangler and the Workers types are your app's dev dependencies, not Fyrqo's:

```bash
bun add -d wrangler @cloudflare/workers-types
fyrqo add cloudflare            # the same install, plus a wrangler.jsonc and the adapter in fyrqo.config.ts
fyrqo build && wrangler deploy
```

Workers with static assets is the default target, on either runtime. You keep your own `wrangler.jsonc` with your bindings; Fyrqo writes the deploy config from it, types `ctx.platform.env`, runs the bindings locally in `fyrqo dev`, and puts channels on Durable Objects, `ctx.files` on R2 and the response cache in KV. Queues, crons and Durable Objects go in `src/worker.ts` (or the Rust crate). Everything is on [Cloudflare](/docs/cloudflare), including Pages and migrating from older builds.

## Vercel

Writes the [Build Output API v3](https://vercel.com/docs/build-output-api/v3) to `.vercel/output`. Rendering runs as an Edge Function, and static files come from Vercel's CDN with the same response headers: `security`, `headers` and `server.static` become routes in `config.json`. A Vercel route can set a header and can't take one away, so a `null` in `headers` is written into the routes before it: the rule that sets the header leaves out the paths where a later rule removes it, and a static file ends up with the headers the function's responses have. One removal can't be written that way: of a header Vercel adds to static files itself (`Cache-Control`, `ETag`, `Last-Modified`, `Accept-Ranges`, `Age`, `Content-Disposition`, `Access-Control-Allow-Origin`), on a path that has a static file or a prerendered page. The build stops and names the rule and the files; set the header to the value you want there, or narrow the rule to URLs the function answers. Choose regions with `vercelAdapter({ regions: ['fra1'] })`. The schedules of [jobs](/docs/jobs#serverless-hosts) become Vercel crons calling `/_fyrqo/jobs/cron` (set `CRON_SECRET`). With `images.loader: 'vercel'`, with `images.remote`, or when a single image names the loader, it also configures Vercel's image optimization for [`<Image>`](/docs/images) with a string `src`: the widths and quality Fyrqo asks for, and `images.remote` as `remotePatterns`.

### Node's modules on Vercel

Vercel's Edge runtime has five of Node's modules: `assert`, `async_hooks`, `buffer`, `events` and `util`. The build adds
the small ones that need no system to the function: `constants`, `os`, `path`, `punycode`, `querystring`,
`string_decoder`, `timers`, `tty` and `url`. An import of any other one stops the build, with the files that lead to it:

```
✖ Vercel's Edge runtime does not have node:crypto, but the server code imports it:
    src/routes/hash/+server.ts → src/lib/sign.ts → node:crypto
```

Use a Web API instead (`crypto.subtle`, `crypto.randomUUID()`, `fetch`, `ReadableStream`), or a package made for the edge.
Pages with `prerender` are rendered on the build machine, which has all of them. Load the module there where you use it:
`await import('node:fs/promises')`.

The build only warns about a module that is loaded with `import()`, or that a package gets with `require()`: that code
may never run. When a request does run it, it fails. `fyrqo dev` runs on Bun, which has all of Node's modules, so run
`fyrqo build` after you add a package.

### Vercel incremental static regeneration

For public pages with no per-visitor content, choose fixed paths and their regeneration intervals in seconds.

```ts title="fyrqo.config.ts"
import { vercelAdapter } from 'fyrqo/adapters/vercel'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  adapter: vercelAdapter({
    isr: { origin: 'https://www.example.org', pages: { '/': 300, '/news': 60 } },
  }),
})
```

This writes [Vercel prerender functions](https://vercel.com/docs/build-output-api/primitives#prerender-functions)
for these paths. They use the Node launcher, a canonical HTTPS origin, and a cache key independent
of cookies and query strings. When the page's [`revalidate`](/docs/rendering#which-parameters-count-query) has `query`, the parameters it names
make a copy of their own. The first request fills the cache. Other routes keep the Edge handler. Set `isr.runtime` to a supported Vercel Node runtime to override `nodejs22.x`.
Use simple segment names containing letters, digits, hyphens or underscores. The build rejects
dynamic routes, actions, endpoints, prerendered files and the reserved paths `/index` and `/render`.

With [languages in the path](/docs/i18n), `/news` stands for `/es/news` and `/es/noticias` too: each has a copy of its own.
The copy of `/` is the same for every reader, so it sends nobody to another language. An address with other letters is
rendered for each request, and the build names it. With `i18n.routing` `domain`, `query`
or `none`, one path has several languages, so the build stops: use [`revalidate`](/docs/rendering) there.

A normal page needs nothing for this: Vercel stores it for its interval, and browsers ask again each time. A page that is not
for everybody is refused: one with `Cache-Control: private` or `no-store`, one that sets a cookie, one that is not HTML or
does not answer 200. The function then answers 503 and logs the path with the reason, and Vercel keeps the last good copy
when it has one. Keep authenticated or personalized pages on the regular handler.

The function asks for the page as a guest. A page with `revalidate` that a guard or a hook lets a guest see is stored as a
public one, whatever its `private` header says to other caches.

## Netlify

Writes a Netlify Functions v2 function and prints the `publish` directory to put in `netlify.toml`. The schedules of [jobs](/docs/jobs) become scheduled functions. With `images.loader: 'netlify'`, string sources of [`<Image>`](/docs/images) go through the Netlify Image CDN. For `images.remote` the build prints the `[images] remote_images` that belong in `netlify.toml`.

## AWS Lambda

Writes the function to `dist/lambda/index.mjs` and the static files to `dist/lambda/client`. The function answers pages
and endpoints. It has no files: without the second part, a page comes without styles, pictures and islands.

1. Upload what is in `dist/lambda/client` to an S3 bucket.
2. Zip the rest of `dist/lambda` (`index.mjs`, and `node_modules` if there is one) and give the function a Function URL.
3. Put a CloudFront distribution in front, with both as its origins. `/_fyrqo/*` (or your `assetsPrefix`) and the paths of
   your files in `public/` go to the bucket. All other paths go to the function: allow every method there, and choose the
   managed policies `CachingDisabled` and `AllViewerExceptHostHeader`.
4. Tell the app about CloudFront:

```ts title="fyrqo.config.ts"
import { awsLambdaAdapter } from 'fyrqo/adapters/aws-lambda'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  adapter: awsLambdaAdapter(),
  // One proxy in front of AWS's own address: limits count each visitor, not CloudFront.
  server: { trustProxy: 1 },
  // The function sees its own host name, so the forms of the site come from another one.
  app: { trustedOrigins: ['https://www.example.com'] },
})
```

`server.trustProxy` counts the proxies in front of the Function URL, the gateway or the load balancer. Without it, the
visitor is whoever asked that one. Whoever finds out the function's own address can go around CloudFront and write any
visitor's address: let CloudFront add a header with a secret, and refuse requests without it in `src/hooks.ts`.

The function has two handlers:

| Handler | Use it for | The answer |
| --- | --- | --- |
| `index.handler` | A Function URL in its default mode, API Gateway (an HTTP API, or a REST API), a load balancer | Goes out whole, after the work that follows it |
| `index.stream` | A Function URL with the invoke mode `RESPONSE_STREAM` | Goes out as the page renders, before the work that follows it |

- **A REST API** needs the binary media type `*/*`. Without it, pictures and compressed answers arrive as text.
- **A load balancer** keeps only the last of several values with one name. Turn on *multi value headers* in its target
  group to get them all. Leave its setting for `X-Forwarded-For` on *append*, the default: the visitor's address comes
  from there. It takes answers of up to 1 MB from a function.
- **The stage of an HTTP API** is taken off the path. The links of the site do not have it: use the stage `$default`, or
  a domain of your own.

Lambda stops the process when the function ends, so the function ends only when the work after the answer is done:
`ctx.defer`, `background()` hooks, the [jobs](/docs/jobs#where-jobs-run) a request sends, the refresh of a page with
`revalidate`. With `index.handler` the visitor waits for that work, with `index.stream` nobody does.

The work has to fit in the function's timeout (3 seconds on Lambda, unless you raise it). Half a second before the timeout
the function stops waiting: the visitor still gets the answer, and the log says that work was left.

## Your own host

The server entry exports `handler`, which takes a `Request` and what the host knows, and gives a `Response`. Your host
sends the files of `dist/client` itself:

```ts title="server.ts"
import { handler } from './dist/server/entry.js'

const { url } = Bun.serve({
  async fetch(request, server) {
    const file = Bun.file(`dist/client${new URL(request.url).pathname}`)
    if (await file.exists()) return new Response(file)
    return handler(request, {
      env: process.env, // `ctx.platform.env`
      clientAddress: server.requestIP(request)?.address, // rate limits and audit events use it
      waitUntil: (work: Promise<unknown>) => void work.catch(console.error), // the work after the answer
    })
  },
})
console.log(`listening on ${url}`)
```

A built server also runs the app's [jobs and schedules](/docs/jobs#where-jobs-run); `--jobs off` and `--jobs only` split them from HTTP.

### Capacity

A built server uses every core it may use (`server.workers: 'auto'`, which follows a container's CPU limit) and
keeps part of the machine free, so a peak slows answers down instead of freezing the host:

| Option | Default | What it does |
| --- | --- | --- |
| `server.workers` | `'auto'` | How many run requests in parallel. Rust: worker threads. TypeScript: processes sharing the port (one supervises them, starts another when one dies, and stops them together on `SIGTERM`/`SIGINT`). Duoryn: the processes with the app's JavaScript, a single one when no route is left to it. `--workers` or `FYRQO_WORKERS` set it at deploy time |
| `server.reserve` | `0.1` | The part of the CPU and of the memory that stays free for what already runs: `0.1` is a limit of 90%, `0.05` of 95%, and `0` (100%) turns it off. `--usage=95%` or `--usage=full` set it at the start, without a new build |
| `server.queue` | `1024` | Requests that may wait while the server is at its limit. Without your own number it grows to as many as have their turn within `queueTime` |
| `server.queueTime` | `5000` | Milliseconds that a request waits at most |
| `server.limits.requests` | `0` | Requests that run at once; more wait in the queue. `0`: [no limit](#a-limit-of-your-own) |
| `server.limits.connections` | `0` | Connections open at once, on Node and the Rust server. `0`: [no limit](#a-limit-of-your-own) |
| `server.reserveInterval` | `1000` | Milliseconds between two looks at the CPU and the memory. Near the limit it looks four times as often |
| `server.retryAfter` | `1` | `Retry-After` seconds of the `503` of a server at its limit |
| `server.restartDelay` | `1000` | TypeScript and Duoryn: milliseconds before a process that died is started again. All runtimes: the pause before a failed [`init`](/docs/middleware#before-the-first-request-init) is tried again, then twice as long each time, up to 30 seconds |

**Sizing.** One machine, nothing else on it: keep `'auto'`. Several servers or other services on one machine: give
each a count (`--workers 2`), or a container CPU limit. Processes need memory each (the app is loaded once in every
TypeScript worker); threads on Rust don't. Bun spreads a shared port over processes on Linux only, and Deno serves
on more threads on Linux only: elsewhere `'auto'` is 1, and a larger number prints why and runs 1. Deno shares a port
between threads only when it is started with `--unstable-net`: without it one thread serves, and the start says so.
On Linux use Node 23.1 or later: each process then takes new connections from several sockets of its own. With an older
one, new visitors of a busy server wait longer for their first answer.
`fyrqo preview` on the TypeScript runtime runs one; port `0` (a free port) runs one.

**Deno's notice about `request.signal`.** Deno prints "request.signal aborts on successful responses (legacy behavior)" once
per thread when something listens for a visitor who leaves: your code, or the server for those who wait in its queue.
Start it with `--unstable-no-legacy-abort` as well: then the signal aborts only for a visitor who has left, as on every
other host, and nothing is printed.

**SSE channels** require each POST to reach the worker holding the stream. A built TypeScript
server with SSE channels uses one process on `'auto'`. Explicit counts still apply. For multiple
workers use [WebSocket-only channels or sticky upstreams](/docs/realtime).

**The reserve.** One look in the background measures how full the machine is, whoever fills it: the processors that the
server may use, and the memory. In a container its own limits count too, and the fuller of the two decides. From 90% on
(`1 - reserve`):

- **What runs goes on.** No request, stream or WebSocket is stopped or slowed down. The last 10% are for them.
- **New requests wait** in the queue, for `server.queueTime` at most. The queue moves as soon as there is room.
- **Then they get a `503`** with `Retry-After`, as they do at once when the queue is full.
- **Health, readiness, metrics and profile** endpoints answer at once, so an orchestrator still sees a live server.

Below the limit nothing waits: the check is a comparison or two. No thread sleeps for the reserve.

*Quick requests* are over before a second one could be counted, so a limit on how many run does not hold them. A
TypeScript worker starts them for a part of each ten milliseconds, and those that come in the rest wait for the next
ones. A Rust server works out what one costs, and lets as many start in each millisecond or two as there is time for.
For requests that take longer there is a limit on how many run at once, which follows the measurement.

*Long calculations* hold up nobody on a Rust server and on one in Duoryn. A route that usually keeps a processor for more
than a millisecond leaves the threads of the short requests, and only as many run at once as there are processors for, one
of each route always. On four processors a Rust server gave 76,000 small answers a second beside 4, 16 or 64 connections
that asked for a calculation of 100 ms all the time, the slowest 1% of them after 2.5 ms.

On Bun, Node and Deno a process has one thread for all of its requests. A server with more than one worker finds the
routes that keep that thread for ten milliseconds or more, and answers them in processes beside the workers (threads on
Deno), as many as there are workers at most. Nothing changes for the app or its visitors: the same address, headers,
cookies, body and request id arrive, and the worker writes the log line. Such a process

- starts when a route needs it, and ends when none has for five minutes. Meanwhile it has the memory of one more worker;
- has a lower priority on Bun and Node, so that small answers come first;
- keeps its own copy of what the app holds in memory, as each worker does. An app with channels, event streams kept by
  `realtime()` or jobs in the server is therefore left as it is, and so is one with `server.reserve: 0`;
- may be ended by the system. A `GET` is then answered by the worker. A `POST` gets a `503`, as nobody knows how far it
  came.

Small answers a second with four workers on four processors, and after how long the slowest 1% of them came, while other
connections asked for a calculation of 100 ms all the time (one run each, on a virtual machine):

| Connections with calculations | Bun | Node | Deno |
| --- | --- | --- | --- |
| None | 118,000, 2.7 ms | 43,400, 4.7 ms | 67,700, 3.7 ms |
| 16 | 93,800, 4.1 ms | 32,600, 6.6 ms | 46,300, 4.4 ms |
| 64 | 76,300, 4.6 ms | 27,900, 6.4 ms | 62,000, 4.2 ms |
| 64, with `server.aside: false` | 41, 2.1 s | 40, 2.3 s | 41, 2.3 s |

The server gave about 37 calculations a second beside 64 connections, with and without these processes. It takes a second or two to find
such a route, and in that time the others wait as before.

Behind a server in [Duoryn](/docs/duoryn) this holds for the routes that stay JavaScript. Beside 16 connections with such
calculations in JavaScript it gave 19,300 small JavaScript answers a second (30,600 beside none), and 150,000 compiled ones.
Beside a [Rust](/docs/rust-backend) server it holds for these and for single functions: with 16 connections that asked
for 75 ms it gave 20,800 small JavaScript answers a second (66,300 beside none), and 68,800 compiled ones.

`server.aside: false` turns it off. With a single worker, and for a calculation that has to be fast itself, put the work
into a function in [Rust](/docs/rust-backend) or [Duoryn](/docs/duoryn), or into a [background job](/docs/jobs).

*Other programs.* What they use leaves less for the server, down to half of its part: with a reserve of 0.1 it keeps 45%
of the processors, however much the others want. It would not help the machine to give up more, as they would take that
too. Programs with a lower priority (`nice`) don't count.

*Memory.* Files that the system only keeps in the memory don't count as used. The fuller it is, the fewer requests run
at once, down to one for each worker. When it is full and stays so whatever the server does, more run again, until half
of the reserve is gone. The log says once that the memory passed the limit. On macOS the memory is not looked at, and the
Rust server knows what other programs use on Linux only.

*What it costs.* Holding back a server that could use everything takes 10% of the processors away from it, and some more
for the waiting itself. Measured with 64 connections on four processors against `reserve: 0`, small JSON came 17% less
often on Rust, 18% on Node and Deno, 23% on Duoryn and 24% on Bun. Answers with 50 rows, which take longer, came 6%
(Duoryn) to 15% (Bun) less often. A server that is not at its limit loses nothing.

On a machine with more cores than workers the process never comes near 90%, however busy a worker is. So the server
measures its workers too. When they answer nobody for more than a tenth of a second, because they have too much to do
or because other programs use the same cores, requests wait in the same queue and start one after the other (on Rust one for each worker). A health check, or an answer of the
database that has come meanwhile, goes before the next one. A TypeScript worker starts several in a row when they are
quick. When that is not enough, fewer requests run at once.

**Its 503.** When the queue is full, or a request has waited for too long, it gets `503` with `Retry-After: 1` (`server.retryAfter`) and
`Service Unavailable` as [JSON](/docs/error-handling), counted in `fyrqo_requests_total{status="503"}`. It means this
server is at its limit: add instances or cores, or find what made requests slower. A `503` with `Retry-After: 5` is
something else: the app's `init` failed, and is tried again (the server's log says why, once for each try).

#### A limit of your own

The reserve looks at the CPU and the memory. When something else runs out first, such as the connections of the
database, say how much may happen at once:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  server: { limits: { requests: 50, connections: 5000 }, queue: 200 },
})
```

**`limits.requests`** holds beside the reserve, on every server. One more waits in `server.queue`, and past that it gets
the same `503` with `Retry-After`. Health, readiness, metrics and profile endpoints answer at once. A visitor who leaves
while waiting makes room for the next within some milliseconds, and nothing runs for them. (Deno and the Rust server learn that a visitor has
left in the middle of an upload only when your code reads it: that request keeps its place in the queue, and runs.) At a
stop those who wait still get their turn. When none has come by the end of `server.shutdown.timeout`, they get the
`503`, so that another instance can answer.

**`limits.connections`** counts connections on Node and the Rust server, those over HTTP/2 and HTTP/3 too. When one more
comes, the one that has been idle for the longest is closed. When none is idle, the new one gets the `503` to its first
request and is closed, but a health check on it has its answer. Up to 64 more are open for that short time. The admin port
is not counted.

| What goes on | Holds a place of `requests` | Is idle for `connections` |
| --- | --- | --- |
| Your code works on the answer | yes | no |
| An upload that your code waits for | yes, until it has arrived | no |
| A streamed page or a download, once its answer has begun | no | no, until its last byte is out |
| An event stream (SSE) | no | no, until it ends |
| A WebSocket | no, once it is open | no, until it ends |
| A connection between two requests | no | yes |
| A new connection, before its first request | no | after one second |

- **Each TypeScript worker counts its own.** With 4 workers `requests: 50` is up to 200 on the machine. The Rust server
  is one process, and its threads share one limit.
- **A slow upload holds its place** until it is whole, or `limits.requestTimeout` (60 seconds) ends it. Who opens as
  many of them as you allow requests keeps the others waiting. Put a proxy in front that takes in an upload before it
  passes it on (nginx does, unless `proxy_request_buffering` is off), or set a shorter `requestTimeout`.
- **A slow reader holds no place of `requests`**, or a few of them would shut everybody else out. So the limit does not
  count what a streamed page still loads after its answer has begun.
- **An app that calls its own address** needs a second place for that call. With a small limit all places may wait for
  such calls, until their timeout.
- **WebSockets and event streams use up `connections`** and never make room. Set the limit above the number you expect.
- **Bun and Deno do not tell a server of its connections**, so `limits.connections` does nothing there and the server says
  so at its start. Limit them at the proxy in front, or run on Node. `limits.requests` holds there.
- On Cloudflare, Vercel, Netlify and AWS Lambda the platform decides, and neither does anything.

**What each TypeScript worker keeps alone.** With the default drivers this lives in the memory of one process, and the
next request can reach another one:

| What | With several workers | To share it |
| --- | --- | --- |
| [Idempotency keys](/docs/sessions#idempotency-keys) | a retry can run the order a second time | `data.kv: { driver: 'sqlite', path: 'state.db' }` |
| Webhook deliveries already seen by [`verifyWebhook()`](/docs/openapi#receiving) | a copy passes at another worker | the same, and `store: ctx.kv` in the call |
| Rate limit counts | a client gets the limit once per worker | the same `data.kv` |
| Sessions with `store: 'kv'` | the visitor is signed out at another worker | the same `data.kv` (cookie sessions need nothing) |
| `ctx.kv`'s memory driver | each worker has its own values | the same `data.kv` |
| [Realtime channels](/docs/realtime#across-instances) | a message stays in its worker | `drivers.pubsub` in `src/hooks.ts` |
| The memory job queue | jobs wait, and schedules run, in every worker | `jobs: { driver: 'database' }` |

The workers tell each other the rest: [`revalidatePath()` and `revalidateTag()`](/docs/rendering#refresh-on-demand) drop
the copies of all workers, an [`app` store](/docs/state-management#across-server-instances) is the same in all, and a
scrape of the [metrics](#health-readiness-and-metrics) has the counts of all.

When it starts more than one worker, the server names what your app uses of the table, and starts. Share them, or set
`server.workers: 1`. Cloudflare, Vercel, Netlify and AWS Lambda start more instances by themselves: the options
do nothing there, and the build says so when one is set.

For shared SQLite state point each process at the same writable local file. The default `:memory:` database stays
private. A write waits up to five seconds for the other writers. SQLite keeps
[two more files](/docs/storage#the-files-of-a-sqlite-database) beside a database that Fyrqo made, so a plain copy is
no backup.

The managed adapters pass the visitor's address: AWS's event has it, Netlify's context, and a header that Vercel writes.
Requests without an address share one [IP limit](/docs/sessions#rate-limits), and the log says so.

### Slow and silent clients

A client that keeps the server waiting too long loses its connection:

- **Between two requests** a connection may be silent for `server.limits.keepAliveTimeout`, over HTTP/2 as well. That is
  5 seconds, or 75 where [`limits.connections`](#a-limit-of-your-own) holds.
- **In the middle of a request** it has `headersTimeout` (30 seconds) and `requestTimeout` (60 seconds). Raise the
  second one for long uploads over slow lines. On Node and in Rust it counts from the start of the request, so read a
  large body before you do other slow work.
- **In the middle of an answer** it has `requestTimeout` as well: a client that takes nothing for that long loses its
  connection, and over HTTP/2 and HTTP/3 only that answer. A slow client keeps it. A download that somebody pauses for
  longer goes on later where the answer has ranges: static files do, and files of your own with
  [`file()`](/docs/openapi#download-ranges). Others start again.
- **While your code works or a stream has nothing to send** nothing is closed, however long it takes.

The [config reference](/docs/config) says how Bun and Deno count each limit.

Every connection is an open file for the system, and a process may have only so many. The server uses all that its system
lets it: `LimitNOFILE` in a systemd unit, `ulimit -Hn` in a shell. When they are used up, new visitors wait until others
leave. The Rust server says so in the log.

nginx keeps up to 1 GB of an answer for a slow visitor. Then it reads nothing until the visitor has taken that. If your
app sends larger files through nginx, set `proxy_max_temp_file_size 0;` there.

A proxy or load balancer in front keeps its connections open too, mostly for 60 seconds. It may
then send a request just when the server closes the connection, and the visitor gets a 502. So `keepAliveTimeout` has to be
longer than the proxy's time. With `limits.connections` on Node and the Rust server it is, at 75 seconds: there an idle
connection makes room when others need it. Without that limit, and on Bun, set `keepAliveTimeout: 75` yourself. A Bun
server closes an idle connection up to 4 seconds later than you say. A client that sends nothing at all, or only half of
its headers, is closed after `headersTimeout`: after 30 seconds in Rust, and after up to 60 on Node, which looks every
30 seconds.

An answer may go out before the request's body has arrived: a 401, or a 404. The server drops the rest of the body and
the connection takes the next request. On Node, more than 10 MiB that nobody reads end the connection after the answer;
over HTTP/2 they end the request's own stream.

### Forwarded request headers

Behind a proxy the server sees the proxy's address, and plain HTTP where the browser has HTTPS. The proxy tells the
rest in headers, and `server.trustProxy` is the number of proxies whose headers count:

```ts
export default defineConfig({ server: { trustProxy: 1 } })
```

| In front of the app | `trustProxy` |
| --- | --- |
| nginx, Caddy, Traefik or an ingress controller | `1` |
| AWS Application Load Balancer | `1` |
| Cloudflare's proxy | `1` |
| Google Cloud's Application Load Balancer, which adds its own address too | `2` |
| Cloudflare, and nginx behind it | `2` |

Each proxy adds the address it was asked from to the end of `X-Forwarded-For`, after what the visitor sent. So the
server counts from the end. nginx sends nothing by itself and needs these lines:

```text
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

- **Without `trustProxy`**, the headers are ignored. [Rate limits](/docs/sessions#rate-limits) then count all visitors as
  one, `ctx.url` says `http:`, and older browsers' [forms](/docs/security#cross-site-form-posts) are refused. The log says
  so when a page comes from HTTPS.
- **On a host that visitors reach directly**, leave it off. Behind a proxy, let nobody else reach the server: whoever does
  can write these headers.
- **`trustProxy: true`** takes the first address in the header. A visitor can write that one, and get past every rate
  limit, unless the proxy replaces the header (nginx with `X-Forwarded-For $remote_addr`). `fyrqo build` warns of it.
- **The site's host** is the request's `Host`. Few proxies change it, such as Apache without `ProxyPreserveHost` or Azure
  Front Door. They send the visitor's in `X-Forwarded-Host`: take it with `server.forwardedHost: true`. Most others
  pass that header on as a visitor sent it, and links made from `ctx.url` would then lead to a host of their choice.
- **`Forwarded`** (RFC 7239) instead of `X-Forwarded-*`: `server.forwardedHeaders: 'forwarded'`. The server reads one of
  the two families and ignores the other. The TCP PROXY protocol has its [own setting](#behind-a-tcp-load-balancer-the-proxy-protocol).

When the entry of your first proxy is no IP address (`unknown`, a name, nothing), the request has no client address:
`ctx.platform.clientAddress` is `undefined`, and [IP rate limits](/docs/sessions#rate-limits) count such requests
together and warn. The server never puts the proxy's own address in its place. A request without the header did not
come through the proxy, such as a check on the machine itself, and has the address of its connection.

A visitor who resets the connection before the server looks at the request has no address any more on Bun, Node and
Deno. Nothing of the app runs for such a request, and the access log has it with the status 499. Bun takes about as long
for an address as for a small answer, so there the server asks for it when something needs it: a log, a proxy that you
trust, a rate limit, an audit event, your own code, any method other than GET and HEAD, and an answer that is not ready at
once. A GET that needs none of these runs although its visitor has left, and nobody gets the answer.

### Where it listens

By default the server listens on `server.port` and `server.host` (`3000` on `0.0.0.0`). `server.listen` names the
addresses instead, as many as you need:

```ts
// fyrqo.config.ts
export default defineConfig({
  server: { listen: ['0.0.0.0:3000', '[::]:3000', 'unix:/run/app/app.sock'] },
})
```

An address is `host:port`, `[ipv6]:port` or `unix:/path`. IPv4 and IPv6 on the same port both open: the IPv6 socket
then takes IPv6 alone. A Unix socket's file left by a server that did not stop cleanly is replaced, and the file
goes when the server stops. An address the server can't open (taken, not an address of this machine, a Unix socket
on Windows) stops the start, naming it. That holds with any number of [workers](#capacity), and for a Unix socket
that another server still answers on. For a release without a gap, see [blue-green deployment](/docs/blue-green).

Deno has no sockets for IPv6 alone. Beside `0.0.0.0` its `[::]` serves both, and beside one IPv4 address on the same
port, such as `127.0.0.1:3000`, it does not open: name an IPv6 address there, such as `[::1]:3000`.

Which wins, from the first:

1. `--port` / `--host` (or `PORT` / `HOST`): one address, as on every deploy target. Set with `server.listen`,
   the server says it is not used.
2. `server.listen`: it replaces `server.port` and `server.host`, and the server says so when those are set too.
3. `server.port` and `server.host`.

Every host listens on every address, Unix sockets included. With one of those Bun runs one process, and Deno serves the
socket in one thread. `fyrqo preview` keeps to localhost on its own port.

### The admin port

`server.admin` moves the [health, readiness](#health-readiness-and-metrics), metrics and profile endpoints to a
second, plain-HTTP listener:

```ts
import { defineConfig } from 'fyrqo/config'
import { health, metrics } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [health(), metrics()],
  server: { admin: { port: 9000 } },
})
```

There they answer, and nothing else does (404). On the public addresses those paths are the app's like any other.
So the load balancer, and whoever is behind it, never reach them, and the probes and the scraper use a port the
outside doesn't (`admin.host` defaults to `server.host`; `127.0.0.1` keeps it on the machine). It never speaks TLS
and never expects a PROXY header. In Kubernetes, point the probes at it: [Containers & Kubernetes](/docs/containers#the-admin-port).

### Behind a TCP load balancer: the PROXY protocol

A layer-4 balancer (AWS NLB, HAProxy, Envoy, a Kubernetes `LoadBalancer` Service) passes the bytes through, so the
server sees the balancer's address, not the client's. With the PROXY protocol on at the balancer, each connection
starts with a header naming the client; `server.proxyProtocol: true` reads it (versions 1 and 2):

```ts
export default defineConfig({ server: { proxyProtocol: true } })
```

The address in the header becomes the client address everywhere one is read (`ctx.platform.clientAddress`, rate
limits, access logs, audit events; `trustProxy` applies after it). A connection without the header is refused, so turn it on at the balancer first; a
header that doesn't come within `limits.headersTimeout` closes the connection. A `LOCAL` header (the balancer's own
health check) keeps the socket's address. The admin port is not behind the balancer and reads no header. Deno's
host can't read the bytes before HTTP, so there it is a start error.

### HTTPS, HTTP/2 and HTTP/3

Usually a proxy or the platform ends TLS, and the server speaks plain HTTP behind it. To serve HTTPS from the built
server itself, give it a certificate:

```ts
// fyrqo.config.ts
export default defineConfig({
  server: { tls: { cert: '/etc/tls/fullchain.pem', key: '/etc/tls/privkey.pem' } },
})
```

or at deploy time, `FYRQO_TLS_CERT=/etc/tls/fullchain.pem FYRQO_TLS_KEY=/etc/tls/privkey.pem` (both; they take the
place of the config's files). TLS is off unless set: with no `server.tls` and neither variable, the server speaks plain
HTTP and WebSocket (`ws://`), and a Rust build leaves the TLS code out. How the two meet:

| `server.tls` | `FYRQO_TLS_CERT` and `FYRQO_TLS_KEY` | Served |
| --- | --- | --- |
| unset | unset | Plain HTTP |
| unset | both set | HTTPS with those files (setting both is the deploy-time choice) |
| `true` or `{ … }` | either | HTTPS; the variables, when both are set, replace `cert` and `key` |
| `false` | either | Plain HTTP; when both are set, the server warns once that it ignores them |

A Rust binary is built with TLS only when the config sets `server.tls`; one built without it stops at start if both
variables are set and `tls` is unset. `cert` and `key` take the PEM text as well as a path. Each connection gets HTTP/2 or
HTTP/1.1, whichever the client asks for (ALPN), on the one port; WebSockets and server-sent events work on both.

| Option | Default | What it does |
| --- | --- | --- |
| `server.tls.cert`, `server.tls.key` | | The certificate chain and its key: PEM files, or the PEM |
| `server.tls.http3` | `false` | HTTP/3 (QUIC, over UDP) on the same port, announced with `Alt-Svc` so browsers move to it. Open the UDP port too |
| `server.tls.altSvcMaxAge` | `86400` | Seconds `Alt-Svc` tells browsers HTTP/3 stays available (`ma=`) |
| `server.tls.reload` | `60` | Seconds between checks for a renewed certificate (Let's Encrypt, cert-manager), used without a restart. `0`: never |
| `server.tls.clientCa` | | Mutual TLS: the CA client certificates must be signed by (a PEM file, or the PEM) |
| `server.tls.clientCert` | `'require'` | With `clientCa`: `'require'` or `'request'` |
| `server.tls.selfSignedDays` | `90` | How long a self-signed certificate lasts |

Use `tls: { cert, key, http3: true }` to enable HTTP/3 on Rust or Bun. Allow both TCP and
UDP on the configured port. The built-in blue-green TCP proxy cannot forward UDP. Keep HTTP/3
off behind it unless your ingress terminates QUIC separately.

During graceful shutdown the Rust server stops accepting QUIC connections and sends HTTP/3
`GOAWAY`. In-flight responses can finish under the same `server.shutdown.timeout` deadline as
TCP traffic. A connection stays open until its client closes it, or has said nothing for two
seconds: then it has its answers. When the deadline expires, the server cancels the requests that
remain and tells their clients.

`server.limits.unreadBytes` (8 MiB) is how much one HTTP/2 or HTTP/3 connection may send before your app has read it, on
Node and the Rust server. An upload sends no more than this in the time of a way there and back, so a small number makes
uploads from far away slow. A connection can hold this much memory while the app does not read. Lower it on a server with
little memory and many clients that you do not know. Bun and Deno set their own sizes.

On the Rust server `server.limits` holds for HTTP/3 too. A request whose headers are not complete
after `headersTimeout` ends, and so does a connection whose handshake takes longer. Headers may
have 64 KB. The server answers larger ones with a `431`.

Bun's experimental HTTP/3 listener also accepts HTTP/2 and HTTP/1.1 on TCP. Bun sets the
advertisement lifetime itself. Use Rust to customize `altSvcMaxAge`. Fyrqo uses a single Bun
process for this listener so a QUIC connection keeps its owner. Unix sockets, client certificate
authentication and PROXY headers use listeners without QUIC. Check startup diagnostics.

What each host serves:

| Host | HTTP/1.1 | HTTP/2 | HTTP/3 | Renewed certificate without a restart | Client certificates |
| --- | --- | --- | --- | --- | --- |
| Rust | yes | yes | with `http3: true` | yes | yes |
| Node | yes | yes | no | yes | yes |
| Deno | yes | yes | no | no | no |
| Bun | yes | with HTTP/3 or the Node listener | with `http3: true` on native TCP listeners | no | yes, through `node:http2` |

A host without something the options ask for says so when it starts. The Rust server uses rustls with post-quantum
hybrid key exchange first, TLS 1.2 and 1.3. It is built in when the config sets `server.tls` (the binary is larger,
and its build longer), so a Rust server behind a proxy carries none of it; one built without it that is given
`FYRQO_TLS_CERT` / `FYRQO_TLS_KEY` refuses to start and says why. To set the files only at deploy time, set
`server.tls` to the paths the deploy uses, and the variables replace them.

#### A self-signed certificate

`server.tls: true` (or a `tls` object with no `cert` and `key`) makes one at start: an ECDSA P-256 key and a
certificate for `localhost`, `127.0.0.1`, `::1` and the hosts `server.listen` names, valid for
`tls.selfSignedDays`. It is kept in `.fyrqo/tls/` (`cert.pem`, and `key.pem` readable by its owner only; under
`FYRQO_WORK_DIR` when set) and used again on the next start, by either runtime, until it expires or the names
change; then a new one is made. Browsers and other clients won't trust it, so it is for development, tests and
private networks where the clients are told to trust the file. Outside `dev` and `preview` the server says so when
it starts.

#### Mutual TLS

With `tls.clientCa`, every client is asked for a certificate:

```ts
export default defineConfig({
  server: {
    tls: { cert: '/etc/tls/server.pem', key: '/etc/tls/server.key', clientCa: '/etc/tls/clients-ca.pem' },
  },
})
```

- `clientCert: 'require'` (the default): a handshake without a certificate the CA signed is refused.
- `clientCert: 'request'`: the request goes through either way. A certificate the CA didn't sign counts as none.

The verified certificate is `ctx.tls.peer`, the same on both runtimes, `undefined` without one:

```ts title="src/routes/api/invoices/[id]/+server.ts"
import { error, json, type RequestContext } from 'fyrqo/server'

export function GET(ctx: RequestContext<'/api/invoices/[id]'>) {
  const peer = ctx.tls.peer // { subject, sans, fingerprint256, notAfter } | undefined
  if (!peer?.sans.includes('URI:spiffe://prod/billing')) throw error(403)
  return json({ id: ctx.params.id, reader: peer.subject })
}
```

| Field | Example |
| --- | --- |
| `subject` | `CN=billing,O=Acme` (RFC 4514) |
| `sans` | `['DNS:billing.internal', 'IP:10.0.0.7', 'email:ops@acme.example', 'URI:spiffe://prod/billing']` |
| `fingerprint256` | `4F:0B:…:9A`, SHA-256 of the certificate |
| `notAfter` | `2027-03-01T12:00:00Z` |

Bun serves mutual TLS with its `node:http2` (HTTP/2 and HTTP/1.1), since `Bun.serve` doesn't show the certificate.
Deno's host can't ask for one: `clientCert: 'require'` stops the start, and `'request'` starts with a warning and
`ctx.tls.peer` always `undefined`. Behind a proxy that ends TLS, the proxy checks client certificates, not the server.

### Access logs

`logs()` from `fyrqo/plugins` writes one JSON line per request, on every server of Fyrqo's:

```json
{"time":"2026-12-13T09:30:00.120Z","id":"4bf9…","method":"GET","path":"/cb?code=[redacted]&state=s1","route":"/cb","status":302,"ms":4.1,"ip":"203.0.113.9","runtime":"js"}
```

Query parameters that carry secrets (`token`, `access_token`, `code`, `password`, `secret`, `key`, `signature`…) are
written as `[redacted]`, in any case. `logs({ redact: […] })` adds more names. Headers and bodies are never logged.
`id` is the request id when `requestId()` is on; `route` is the pattern of the route that answered, as its folder
writes it (`/blog/[slug]`), and is left out when none matched; `traceId` and `spanId` are there when
`telemetry()` is.
`format: 'text'` writes `GET /path 200 4.1ms` instead.

A log collector that is slow, or stops reading, holds up no visitor: the server keeps up to 16 MB of lines in memory for
it, and past that loses lines and counts them (`fyrqo_log_lines_lost_total`). That holds for a pipe, as a container has
it, on Node, on Bun on Linux and in the Rust binary on Linux; in the Rust binary also for the journal of systemd.
Elsewhere a line waits for its reader. A server that ends gives the reader a second for each line that is left.

An unexpected error of the app is then one JSON line as well, on standard error:

```json
{"error":{"at":"2026-12-13T09:30:00.120Z","what":"route /orders","requestId":"4bf9…","route":"/orders","where":"request","status":500,"name":"Error","message":"get failed","stack":"Error: get failed\n    at …","cause":{"name":"Error","message":"connect ECONNREFUSED 10.0.0.5:6379","code":"ECONNREFUSED"}}}
```

`cause` and `errors` hold the errors behind it, and `where` and `status` are what
[`handleError`](/docs/error-handling#reporting-errors) gets. The Rust binary writes the same line without a `stack`.
Without `logs()`, and with `format: 'text'`, the log has the error, its stack and its causes as text. A line break in a
message is written as `\n` there, so that a text a visitor sent never begins a line of the log.

A line that can't be written is lost, and the server goes on answering: the disk is full, or the program that reads
the log has ended (on Node also when it is so slow that 16 MB of lines wait). `fyrqo_log_lines_lost_total` in the
[metrics](#health-readiness-and-metrics) counts the lost lines: requests,
[audit events](/docs/sessions#audit-events), jobs and slow requests. What your own code writes with `console` never
stops the server either. Bun drops such a line without a word, and so does Deno when the reader has ended, so those are
not counted. Two ways of writing are yours to guard:

- `process.stdout.write()` on Bun ends the process when the reader has ended, unless something listens for the
  stream's `error` event: `process.stdout.on('error', () => {})`.
- `println!` in your own Rust code panics when the line can't be written, and the request answers 500. Use
  `let _ = writeln!(std::io::stdout(), "…");`.

### Health, readiness and metrics

`health()` from `fyrqo/plugins` answers two paths, on every server of Fyrqo's:

| Path | Answers | Use it as |
| --- | --- | --- |
| `/_fyrqo/health` (`health.path`) | 200 `{"status":"ok"}` while the process serves, 503 `{"status":"draining"}` once shutdown began | the liveness check |
| `/_fyrqo/ready` (`health.readyPath`) | 503 `{"status":"starting"}` until `init` in `src/hooks.ts` has finished, then 200 `{"status":"ready"}`; 503 `{"status":"failed"}` from an `init` that threw until a later try works, 503 `{"status":"no queue"}` while the queue of the app's [jobs](/docs/jobs#retries-and-dead-letters) does not answer, 503 `{"status":"no javascript"}` while the Bun beside a Rust server [starts again](/docs/rust-backend#npm-packages), 503 `{"status":"check failed"}` while [`ready`](#your-own-check-ready) fails, and 503 while draining | the readiness check |

`init` is in [Middleware](/docs/middleware#before-the-first-request-init). In Kubernetes:

```yaml
livenessProbe: { httpGet: { path: /_fyrqo/health, port: 3000 } }
readinessProbe: { httpGet: { path: /_fyrqo/ready, port: 3000 } }
```

[Containers & Kubernetes](/docs/containers) has the Dockerfiles, a full manifest, the shutdown timing and what
several replicas share. For a network with no internet access, see [Air-gapped installs](/docs/air-gapped).

#### Your own check: `ready`

An app that can't reach its database has started, and still can't answer. Export `ready` from `src/hooks.ts`, and the
readiness check asks it, on both runtimes:

```ts title="src/hooks.ts"
import type { Ready } from 'fyrqo/server'

export const ready: Ready = async (ctx) => {
  await ctx.db.query('select 1')
}
```

- It gets what `onStart` gets: `env`, `db`, `kv`, `files`, `kvs` and `dbs`. It is not a request, so there is no session.
- While it throws, the check answers 503 `{"status":"check failed"}`. What it returns counts for nothing.
- It has 3 seconds (`health({ timeout })`, in milliseconds). After that the answer is the 503. Give the probe more
  time than that (`timeoutSeconds` in Kubernetes, which is 1 unless you set it).
- One runs at a time in each worker, for all who ask. While one is still at work past its time, a TypeScript server
  answers 503 at once and starts no other. After ten times the timeout that one counts as lost, and a new one may run.
  The Rust server gives a check up at its timeout.
- The reason is in the server's log, once when it begins to fail and once when it works again. It is never in the
  answer.
- It is asked after `init`, and only when everything else is ready. Without `health()` nobody asks it.

Ask only what this instance can't do without. When a service that all instances share is down, they are all not ready,
and visitors get the load balancer's error in place of your pages. Hosts without a server of Fyrqo's (Workers, Vercel,
Netlify, Lambda) have no readiness check, and never call `ready`.

`metrics()` from `fyrqo/plugins` serves Prometheus metrics at `/_fyrqo/metrics` (`metrics.path`):

| Metric | Type | Labels |
| --- | --- | --- |
| `fyrqo_requests_total` | counter | `method` (GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS or OTHER), `route`, `status` |
| `fyrqo_request_duration_seconds` | histogram | buckets: `metrics({ buckets })` |
| `fyrqo_requests_in_flight` | gauge | |
| `fyrqo_isr_total` | counter | `state` (HIT, STALE or MISS) |
| `fyrqo_log_lines_lost_total` | counter | |
| `fyrqo_telemetry_spans_dropped_total` | counter | |
| `fyrqo_jobs_waiting`, `fyrqo_jobs_dead` | gauge | |
| `fyrqo_job_runs_total` | counter | `job`, `result` (done, retry or failed) |
| `fyrqo_job_duration_seconds` | histogram | `job` |
| `fyrqo_job_last_success_timestamp_seconds` | gauge | `job` |

`route` is the pattern of the route that answered (`/blog/[slug]`, the same string from both runtimes), and `""` for a
URL no route matched (a 404, a static file). Labels come from fixed sets and your app's routes, never from the URLs
requested, so memory stays flat whatever the traffic. Health checks and scrapes are not counted.

With several TypeScript workers a scrape reaches one of them and has the counts of all. The main process adds them up,
and keeps what a worker had counted that has ended, so no counter goes back when another takes its place. If the main
process does not answer, the scrape gets a `503`.

The metrics of [jobs](/docs/jobs#metrics) are there when the app has some.

`fyrqo_log_lines_lost_total` and `fyrqo_telemetry_spans_dropped_total` should stay 0: log lines that could not be written ([Access logs](#access-logs)), and, with telemetry on,
spans that never reached the collector ([Tracing](#tracing-opentelemetry)).

The path is on the app's own port: let the proxy in front refuse it from outside, or set the environment
variable `FYRQO_METRICS_TOKEN`, and the endpoint answers 404 unless the scrape sends
`Authorization: Bearer <that value>`:

```yaml
# prometheus.yml
scrape_configs:
  - job_name: fyrqo
    metrics_path: /_fyrqo/metrics
    authorization: { credentials_file: /etc/prometheus/fyrqo-token }
    static_configs: [{ targets: ['app:3000'] }]
```

### Memory profiles

`profile()` reads the server's memory while it runs, and takes heap and [CPU profiles](#cpu-profiles) on
request, from the TS server, the Rust binary and `fyrqo dev`. It is off by default and opt-in per stage, like
metrics. Use `profile()` or `profile({ dev: true })` for `fyrqo dev` only.

```ts
// fyrqo.config.ts
import { defineConfig } from 'fyrqo/config'
import { profile } from 'fyrqo/plugins'

export default defineConfig({ plugins: [profile()] })
```

`GET /_fyrqo/profile` (`profile.path`) answers the readings, in bytes:

```json
{ "runtime": "bun", "rss": 61210624, "peakRss": 70123520, "heapUsed": 8327168, "heapTotal": 9175040, "external": 1250120 }
```

| Field | Bun, Node | Deno | Rust |
| --- | --- | --- | --- |
| `rss`, `peakRss` | yes | `rss` | yes (Linux) |
| `heapUsed`, `heapTotal`, `external` | yes | yes | `heapUsed` with `heap: true` |
| `heap` (bytes and blocks now, at the peak, and in total) | | | with `heap: true` |

`GET /_fyrqo/profile?heap` downloads a heap profile:

- **Bun and Node:** a V8 heap snapshot (`.heapsnapshot`); open it in Chrome DevTools, Memory panel, Load.
- **Rust:** needs `profile: { heap: true }`. `fyrqo build` then compiles the binary with the heap profiler, which
  counts every allocation by where it was made, at a cost to speed, so use it for a profiling deploy. The download is
  [dhat](https://docs.rs/dhat)'s JSON (open it in dhat's viewer), covering the time since the last one; the
  binary also writes `dist/server/memory-profile.json` when it stops. A build without `heap: true` has no profiler
  compiled in.
- **Deno:** readings only.

A heap snapshot holds the heap's contents, secrets included. Outside `fyrqo dev` it is served only when the
environment variable `FYRQO_PROFILE_TOKEN` is set, and with the token set the whole endpoint answers 404 unless
the request sends `Authorization: Bearer <that value>`:

```sh
curl -H "Authorization: Bearer $FYRQO_PROFILE_TOKEN" -o app.heapsnapshot 'https://app.example/_fyrqo/profile?heap'
```

Requests to the endpoint are not counted in the metrics.

### CPU profiles

`GET /_fyrqo/profile?cpu=<seconds>` samples where the server spends its CPU for that many seconds, then downloads
the profile. `?cpu` alone samples 5 seconds; more than 0 and at most 60 (`profile.cpuMaxSeconds`) are accepted,
fractions included (`?cpu=0.5`), and anything else answers 400.

- **Bun and Node:** a `.cpuprofile` from the runtime's inspector (`node:inspector`), in Chrome DevTools' format
  (`nodes`, `startTime`, `endTime`, `samples`, `timeDeltas`). Open it in Chrome DevTools, Performance panel, Load
  profile, or in any viewer that reads `.cpuprofile`. `fyrqo dev` serves them too.
- **Deno:** the same, from Deno's `node:inspector` where your Deno version implements its session; where it does
  not, the endpoint answers 501 with Deno's reason.
- **Rust:** needs `profile: { cpu: true }`. `fyrqo build` then compiles the binary with
  [pprof](https://docs.rs/pprof)'s sampling profiler (Linux and macOS), which costs nothing until a profile is asked
  for. The download
  is a gzipped pprof profile (`.pb.gz`): `go tool pprof -http=: fyrqo-rust-….pb.gz`, or load it in
  [Speedscope](https://www.speedscope.app). Time in the system's C library (`malloc`, `memcpy`, calls of the kernel)
  shows under the name of the function there and without its callers, on a thread named `all threads`: a stack can't be
  walked safely from inside it. A build without `cpu: true` answers 501, and so does one with
  `heap: true`: the two profilers can stop each other, and the server with them.

```ts
// fyrqo.config.ts
export default defineConfig({ plugins: [profile({ cpu: true })] }) // from 'fyrqo/plugins'
```

A CPU profile shows the app's code paths, so the token rules of heap snapshots apply: outside `fyrqo dev`, only with
`FYRQO_PROFILE_TOKEN` set and sent (404 otherwise). One profile runs at a time per process; a second request while one
runs answers 409. The request waits for the profile, so give curl the time:

```sh
curl -H "Authorization: Bearer $FYRQO_PROFILE_TOKEN" -o app.cpuprofile 'https://app.example/_fyrqo/profile?cpu=10'
```

With `server.workers` above 1 on Bun, Node or Deno, a request reaches one worker, and the profile is that worker's;
the Rust binary's covers all its threads.

### Server-Timing and slow requests

Where a request spends its time shows in the browser's network panel (Timing tab), from a
[`Server-Timing`](https://www.w3.org/TR/server-timing/) header with its phases, each with its duration in milliseconds:

```
Server-Timing: hooks;dur=0.4, guard;dur=0.2, load;desc="/blog/[slug]";dur=12.6, render;dur=3.1, total;dur=16.8
```

| Entry | What ran |
| --- | --- |
| `hooks` | the `before` and `after` hooks ([Middleware](/docs/middleware)) |
| `guard` | the route's guards |
| `load` | the loaders of the page and its layouts (in parallel); `desc` is the route |
| `render` | the page's render, up to its first byte when it streams |
| `handler` | an endpoint's method |
| `total` | the whole request, as the server saw it |

Only the phases that ran are there, always in this order, the same from the TS server and the Rust binary. An answer
from the response cache has no `load`, `render` or `handler`. Entries your own code adds to `Server-Timing` (in
`handle`, say) stay.

- **`fyrqo dev`:** on every response.
- **In production:** with `profile()` listed, only for a request that sends `Authorization: Bearer
  <FYRQO_PROFILE_TOKEN>`; with no token set, never, since the phases tell how the app works inside. `curl -sI -H
  "Authorization: Bearer $FYRQO_PROFILE_TOKEN" https://app.example/blog/hello` shows them. The browser sends no
  such header by itself: add it with your browser's request override, or use curl.

`profile({ slow })` logs every request slower than that many milliseconds as one JSON line on stderr, with the same
redaction as the access log, whether or not `Server-Timing` was sent:

```ts
// fyrqo.config.ts
export default defineConfig({ plugins: [profile({ slow: 500 })] }) // from 'fyrqo/plugins'
```

```json
{"slow":{"time":"2026-12-14T09:30:00.120Z","id":"4bf9…","method":"GET","path":"/search?q=fjord","route":"/search","status":200,"ms":812.4,"phases":{"guard":0.3,"load":790.2,"render":20.9},"runtime":"js"}}
```

It is off unless set: there is no default threshold. With it set, every request is timed (a few clock reads per
phase); without it and without the token, nothing is measured. Slow-request logs come from the production servers
(`fyrqo preview`, the TS server, the Rust binary), not from `fyrqo dev`.

### Tracing (OpenTelemetry)

`telemetry()` from `fyrqo/plugins` records a server span for every request and sends the spans and the metrics above to an
OpenTelemetry collector, as OTLP/HTTP JSON, from every server of Fyrqo's. No SDK to install:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { telemetry } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [telemetry({ endpoint: 'http://otel-collector:4318', serviceName: 'shop' })],
})
```

- A request with a valid W3C `traceparent` continues that trace; one without starts a new one, recorded at
  `telemetry.sample` (1 by default, every trace). A continued trace keeps its caller's sampling decision.
- Spans carry `http.request.method`, `http.route` (when a route matched), `url.path`, `url.scheme`,
  `server.address`, `http.response.status_code`, `client.address` and `user_agent.original`; a 5xx marks the span as
  an error. Query strings are not recorded. A span is named `GET /blog/[slug]` (the method and the route, as
  OpenTelemetry's HTTP conventions name it), or `GET` when no route matched; the `fyrqo.requests` metric carries
  `http.route` too.
- Access log lines and [audit events](/docs/sessions#audit-events) gain `traceId` (logs also `spanId`), so a log line
  leads to its trace and back.
- In TS, `platform.trace.traceparent` is the header to send on your own calls to other services, so they join the
  trace.
- The standard variables win over the config: `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SERVICE_NAME` and
  `OTEL_EXPORTER_OTLP_HEADERS` (`api-key=…`; keep keys there, not in the config). `OTEL_RESOURCE_ATTRIBUTES` adds to
  what names the service: `deployment.environment.name=production,service.version=1.4.0`.
- Each process, and each TypeScript worker, sends a `service.instance.id` of its own, a new random one at every start.
  So the metrics of two workers or two replicas are two series: add them up in your queries. You can name the instance
  in `OTEL_RESOURCE_ATTRIBUTES`; each of several workers then puts its number behind that name (`web-1-2`).
- Spans are sent in batches of `telemetry.batch` (512), when one is full and every `telemetry.interval` ms (5000), one
  send at a time. At most `telemetry.queue` (2048) wait while the collector is slow or away; the oldest go first, so
  memory stays bounded.
- A request never waits for the collector. After a send that failed (no answer, or a 408, 429, 502, 503 or 504), the
  next one waits as long as `Retry-After` asks; without it about 1 s, then twice as long each time, up to 30 s. A batch
  the collector refuses with another status is dropped, since it would refuse it again. One line on standard error says
  when sending starts to fail and one when it works again; `fyrqo_telemetry_spans_dropped_total` in the metrics counts
  the spans that never arrived.
- A request that is too large for the collector (`413`) goes again in halves, and later ones are that small from the
  start. What a visitor writes (the path, the host, the user agent) is cut in a span after 512 characters.
- When the server stops, it sends what is left once more, after `onStop`. It waits at most `telemetry.stopTimeout` ms
  (2000), and never past `shutdown.timeout`.
- The Rust binary sends over plain HTTP, to a collector next to it (a sidecar or node agent), which forwards to a
  vendor over TLS. An `https://` endpoint stops its start with that explanation. The TS server sends with `fetch`,
  so `https://` works there too.

### An adapter of your own

An adapter is the `adapter` of `fyrqo.config.ts`: a `name` and a `build` step that turns the build (`ctx.serverEntry`, the static files in `ctx.clientDir`, the prerendered pages) into what a host deploys. Its type comes from `fyrqo/config`, the helpers the built-in adapters use from `fyrqo/adapters/utils`:

```ts title="my-host.ts"
import type { Adapter } from 'fyrqo/config'
import { writeHeaders } from 'fyrqo/adapters/utils'

export function myHost(): Adapter {
  return {
    name: 'my-host',
    async build(ctx) {
      // Copy or bundle ctx.serverEntry and ctx.clientDir into what the host expects, then:
      writeHeaders(ctx.clientDir)
      ctx.log('ready for my-host')
    },
  }
}
```

Write below `ctx.outDir`: with [services](/docs/services) each one has its own. `ctx.service` says which one a build is for, so that two of them get two names on the host.

`ctx.outDir` is a folder beside `dist` that [takes its place](/docs/cli#what-a-build-leaves-in-dist) when the whole build, with your adapter, has succeeded. What you log, and the message of an error, name the files in `dist`. Use `ctx.finalPath` for a path that you write down yourself, as in a config file of the host or a script: `ctx.finalPath(ctx.serverEntry)`.

| Helper (`fyrqo/adapters/utils`) | What it does |
| --- | --- |
| `bundle(ctx, code, outdir, naming, target)` | Writes a wrapper entry around the server build and bundles both into one file. Puts the packages the build copied (`dist/node_modules`) next to it |
| `writeHeaders(out, ctx?)`, `headersFile(ctx?)` | The `_headers` file Cloudflare and Netlify read: long-lived caching for hashed files and the build's header rules, keeping the app's own |
| `staticPathRules(dir, limit?, prerendered?)` | Path rules for static files and prerendered pages (`/about`, `/images/*`), for a host's routing config. It doesn't know the app's routes: a folder with no prerendered page is one rule (`/images/*`), so use it where files are only preferred over the server, not where a rule keeps the server from a URL |
| `remotePattern(pattern)`, `remoteRegex(pattern)` | An `images.remote` pattern split into its parts, or as a regex |
