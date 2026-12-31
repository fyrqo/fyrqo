---
title: Duoryn
description: Call functions of your app's own .duo files from TypeScript, on every host and in islands, or run the whole server in Duoryn with your JavaScript beside it. Experimental.
section: Deploy
order: 13
---

# Duoryn

> **Experimental.** The `duo:` import, the server in Duoryn and their options may still change in a minor version.

[Duoryn](https://www.duoryn.com) is a small language with exact integers and types that are checked before anything runs. Put a `.duo` file into your app and call its functions from TypeScript. The build compiles them into a Rust server, to a small program beside a JavaScript server, or to WebAssembly where there can be none, so they run on every host and in the browser.

```duoryn title="src/lib/prices.duo"
/// An order, in cents.
record Order {
    cents: List<Int>
    percent: Int = 19
}

record Total { net: Int, tax: Int }

/// Adds up an order.
fn total(order: Order) -> Result<Total> {
    var net = 0
    for amount in order.cents { net += amount }
    if net < 0 { return Err("an order cannot be negative") }
    return Ok(Total { net: net, tax: net * order.percent / 100 })
}
```

```ts title="src/routes/api/total/+server.ts"
import { json } from 'fyrqo/server'
import { total } from 'duo:lib/prices'

export const GET = async () => json(await total({ cents: [1250, 399] })) // {"net":1649,"tax":313}
```

`duo:lib/prices` is `src/lib/prices.duo`: the path from `src/`, without the ending. You can import all functions of the file that are not `private`. Each one gives a promise. The file can `use` other `.duo` files and the packages of its `duoryn.toml`.

An app without a `duo:` import needs no compiler, and its build is the same as before.

## The compiler

Get the **portable edition** from [duoryn.com/get-started](https://www.duoryn.com/get-started). It is one `.mjs` file, which Fyrqo runs with Bun. It makes all forms, on every system. The native edition for Linux makes no WebAssembly, but takes larger programs: a very large app may need it for a server in Duoryn, and the build says so. A [server in Duoryn](#a-server-in-duoryn) needs 0.20.0 or newer: with an older one the build stops. Fyrqo never downloads a compiler by itself. It looks in this order:

1. `duoryn.compiler` in the config, a path from the project's folder
2. the environment variable `FYRQO_DUORYN`
3. `duoryn` on the `PATH`

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ duoryn: { compiler: 'tools/duoryn.mjs' } })
```

The build, `fyrqo dev`, `fyrqo sync` and tests that load the app need it, so a CI needs it too. What you deploy has the compiled functions. The output is kept in `.fyrqo/cache` until a file it is made of, or the compiler, changes. A mistake in a `.duo` file stops the build with its file, line, column and code, and `fyrqo dev` shows it and goes on after the next change.

## Types

The build, `fyrqo dev` and `fyrqo sync` write `.fyrqo/types/duo.d.ts` with the functions, their records and enums, and your `///` comments. Without a compiler, `fyrqo sync` warns and keeps the types that are there.

```ts title=".fyrqo/types/duo.d.ts (generated)"
declare module 'duo:lib/prices' {
  export interface OrderInput { cents: number[]; percent?: number }
  export interface Total { net: number; tax: number }
  export function total(order: OrderInput): Promise<Total>
}
```

## Values

Arguments and results are plain data, as JSON has it. A record is an object, a `List` an array, `None` is `null`, and an enum a text or an object. A field with a default value may be missing. A `Date`, a `Map`, a class or `NaN` as an argument is an error.

A JavaScript number holds an `Int` exactly up to 2^53. A larger result is a `RangeError`, not a rounded number: return it as `Text`.

## Errors

An `Err` rejects the promise with a `DuorynError`, whose message is the reason. A function that stops at a mistake, such as an index outside of a list, does the same with `failed: true`. Its message has the file and the line, so it belongs in the log and not on a page. An error that you don't catch in server code is logged, and the visitor gets a 500 without the message.

```ts
import { error, json } from 'fyrqo/server'
import { total, type DuorynError } from 'duo:lib/prices'

export const GET = async () => {
  try {
    return json(await total({ cents: [-5] }))
  } catch (e) {
    const { name, failed, message } = e as DuorynError
    if (name === 'DuorynError' && !failed) throw error(400, message)
    throw e
  }
}
```

The next call works as usual after both.

## In the browser

An [island](/docs/islands) imports the same functions. The browser fetches the `.wasm` file when a function is called for the first time, not when the page loads, and keeps it: its address changes only with its content. The example above is about 160 KB, or 50 to 60 KB when the host compresses it.

- **Security policy.** A [Content Security Policy](/docs/security#content-security-policy) lets WebAssembly run once `script-src` has `'wasm-unsafe-eval'`. Fyrqo does not add it for you. Without it, the first call fails with a `CompileError`.

  ```ts title="fyrqo.config.ts"
  import { defineConfig } from 'fyrqo/config'
  import { securityHeaders } from 'fyrqo/plugins'

  export default defineConfig({
    duoryn: { compiler: 'tools/duoryn.mjs' },
    plugins: [
      securityHeaders({ preset: 'strict', csp: { 'script-src': ["'self'", "'wasm-unsafe-eval'"] } }),
    ],
  })
  ```

- **Anyone can read it.** Name a file `prices.server.duo`, or put it into `src/server/`, and the build refuses it in an island, as it does for [other server-only modules](/docs/server-and-browser-code#server-only-modules).

## Where they run

The build decides it for each app from the host and the system of the server, and prints a line for each file:

```text
lib/prices.duo: program (linux-x64)
lib/prices.duo: WebAssembly (Duoryn has no native form for macos-arm64)
lib/prices.duo: compiled into the server
```

- **Compiled into the server.** For a [Rust server](/docs/rust-backend), a Rust Worker on Cloudflare and a Tauri app with its server code in Rust, the build writes the compiled functions as Rust source and compiles it with the rest. They are a part of the one program, on every system that Rust has: no second process, and no JavaScript for them. Each call has a memory of its own and reaches nothing else, so a mistake in a function ends only its call.

- **A program beside the server.** On Linux with an x86-64 processor, Bun, Node and Deno start one program with all your `.duo` files when the first function is called, and call it over a local socket that only the same user can open. It lies next to the server's code as `fyrqo-duoryn`, and needs nothing installed. The server starts it, watches it and ends it with itself. A [Rust server](/docs/rust-backend) does the same for the functions that need files, a network connection or an environment variable, and calls the program itself: no Bun runs for it. It starts the first process with itself, so a program that is missing or made for another system stops the server at its start.
- **WebAssembly in the JavaScript that calls it** everywhere else, and always in the browser. For a Rust server on such a system that is the [JavaScript beside it](/docs/rust-backend#npm-packages).

The calls, the types, the results and the errors are the same in all of them. `fyrqo dev` and [`loadApp`](/docs/testing) use the form of the server where this machine can run it, else WebAssembly.

<!-- languages:start (generated by scripts/gen-languages.ts) -->

| Host | How the functions run |
| --- | --- |
| Bun | A program beside the server, else WebAssembly |
| Node | A program beside the server, else WebAssembly |
| Deno | A program beside the server, else WebAssembly |
| Rust server | Compiled into the server, else a program beside the server, else WebAssembly in the JavaScript beside the server (the other two for a function that needs files, a network connection or an environment variable). Only the first one on `windows-x64` and `windows-arm64`: On Windows no JavaScript runs beside a Rust server. It would take a named pipe in place of the local socket, on both sides |
| Netlify | WebAssembly |
| AWS Lambda | WebAssembly |
| Cloudflare | WebAssembly |
| Rust Worker on Cloudflare | Compiled into the server |
| Vercel | WebAssembly |
| Static pages | WebAssembly (while the pages are made) |
| Tauri app with its server code in Rust | Compiled into the server |
| Host of another adapter | WebAssembly (not tried yet) |
| Edge host of another adapter | WebAssembly (not tried yet) |
| Browser | WebAssembly |

| System of the server | Native form |
| --- | --- |
| `linux-x64` | Yes |
| `linux-arm64` | No: Duoryn has no native form for linux-arm64. |
| `linux-x64-musl` | Yes (the same program, which needs no C library) |
| `linux-arm64-musl` | No: Duoryn has no native form for linux-arm64-musl. |
| `macos-x64` | No: Duoryn has no native form for macos-x64. |
| `macos-arm64` | No: Duoryn has no native form for macos-arm64. |
| `windows-x64` | No: Duoryn has no native form for windows-x64. |
| `windows-arm64` | No: Duoryn has no native form for windows-arm64. |

<!-- languages:end -->

"Not tried yet" is an entry that nobody has built and called on such a system. The build takes it only when there is no other form. Netlify, AWS Lambda, Cloudflare and Vercel were tried with the runtime of the host on a Linux machine, not in an account there.

Does the server run on another system than the one that builds? Say it with [`backend.system` or `--system`](/docs/deployment#build-for-another-system).

## What a function may use

| What | Program | WebAssembly, or in a Rust server |
| --- | --- | --- |
| console, clock, random numbers | yes | yes |
| numbers that it keeps in memory (`workspace`) | yes, each process its own | yes |
| files, network, databases, other programs, environment variables | yes | no |
| the standard input, arguments of the command line | no | no |

The build knows what the server's form has, and stops for a function that you import and that needs more. It names the function and what it uses. On a Rust server such a function gets the program, as does one that keeps numbers between calls (`uses workspace`), and the others of its file stay in the server. A Rust Worker and a Tauri app can start none, so there the build stops. Can `fyrqo dev` on your machine not run a function that the server can, only the call of that function fails.

## Calls at the same time

**A program** answers one call at a time in each of its processes. So one that stops takes no other call with it. There is one process at first, a further one when all are busy, and only one again after half a minute without work. `duoryn.processes` sets the most there can be in the whole server. Without it, it is the number of processors less the tenth that the server leaves free. The [workers](/docs/deployment#capacity) of the server share them, and so do a Rust server and the JavaScript beside it. Each has at least one: on four processors a Rust server has three processes, and four JavaScript workers have four. Up to 1,000 calls wait for a free process, and the next one is an error.

While all processes are busy, short calls are sent before the ones ahead of them have their answer, up to 16 to a process, so that it goes from one to the next without a wait. Short is what lately took so little that all of them together end within 2 milliseconds. When the call ahead stops the process, or takes longer than 20 milliseconds, those behind it go to another process. They have not begun by then, so none runs twice.

A call may take 30 seconds. After that its process ends and the call fails with an error that names the setting. `duoryn.timeLimit` changes it, in milliseconds. With `false` the server waits as long as a call takes, and a program ends one by itself after a day. A call that failed because its process ended is never made again by itself, because the function may have written something already.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  duoryn: { compiler: 'tools/duoryn.mjs', processes: 4, timeLimit: 5000 },
})
```

**In a Rust server** a call begins on the thread of its request. Most end within a few microseconds. One that is not done after a millisecond, or that sleeps, is stopped there and begins again on a thread for long calls, while the first thread goes on with other requests. The function has changed nothing outside of itself by then, and what it printed is shown once. A call also ends when its visitor has left or the server stops. A function that took long begins there the next time. `duoryn.processes`, `duoryn.timeLimit` and the 1,000 calls that may wait count for these threads as they do for the program. A Rust Worker has one thread, where a call runs to its end, and Cloudflare's limit for the processor time stops one that takes too long.

**WebAssembly** runs in the thread that calls it. Other requests wait until the result is there, and nothing can stop a function that takes too long.

## A server in Duoryn

`fyrqo build --runtime duoryn`, or `runtime: 'duoryn'` for one of your [services](/docs/services), makes a server that is a Duoryn program. It has the public port. The build compiles your endpoints and pages to Duoryn where it can, and those are answered by the program alone. Everything else stays JavaScript in Bun beside it, and the program passes these requests on over a local socket. You write no Duoryn for it and set nothing: the same app builds for each runtime. [`fyrqo dev --runtime duoryn`](/docs/cli#development-on-the-runtime-of-the-build) develops on it too.

**`.duo` functions** are part of the program, so a call costs no more than one of your own functions. They take and give numbers, texts, flags, records, enums without values, `Option` and lists of these, as [everywhere](#values). A route stays JavaScript when its function takes or gives a `Map`, an enum whose variants hold values, a record or enum of another `.duo` file, or a record with an `Option` whose default is a value.

A `.duo` function that keeps numbers with `workspace` may use all of them but the last 512, from 8,387,584 on: there the server has its own. In an app with rate limits it has those from 6,290,432 on, with request ids, logs, metrics, traces or slow lines those from 6,158,336 on, and where a route writes to the console those from 6,150,144 on. Each process of the server has its own numbers, so a counter for all visitors belongs in a file or a database.

**Without JavaScript.** `backend: { javascript: 'refuse' }` stops the build when a route or a part of one would be left to the JavaScript, and names each with its reason. Without it the build lists them and goes on. Bun still starts the program, and makes the copies of routes with `revalidate`.

**With Rust in the app**, a [Rust server](/docs/rust-backend) is behind the program in place of Bun. It has your endpoints in Rust and everything of your TypeScript that Duoryn has no form for and Rust has. Bun is there only when code is left that [stays JavaScript](/docs/rust-backend#npm-packages). `dist/server/app` starts all of them, and needs no Bun when there is none of that code. What this page says of the JavaScript beside the program holds for the Rust server.

The build says what goes where, and why. For a route that calls code without a form through others, it names the first reason and where that is:

```text
Duoryn answers GET /, GET /api/hello, POST /api/orders, and sends the files of the app
JavaScript answers
  /cart: line 12: `<Await>` has no Duoryn form yet.
  /api/report/live: line 6: `ctx.db` belongs to the JavaScript, which has the connection. A route that uses it stays there.
  /api/report: line 5: `totals` (src/lib/report.ts, line 12) stays JavaScript, so what uses it does too: `Math.cosh()` has no Duoryn form yet.
Duoryn answers these too, up to what it has no form for. JavaScript answers a request that gets there
  src/routes/account/+page.tsx, line 31: This comes from `qr-code`, which is no TypeScript file of the app: the compiler has no code of it.
```

**A part without a form** keeps a route out of the program only when each request needs it. Does it stand on one side of a test, as in `{open && <Code />}`, `ready ? draw(it) : null`, `if (!order) return problem(…)` or the children of `<Show>`, the program answers all requests that take the other way. One that gets there goes to the JavaScript, which runs the route from its beginning. So the visitor sees the same page either way. The last list of the build names these places. In a route that does something, such as a call of a `.duo` function with an effect, there is no second run, and all of it stays JavaScript.

Start it as every build: `bun dist/index.js`, or `dist/server/app` with Rust in the app, `fyrqo start` or `fyrqo preview`. That process starts the program and the JavaScript, starts again what stops, and ends both with itself.

**What the program can answer itself.** An endpoint in `+server.ts` whose code and input checks have a form in Duoryn, functions from `.duo` files included. Some things hold for every request, and then the JavaScript answers all routes: `codecs` in `src/hooks.ts`, `src/plugins.ts`, sessions in a store, and a few options of `server`, such as a log writer of your own. The build names them, and says that `--runtime ts` answers such routes faster. A list of routes given at the start (`--include`, `--exclude`) leaves all of them to the JavaScript too: give it to the build. In an app with pages, a browser that opens an endpoint itself gets a page for an error, which the JavaScript draws; so an endpoint that changes something is left to it whenever a browser asks.

An answer is `json()`, `Response.json()`, [`problem()`](/docs/openapi), `new Response()` with a text or without a body, `redirect()`, or an error that is thrown. A function of yours may make it, as in `return missing(id)`. Its headers stand there as an object, `{ status: isNew ? 201 : 200, headers: { 'cache-control': 'no-store' } }`, or come from `new Headers()`, which the code may fill with `set()` and `append()`. They may change after the answer is made, `res.headers.set('x-total', total)`, also in a function that is given it: `return withCors(json(rows))`. When something else still uses that answer, JavaScript keeps the route. With `set-cookie` among them, or a value outside of ASCII, the JavaScript answers. The status may be worked out, that of `problem()` only as a choice between numbers. Of the request it reads parameters, the query, single headers, the checked body, and single cookies with `cookies.get('theme')`. A [`search` schema](/docs/routing#search-params) is checked in the program, for endpoints and pages: `ctx.search` and `props.search` have its types. A query that does not fit goes to the JavaScript, which puts in the defaults or answers 400. `ctx.locale` is the language of the request, or that of the app. It sets cookies with `cookies.set('theme', theme, { maxAge: 3600 })` and ends them with `cookies.delete('theme')`: the name and the options stand in the code, and the value and `maxAge` may be worked out. `ctx.setHeader('x-shop', name)` sets a header of whatever answer follows, also of an error. An endpoint that reads a cookie after it has set it stays JavaScript for now.

**Pages.** A page is compiled with its layouts, and the program sends the same HTML as Bun, to the byte: the `loader`, `head` as an object or a function, your components with their properties and children, lists, conditions, `<For>`, `<Show>`, `<Suspense>` and `<ErrorBoundary>`, `class` and `style` in all their forms, and [islands](/docs/islands). An island is drawn with the first values of its signals and starts in the browser as it does with Bun. The page itself may be one. Of a page that [only the browser draws](/docs/rendering), `ssr = false`, the program sends the data of its `loader` and its `+loading` page. The loader reads what an endpoint reads, and may set cookies and headers. It may answer itself, as in `return redirect('/login')` or `throw notFound()`. [`<Image>`](/docs/images) finds its files, its loader and the page's main image as with Bun. [Custom elements](/docs/elements) get their scripts as with Bun, and `<style>` and `<script type="application/ld+json">` may hold a text that is worked out. A page stays JavaScript when each request needs a part of it without a form: one with `<Await>`, attributes that are spread or a component of a package, for an island that reads a store without [`scope: 'browser'`](/docs/state-management) or changes a signal while it is drawn, or whose only child is a component that may draw nothing (`{open && <b />}` is fine). So does a page with a component that waits in a `<Suspense>`, or anywhere when there is a [`+loading` page](/docs/loading-states): visitors see something else meanwhile. A component may be a value: `const Icon = icons[name]`, `<props.icon size={3} />`, or a function inside of another one. An element may be one too, in a property, a variable, a list or a table, and code may ask for it with `props.icon ?? <Star />`, `{ icon = <Star /> }` or `props.icon && <b>{props.icon}</b>`. In Duoryn an element is its HTML. So the JavaScript draws a page that has to tell two things apart whose HTML is empty: `null` from a property that is left out, or `<></>`, `[]` and `true` from no element. A `loader` may wait. [Reader preferences](/docs/persistence#reader-preferences-preference) are attributes of `<html>` as with Bun, and components and islands may read them. A `loader` or a `head` that reads one keeps its page in the JavaScript. [`app.trailingSlash`](/docs/routing#trailing-slashes) holds as with Bun: the program knows both forms of an address, and the JavaScript sends a visitor from one to the other. A prerendered page is a file, which the program sends. A page that calls a `.duo` function with an effect therefore stays JavaScript.

**Repeated requests.** A route with [`idempotent`](/docs/sessions#idempotency-keys) runs in the program. A request with an `Idempotency-Key` goes to the JavaScript, which keeps the first answer for a repeat.

**A page and an endpoint at one address.** `+page.tsx` beside `+server.ts` works as on the other runtimes: the page answers a browser, and the endpoint answers the other methods and whoever does not ask for HTML. When only one of the two has a form in Duoryn, only that one is compiled. The build names the other: `/orders (the endpoint): …`. With `api.version` both stay JavaScript.

**Route files that hand on others.** `export { list as GET } from '../features/orders.ts'` and `export { AccountPage as default } from '../features/account.tsx'` compile too, with the code of the other file. Such a component takes `data`, and as a layout `children`. An island of another file, a component imported under a name in lower case, and a handler that is a `route()` there stay JavaScript.

**Functions with `ctx`.** A function that takes the context, such as `currentUser(ctx)` or `idOf({ params })`, is one of the program too, from any file. Give it the type `RequestContext`, and `ctx` itself as the argument. One may also take a part of it: `bearer(ctx.request)` with a `Request`, `basketOf(ctx.cookies)` with `Cookies`, and `userOf(ctx.session)` with a `Session`. `Cookies` and `Session` are types of `fyrqo/router`. What it does to the answer counts as if the endpoint did it: a header, a cookie, and a cookie that it read, which makes the answer the visitor's own. It may throw `redirect()` and `error()`. JavaScript keeps the route when such a function keeps `ctx` in a variable, when a request may read its body twice, with these functions counted, when one function sets a cookie that another one reads, and when an `after` hook calls it.

**Hooks.** `before` and `after` in [`src/hooks.ts`](/docs/middleware) run in the program too. A `before` hook reads what an endpoint reads, adds values with `return { locals: { user } }` or `{ locals: { ...(user ? { user } : {}) } }`, sets headers with `ctx.setHeader()` and cookies with `ctx.cookies`, and answers in the place of the route with `return json(…)` or `throw error(401)`. Endpoints, loaders and the hooks after it read `ctx.locals.user`. A route that reads a cookie which a hook sets stays JavaScript alone: read the value from `ctx.locals` instead. An `after` hook reads the status and the headers of the answer and changes its headers. Both may use `ctx.requestId` and `ctx.route.id`. `handle` runs around them, with `await resolve(ctx)` once in its middle: `const response = await resolve(ctx)`, in no other block, and `return resolve(ctx)` wherever it goes on without a change. `handle` and a `before` hook may also write `ctx.locals.started = performance.now()`. When one of your hooks has no form, the JavaScript answers all routes, and the build names the line and the reason: a hook that asks another server, reads a cookie which one before it sets, calls a `.duo` function with an effect, or hands on `{ locals }` whose names are not known there, an `after` hook that throws or reads the body, and a `handle` with `resolve()` in a `try`.

**Pages of errors.** The program draws your [`+404.tsx` and `+error.tsx`](/docs/error-handling) in their layouts, with their loaders, when a page throws `notFound()`, `error(403, '…')` or another error with a status, and for an address without a route. An app without such pages gets the plain one, and a request that does not ask for HTML gets JSON. An error without a status, as in `throw new Error('…')`, goes to the JavaScript, which writes it to the log with its stack. A `head` of such a page may be a function of the error, `({ data }) => ({ title: 'Error ' + data.status })`. The JavaScript also draws an error page that is an island, which the build names then, and that of a page beside a layout whose loader the error page does not share. Of the addresses without a route it answers those with percent signs, those in an app with versions of its API, and all of them when a layout around the error page has a guard, `before` or `after`.

**Guards.** The `guard`, `before` and `after` of a [layout](/docs/sessions#guards), a page or an endpoint run in the program as well, in the order that they have in JavaScript. One without a form keeps only the routes below it in the JavaScript. Where a guard lets a visitor in, the program answers by itself. A visitor who is refused gets the answer from the JavaScript, which writes the refusal to the [audit log](/docs/sessions#audit-events) and has the error pages.

**Hooks of a method.** `route({ before, after })` runs in the program: `before` behind the checks of the input, which it gets too, and `after` around the handler. Write the lists there, as `before: [member]` or as the name of a list in the same file. A `...docs` behind them could bring another list, so the route then stays JavaScript. It does as well where an `after` hook reads or deletes a header, or gives another answer, while the handler sets headers or cookies on `ctx`: those come to the answer only after these hooks.

**Logs and request ids.** With [`logs()`](/docs/deployment#access-logs) the program writes the line of each request that it answers, and the JavaScript those of its own. Both are the same but for `"runtime":"duoryn"`: the time, the route, the visitor's address behind your proxy, and `[redacted]` in place of secrets. An unexpected error is a line `{"error":{…}}` there too, without a stack. With `requestId()` an answer, `ctx.requestId` and the log have one id. A log writer of your own (`write`) keeps all routes in the JavaScript.

**Sessions.** The program opens the cookie of a [session](/docs/sessions) itself, with the keys in `SESSION_SECRET`. Guards, hooks, loaders and endpoints read it: `ctx.session.get('user')`, `has()`, `isNew`, `id` and `authAge()`. The type of each value has to be known, as [`SessionData`](/docs/sessions) says it. Code that signs in and out runs there too: `regenerate()`, `set()`, `delete()` and `destroy()` in endpoints, page actions, loaders, `before` hooks and the functions that they call. The program seals the cookie with the first key, so a visitor stays signed in on any runtime of the app, and it writes the audit events `session.regenerated` and `session.destroyed`. It also renews the cookie of a visitor who has been there for a while. These stay JavaScript: `regenerate({ owner })` and `destroy({ everywhere: true })`, a name that is worked out, as in `session.set(name, 1)`, a change in an `after` hook, and a loader that reads the session while another loader of the page changes it. The JavaScript also answers a request whose cookie can't be read, whose session has an `owner`, or whose value is of another type than you said. Sessions with a `store` keep all routes in the JavaScript.

**Languages.** In an app with [`i18n`](/docs/i18n) the program finds the language of a request by the same rules: the address, the cookie, what the browser asks for, or the domain. Pages, components, loaders and endpoints say their texts in it. All translations are part of the program. Texts with values and elements in them have a form, and so have `message`, `resolveMessage`, `plural`, `select`, `locale`, `locales`, `localesFor`, `localeRoute` and `formatLocale` of `fyrqo/i18n`, links and redirects, the translated `title`, `description` and `meta` of a page, its links to the other languages, and the texts of islands. The forms of `plural` and `select` stand in the code. The JavaScript answers when a visitor is sent to the page in their language, for a page that is not published in it, for `resolveMessage` with a catalog of your own, and in an app with `neutralPaths` or `persistCountry` whenever the address does not name the language.

**Rules.** [Route rules](/docs/routing#route-rules) of the config, a layout, a route or a method have a form when they set `headers`, `cors`, `bodyLimit` or `cache`. The JavaScript answers a preflight request and refuses a body that is too long.

**Rate limits.** The program counts for the [rate limits](/docs/sessions#rate-limits) of the config, of layouts, routes and methods. All its processes and the JavaScript beside it share one count, so a visitor has the same limit whoever answers. The JavaScript refuses a request that is over a limit. It does all the counting for a limit with `key: 'session'`, for one of the config that holds for some addresses of a route only, in an app with `api.version`, and with another `data.kv` than the memory. Then the routes with such a limit stay JavaScript.

**Rules that stay JavaScript.** A route with a `timeout` that calls another server or a `.duo` function stays JavaScript, which sends the 504 in time. One that waits for nothing is never late on any runtime, so the program answers it. A route stays JavaScript when a rule of the config holds for some of its addresses only, such as `/users/me` for `/users/[id]`, and when a header rule names one that the answer has itself, such as `Cache-Control`.

**For every answer.** The program follows the plugins `etag()` and `compression()`, with the same tags and the same choice between Brotli and gzip as Bun, and [`api.version`](/docs/openapi#versions): a request with `Api-Version: 2` gets the endpoint in `v2/`. It has one level of compression. A route whose Content Security Policy has a nonce (`security.cspNonce`) stays JavaScript. An app that sets `encodings`, a `dynamic` level or a pattern for `types` that Duoryn has no form for keeps all routes in the JavaScript. With `profile()`, a request that has the profile token goes to the JavaScript, which measures it. With `slow` the program writes the line of each slow answer of its own, without phases. An endpoint in a version's folder stays JavaScript for requests by the header when a rule of the config names its other address.

**Answers that are kept.** The JavaScript makes and keeps the copies of a page or a `GET` endpoint with [`revalidate`](/docs/rendering#cached-and-refreshed-revalidate). The program gives out the fresh ones itself, so nothing of such a route needs a form in Duoryn but the guards and hooks in front of it, which run for each request. The first request and the second for a copy go to the JavaScript, and so does each one for a copy that is stale. When `revalidatePath()` or `revalidateTag()` returns, the program has lost the copies too. The JavaScript gives out all of them with a `cache.store` of your own, for a route with `tags` in an app that purges a [CDN](/docs/caching), for an endpoint in an app with `api.version`, for a `route()` with `before` or `after` of its own, at an address with both a page and an endpoint, for an address of more than 200 bytes, and behind a Rust server. It answers a request whose hooks set a cookie, or say that the answer is `private` or `no-store`, and it has the other methods of the route and the `action` of the page.

**The start.** `init` in `src/hooks.ts` runs in the JavaScript, and the program answers nothing of the app before it has ended. What `init` changes in `env` is not seen by the program, which reads the variables that the server was started with.

**Checked input.** A [contract](/docs/openapi#contract-first) and `route()` with schemas compile. The handler takes its input as `{ body }`, as `{ body: { title } }` or under one name, as in `input.body`. One that hands on `input` as a whole stays JavaScript. [`paginate()`](/docs/openapi) is one of the program too, when its argument is written out as `{ items, cursor, limit }`; `stream()` and `file()` of `fyrqo/openapi` are not. A method `OPTIONS` of your own compiles beside the others of its route. An endpoint may show all that was sent, as in `json(body)`. Where a visitor sends fields that the schema does not name, the JavaScript answers that request, as only JavaScript has them. `security`, `deprecated` and `sunset` hold in the program too: a request without the credential gets its 401 from the JavaScript.

**A body without a schema.** `await request.json()` and `await request.text()` have a form in an endpoint, once in each request. Say what the JSON is, as in `const { name }: Order = await request.json()` or `(await request.json()) as Order`. The program checks that it is so. A body that is something else, or no JSON, goes to the JavaScript, which gives the same answer as on Bun. `await request.formData()` has a form as well, with `get`, `getAll` and `has`. A form with a file goes to the JavaScript, so `form.get('name')` is a text or `null` here. A body that a hook reads stays JavaScript.

**Forms of pages.** The program runs the [`action` of a page](/docs/data-loading) that has a form in Duoryn, also when the page itself stays JavaScript. It answers by itself where the action ends with `redirect()` or another `Response`, and it draws the page with the `form` that the action returned. The JavaScript draws the page of an error, a page that has no form in Duoryn, one that is an island itself, and one whose loader reads a cookie that the action may set. The build names such a page as `POST /path: the page behind it`. The JavaScript runs the action once more for that, unless the action has changed something: then it gets the outcome from the program, and nothing is done twice. What an action returned goes to the page as JSON, so one that returns a `Date`, a `Map` or a list with `undefined` in it stays JavaScript. An action that `route()` or `implement()` makes stays there too, and so do all actions when a Rust server is behind the program.

**Addresses.** `ctx.path`, `url.pathname`, `url.search`, `url.href`, `url.origin`, `url.host`, `url.hostname`, `url.port` and `url.protocol` have a form. The whole `url` and its `searchParams` may be given to your functions and components, as in `<Menu url={props.url} />`. The host is the one of the request. One in an unusual form, such as with capitals or an IPv6 address, goes to the JavaScript. Your code may make addresses and queries of its own too: `new URL('/orders', url)`, `URL.canParse(text)`, `new URLSearchParams({ q, page })`, `next.searchParams.set('page', '2')`, and `for (const [name, value] of params)`. For an address that is written in an unusual way, the JavaScript answers.

**Your own functions** compile with the endpoint or page that calls them, in the same file or another one. An `async` function does where each call of it has `await` in front, as in `const user = await load(id)`, or stands behind `return`. `Promise.all()` has a form too ([calls to other servers](#a-server-in-duoryn)). A promise that you keep for later, `.then()` and an async function that calls itself leave the endpoint to the JavaScript.

**Lists, objects, maps and sets** may be built up in place: `rows.push(row)`, `rows.sort(byName)`, `rows.reverse()`, `rows.splice(at, 1)`, `const next = queue.shift()`, `day.setDate(day.getDate() + 7)`, `sums[kind] = (sums[kind] ?? 0) + 1`, `(byKind[kind] ??= []).push(row)`, `groups.get(kind)?.push(row)`, `seen.add(id)`. The list of a group may be taken out of its `Map`, made when there is none, and put back in the lines that follow. So may what is inside: `order.address.city = city`, `grid[y][x] += 1`, `for (const line of order.lines) line.total = line.price * line.count`, and `const row = rows[i]` or `const group = groups.get(kind)` with `group.count += 1` behind it. That works on what is made in the same block, as in `const rows: Row[] = []`, `new Map<string, Row>()`, `structuredClone(row)`, `rows.map((row) => ({ ...row }))` or `await request.json()`, until it is given to something else. Where two names have one object, JavaScript shows a change in both, so such code stays JavaScript.

**What of TypeScript has a form**, in endpoints, pages and your own functions:

- Values that may be missing, where `null` and `undefined` stay two things. Trees, whose objects hold others of their own type (`interface Comment { replies: Comment[] }`). Unions of texts and numbers with `typeof`, and unions of objects that a field like `kind` tells apart. An object has the fields of its type. Where only the JSON of a value is shown, the two sides of a choice need no type in common: `json(row ? [row] : [])`, `json(ok ? { user } : { error, details })`. A field that may be left out (`price?: number`) can be spread over another one, as a change over a row (`{ ...row, ...patch }` with a `Partial<Row>`) or options over their defaults, and such an object can be filled step by step (`if (name) patch.name = name`). `Object.keys()`, `Object.entries()`, `Object.values()`, `in` and the JSON have the fields that are there, in the order of JavaScript. A field that may be `undefined` as well stays JavaScript there.
- `{ ...(note && { note }) }`, `const { id, ...rest } = row`, which keeps fields of an outside object that its type does not name, as JavaScript does, and a `reduce()` that fills an object or a list.
- `sort()` and `toSorted()` by numbers, `(a, b) => a.price - b.price`, or by texts, `(a, b) => (a.name < b.name ? -1 : 1)`, with several of them behind `||`. What it sorts by, and which way, may be known only when the request comes: `rows.toSorted((a, b) => (a[key] < b[key] ? -1 : 1) * (down ? -1 : 1))` with `key: 'name' | 'city'`. The comparison may have a name, `rows.toSorted(byName)`, or stand in a table of the same file: `const ways = { name: byName, price: byPrice }` and `rows.toSorted(ways[by] ?? ways.name)`. An order by `localeCompare()` stays JavaScript.
- A list of texts and numbers, `[row.id, row.name].join(',')`.
- Functions in a table or a list: `const ops = { add: (a: number, b: number) => a + b, … }` with `ops[op](4, 2)`, and `rules.every((rule) => rule(row))`. All functions of one table take and give the same types.
- A choice whose value nobody takes: `open ? add(row) : skip(row)`, `row.open && out.push(row)`.
- `title.normalize('NFD').replace(/[\u0300-\u036f]/g, '')`, a text without accents, as the address of a page needs it. A text with letters that Duoryn does not take apart as JavaScript does, such as Korean, is answered by the JavaScript.
- `findLast()` and `reduceRight()` whose function does not ask for the index, `Object.assign({}, a, b)`, and values that change places: `[a, b] = [b, a]`.
- `try`, `catch` and `finally`, where no `return`, `break` or `continue` leaves a `try` that has a `finally`.
- Your own classes of errors, also from another file: `class NotFound extends Error`, one that extends another of yours, fields as parameters (`readonly status: number`), as properties or set in the constructor, and `name`. `error instanceof NotFound` finds them, and `error.status` has its type behind that test. `HttpError` is what `error()` throws. An error may stand in a variable, come from a function, and go to one: `catch (e) { return answered(e) }` with `answered(e: unknown)`. It has its `name`, its `message` and its text, `String(e)`. A class with methods, getters or a `cause`, `error.stack` and `json(error)` of a whole one, stay JavaScript.
- Your own classes, `new Orders(rows)`, also from another file: a constructor, fields, `#private` ones too, methods, getters and `static` methods, which may be `async`. The program knows an object of a class by its fields and methods. To send one or to copy it, make an object of what you need: `json({ id: cart.id, total: cart.total })`. A class that `extends` another, has type parameters, or has a method that sets a field of `this` stays JavaScript.
- Objects with functions, also from another file and one in another: `const users = { find(id: number) { … }, count: () => rows.length }`, called as `users.find(id)`, given on as in `ids.map(users.find)`, and with `this.all()` in a method. So are those that a function makes, `const repo = makeRepo(rows)`, there without `this`. An object that your code changes while the server runs, `users.find = …`, stays JavaScript, and so does code that takes one as a whole, `json(users)` or `{ ...users }`, when a method of it says `this`.
- `RangeError`, `TypeError` and the other classes of errors that JavaScript has, thrown and found with `instanceof`.
- `import * as prices from './prices'` whose names are read one by one, as in `prices.total(rows)`.
- An `enum` whose values stand in the code, with what JavaScript makes of it: `Kind[0]`, `Object.values(Kind)`.
- Tuples, objects used as tables (`Record<string, Row>`), `Map` and `Set` with texts or numbers as keys, `Object.entries()`, `Object.fromEntries()`, `Object.groupBy()`, `Map.groupBy()`, `Array.from()`, `key in table` and `delete table[key]`.
- What a change gives: `rows.filter((row) => !seen.has(row.id) && seen.add(row.id))`, `rows.reduce((all, row) => all.set(row.id, row), new Map())`, `new Set(ids).add(id)`, `if (open.delete(id))`, `const size = list.push(row)` and `const cut = list.splice(1, 2)`. The callback of `map`, `filter`, `some` and the like may change a list, a `Map` or a `Set` of the function around it.
- A field that a value names, where its type lists the names: with `state: 'open' | 'closed'`, `counts[row.state]++` and `lists[row.state].push(row)` on `{ open: 0, closed: 0 }` and the like.
- The function of `text.replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all)`, written there or with a name, with the match and the groups that every match has.
- Functions as values: callbacks with a `return` anywhere but in a loop, functions that you hand to a component, and functions inside others, which may call themselves or change a variable, a list or an object around them, but not both. Rest parameters, `(...prices: number[]) =>`, of a function that its file only calls. Type parameters, where each call makes clear what they are.
- Assignments that give a value, `while ((row = next()) !== null)` or `return (seed = step(seed))`, where nothing beside them in the expression reads the variable.
- `BigInt` with all of its operators, bit operators on numbers, `**`, `Math.max(...list)`, `Number.isFinite()` and the like, `parseInt(text, 16)` and `number.toString(16)`, where whole numbers up to 2^53 run in the program. `Math.sin()`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `exp`, `log`, `log2`, `log10` and `hypot` are exact but for the last digit or two, in which Bun and Node differ from each other too.
- Dates: `new Date(value)`, `new Date(2026, 0, 31)`, `Date.now()`, `toISOString()` and the methods that read or set a part, in UTC and in the time zone of the server. A text with a time and no zone, as in `new Date('2026-01-31T10:00')`, goes to the JavaScript. `Intl.NumberFormat`, `Intl.DateTimeFormat`, `Intl.DisplayNames`, `toLocaleString()` and `fyrqo/fmt` with options that stand in the code, in each language that Bun has. The build works out what they need.
- `JSON.parse(text)` with its type, as in `const saved: Saved = JSON.parse(text)`, `JSON.stringify(value, null, 2)`, `atob()`, `btoa()`, `encodeURIComponent()`, `decodeURIComponent()`, `encodeURI()`, `decodeURI()`, `charCodeAt()`, `codePointAt()`, `String.fromCharCode()`, and `normalize()` of a text in ASCII. Where JavaScript throws an error for the text, it answers the request.
- Bytes: `new TextEncoder().encode(text)`, `new TextDecoder().decode(bytes)`, `Uint8Array`, `Buffer.from(text, 'base64')`, `crypto.getRandomValues()`. Hashes with `crypto.subtle.digest()`, and HMAC with `importKey()`, `sign()` and `verify()`. From `node:crypto` there are `createHash()`, `createHmac()`, `randomBytes()`, `randomUUID()` and `timingSafeEqual()`, with `update()` and `digest('hex')` in the same chain, or one after the other on a variable. A loop of `update()` stays JavaScript. The name of the hash stands in the code: SHA-1, SHA-256 or SHA-512. Another one stays JavaScript.
- Regular expressions, with the same limits as [in Rust](/docs/rust-backend#portable-ts), and their groups with names, as in `found.groups?.year` and `const { year, month } = found.groups`.
- `value as Type` and `value!`. The program checks that they are true. When they are not, the JavaScript answers.
- [Stores](/docs/state-management) with `scope: 'browser'`, which begin on the server with their first values.
- Code that asks where it runs: `typeof window`, `localStorage` in a `try`.

**Values of a package**, such as `import { bsc } from 'viem/chains'`, and constants that only JavaScript can work out: the JavaScript says once at the start what they are, and the program keeps that. It works for what JSON can hold. Functions of a package stay JavaScript.

**The environment.** `ctx.platform.env.API_URL` and `process.env.API_URL` read a variable of the server, in your functions and constants too. [Public variables](/docs/server-and-browser-code#environment-variables), such as `import.meta.env.FYRQO_PUBLIC_MODE`, are part of the program from the build.

**The console.** `console.log()`, `info`, `debug`, `warn` and `error` write to the output of the server, the last two to standard error. An object or a list is written as JSON, where Bun has its own form for them. The lines of a request are written when its answer is there, so that each is in the log once, also when the JavaScript has to answer. A request that crashes, or is stopped because it takes too long, leaves none of them. More than 64 KB of lines in one request are written earlier. An event of [`ctx.audit()`](/docs/sessions#audit-events) is such a line too. With `audit` in `src/hooks.ts`, or with `telemetry()`, the JavaScript keeps the routes that write events.

**Calls to other servers.** Endpoints and loaders ask other servers with `fetch()`. The rules are those of the other runtimes, from [`server.fetch`](/docs/config): the time limit, the largest answer, the redirects and the hosts that are allowed. A call that waits holds up no other request.

```ts title="src/routes/api/user/+server.ts"
import { type EndpointHandler, error, json } from 'fyrqo/server'

interface User { name: string; roles: string[] }

export const GET: EndpointHandler = async () => {
  const answer = await fetch('https://users.example.com/me')
  if (!answer.ok) throw error(502, 'The user service does not answer.')
  const user: User = await answer.json()
  return json({ name: user.name, admin: user.roles.includes('admin') })
}
```

- The method and the names of the headers stand in the code. The address, the values and the `body`, a text, may be worked out. Of the answer there are `status`, `ok`, `headers.get('etag')`, `text()` and `json()`.
- `const [user, orders] = await Promise.all([fetch(a), fetch(b)])` sends both at the same time. In the list may also stand functions of the app that ask no other server, and `Promise.all(rows.map((row) => priced(row)))` runs one for each row. An endpoint with two functions in the list that each call `fetch()` stays JavaScript.
- Give the JSON its type to read a part of it, as above or with `as User`. The program checks that the JSON has this type. Where it has not, the JavaScript answers the request, so that the result is the one of the other runtimes. JSON without a type can be passed on: `json(await answer.json())`. Code may also ask whether there is any: `if (!order) return json(null, { status: 404 })`.
- What another server sends may have more fields than its type. `json(user)` sends them all, as in JavaScript, also when a function of yours gives the object, alone, in a list or in another object: `json({ user: await userOf(id) })`. They stay with it through `filter()`, `sort()`, `{ ...user, seen: true }` and `user.name = 'Ada'`, and an island gets them too.
- Some servers and answers are for the JavaScript, which then runs the endpoint once more: a server without TLS 1.3, an answer that is compressed with Brotli only, a name that is not found, an address in an unusual form. That is only possible as long as nothing was done that must be done once. So after a `POST`, `PUT`, `PATCH` or `DELETE` a second call leaves the endpoint to the JavaScript from the start, and so does reading a part of the JSON of such an answer.
- A time limit of a call is `signal: AbortSignal.timeout(2000)`, beside `server.fetch.timeoutMs`. Another `signal`, `fetchPublic()` and an app with `server.fetch.connectionsPerHost` stay JavaScript.

**Texts** are as in JavaScript, whatever is in them: `length` and the positions in `slice()`, `indexOf()` and `name[0]`, `padStart()` and `padEnd()`, `toUpperCase()` and `toLowerCase()`, `name < other`, and `sort()` of a list of texts. JavaScript counts an emoji as two. Where code cuts one in half, as `slice(0, 1)` does with `🎉`, the program lets the JavaScript answer that request. The same holds for a regular expression that counts single characters, `/^.{1,20}/`, and for a text with an emoji only. With the flag `u` the program answers those too. The JavaScript then begins the endpoint again, so nothing may have been done yet that must be done once. An endpoint that cuts a text *after* it has changed something, on another server or with a `.duo` function that sends or writes, stays JavaScript. Cut the text before the change, and it compiles.

**Files.** The program also sends the app's files itself: scripts, styles, images, and what is in `public/`. It does so in every app, whatever holds for its routes, because no code of the app runs for a file. They have the headers that the JavaScript would send, from `server.static`, `security` and `headers` in the config. Files of up to 64 KB are in the memory of the program from its start, as many as fit into a sixty-fourth of what the machine or the container has. It still looks at the file for each request, so one that you replace is sent at once. [Prerendered](/docs/rendering) pages and endpoints are such files too, so a site that is made at the build is sent by the program alone. In an app with [`i18n`](/docs/i18n) the program finds the file in the language of the visitor. Only with `routing: 'domain'` the JavaScript sends the prerendered pages. With [`compression()`](/docs/caching#compression) the process beside the program compresses a file when the first visitor asks for it, and puts the copy where the program finds it: from then on the program sends that. Left to the JavaScript are a part of a file (`Range`), addresses with an escape such as `%20`, prerendered endpoints whose address has no ending, and files that came after the start.

**How fast it is.** [Performance](/docs/performance) has the program beside Bun alone and beside the other runtimes, measured again for each minor version. A compiled route takes less time of the processor than on Bun, and so does a file. A route that is passed on takes more, as it goes through both. That is a lot for a route that does next to nothing, and little for one that asks a database. So this server is worth it when the busy routes compile.

JavaScript has one kind of number, and Duoryn is fast with whole ones. The compiler finds what is always a whole number: a variable that only counts (`i++`, `i -= 2`), the position in `map((item, i) => …)` and the length of a list. Counting the primes below 20,000 takes 0.65 ms as TypeScript in Duoryn, 0.5 ms as a `.duo` function and 0.46 ms in Bun, each with the request.

**When something fails.** A compiled endpoint that crashes stops one process of the program, and the others go on. The visitor gets a 500. One that never ends is stopped after `server.limits.requestTimeout`, with a 504. JavaScript that stops takes no compiled route with it. While it starts again, requests for it wait up to two seconds. A request that may have run already is not sent twice: a `POST` gets a 502 then.

**How many at once.** A request that waits, such as for the JavaScript or for the next part of a stream, holds up no other. `duoryn.waiting` is how many of them can wait for the JavaScript at once. Without it that depends on the machine or the container: as many as fit into a quarter of the memory, which is about 1,990 requests for each GB, and into half of the processes that the system allows (`ulimit -u`, the `pids` limit of a container), and at least 256. Past that, further ones get a 503 with `Retry-After` at once, and compiled routes are answered as before. Event streams count too, and leave one of eight places free, so that other requests find one. An open WebSocket takes none of these places, only two of the files that the system lets the server open (`ulimit -n`). An eighth of those stays free for requests, and the next WebSocket gets a 503. A request that waits for the app's JavaScript takes no process of the program: 3,000 open streams took 38 MB in all, in the program and the JavaScript together. Its place is free again when the code has ended, also when the visitor left before. An upload of more than 64 KB and what waits for a Rust server behind the program take a process and about 135 KB each, and that is what the limit without an option reckons with.

The app's JavaScript runs in [`server.workers`](/docs/deployment) processes beside the program. Without a number there is one for each processor, and a single one when the program answers every route itself: only pages of errors are left to it then, and a small server needs a fraction of the memory. A route in JavaScript that calculates for long gets [processes of its own](/docs/deployment#capacity), so that the others do not wait for it.

`duoryn.workers` is how many requests can compute at once: one for each processor of the machine that the server runs on, and at least 8, or what you set. More only take the processors from each other. Long calculations do not hold them all: a route that usually needs a processor for more than a millisecond is slow, and on a full machine the quick ones keep at least half of the processors. What the JavaScript answers and the calculations share the rest. So many calculations run at once as there is room for, one of each route always, and the others wait in turn for [`server.queueTime`](/docs/deployment#capacity) at most. A calculation that never ends is stopped when its time is over. With `reserve: 0` all of them run at the same time.

Small JSON on 64 connections, on a virtual machine with 4 processors for the server. Beside it, other connections ask for a calculation of 100 ms all the time (the median of three runs):

| Connections with calculations | Small answers a second | Slowest 1% of them | Calculations a second |
| --- | --- | --- | --- |
| none | 150,000 | 10 ms | |
| 4 | 103,000 | 10 ms | 16 |
| 16 | 101,000 | 10 ms | 16 |
| 64 | 100,000 | 10 ms | 17 |

The [workers](/docs/deployment#capacity) of the server are the processes with the JavaScript, as with `--runtime ts`. The program keeps [`server.reserve`](/docs/deployment#capacity) as the other servers do: while the machine is full, new requests wait and those that run go on. A request that waits holds no worker. All that wait start together every 10 milliseconds, so under full load the slowest 1% of small answers took about 10 milliseconds, measured with 64 connections on four processors. There were 15% fewer of them than with `reserve: 0`.

**Where it runs.** On the systems with a native form in [the table above](#where-they-run), as a server or in a container. On the other systems, and on hosts such as Cloudflare, the build stops and names what works there: the TypeScript or Rust server, with your `.duo` files in the form for that place.

**What it can't do yet:**

- An event stream ends after a day at the latest.
- No TLS, HTTP/2, IPv6 or second address of its own: let a proxy in front do that.
- The headers of one answer take up to 32 KB, its cookies included, and a request body up to 1 GB. A compiled endpoint that sets more gives a 500, and an answer from the JavaScript with more a 502, with the reason in the log.
- `server.limits.connections` counts nothing here.
- A header whose value has a control character is an error, where Bun sends it as it is and the client refuses the answer.
- With [`metrics()`](/docs/deployment#health-readiness-and-metrics) the program counts what it answers itself, and a scrape has the counts of both. More than 500 `buckets` leave all routes to the JavaScript.
- With [`telemetry()`](/docs/deployment#tracing-opentelemetry) the program makes the span of each answer of its own, and the server that starts it sends them and the counts to the collector. An app that reads `platform.trace` in a route keeps that route in the JavaScript.

### Objects of packages

An object from a package, such as the client of a database, is JavaScript, and so is each route that uses it. A package can bring the same object in Duoryn as well. Then the program calls it itself, without the JavaScript and without a request between them. In your app nothing changes: write `await ctx.platform.env.DB.collection('users').get(id)` with [`bindings`](/docs/server-and-browser-code#objects-in-ctxplatformenv) in the config, or import the object from the package or from a file of yours that makes it.

The package says so in its `package.json`:

```json title="node_modules/shelf/package.json"
{
  "name": "shelf",
  "fyrqo": {
    "native": {
      "duoryn": "./native/shelf.duo",
      "exports": ["DB"],
      "parts": ["collection"],
      "asks": ["collection.get"],
      "calls": ["collection.remove"]
    }
  }
}
```

- `exports`: what the package exports of the object. A function that gives the object when it is called without arguments counts too: `export const DB = shelf<Schema>()`.
- `parts`: the methods and properties that give a part of the object at once, as `DB.collection('users')` and `DB.guests` do. Everything else gives a promise.
- `asks`: the methods that change nothing. Only after these the JavaScript may do the request again when the program can't go on.
- `calls`: the other methods that the file has. A method in neither list leaves its route to the JavaScript, and the build names it. Without `calls` the file is asked for every method.

The file has one function, which gets the path of the method and the arguments of each call as JSON, here `collection.get` and `[["notes"],["first"]]`. A property has an empty list there: `DB.guests.pass(token)` is `guests.pass` and `[[],["…"]]`:

```duoryn title="node_modules/shelf/native/shelf.duo"
fn call(path: Text, given: Text) -> Result<Text> uses files {
    let args = fromJson<List<List<Text>>>(given)?
    let file = "data/" + args[0][0] + "-" + args[1][0] + ".json"
    if path == "collection.get" { return Ok(readText(file).getOr("")) }
    if path == "collection.remove" {
        let _ = deleteFile(file)
        return Ok("")
    }
    return Err("there is no " + path)
}
```

- `Ok` has the result as JSON, and an empty text for `undefined`. `Err` has the message of the error that your code catches.
- `call` is entered again while an earlier call of the same process waits for its answer. So a connection in a variable of the file belongs to one call at a time: keep a list of them, take one out for a call and put it back after the answer. With one for all, a request can read the answer of another.
- Every function of the file that is not `private` needs parameters and a result that JSON can hold. Otherwise the package stays JavaScript, with a line in the build. In a check of your package, build an app with [`backend: { javascript: 'refuse' }`](#a-server-in-duoryn), which fails then.
- An empty `Err` leaves the request to the JavaScript for a method in `asks`. After any other method it is an error, since the change may be made already.
- The types of the package decide the shape of the result, and the program checks it. `json(user)` sends all that came.
- The calls of one `Promise.all()` run one after the other, and all of them run, also when one fails.
- These leave a route to the JavaScript: the object as a value, `error.code` of a caught error and an argument that JSON can't hold such as a `Date`. So does a file that needs a newer Duoryn than the one of your app. The build names each.

## When it is worth it

Not for speed alone. The arguments and the result cross as JSON, and one call after the other is faster in JavaScript in all of these. Milliseconds for one call:

| Function | JavaScript | Program | WebAssembly | In a Rust server |
| --- | --- | --- | --- | --- |
| Doubles a number | below 0.001 | 0.007 | 0.003 | 0.0006 |
| Adds up 1,000 records | 0.001 | 0.09 | 0.09 | 0.16 |
| Adds up 20,000 records | 0.02 | 1.6 | 1.9 | 5.2 |
| Sorts 20,000 records | 4.0 | 5.1 | 5.6 | 13 |
| Makes the HTML of a table with 1,000 rows | 0.03 | 0.13 | 0.17 | 0.28 |
| Counts the primes below 200,000 | 9.2 | 10.7 | 10.7 | 9.4 |

A Rust server is the fastest place for short calls and for calculations. With many records in one call it spends more time than the others on turning them into JSON and back.

With many calls at the same time the program has the other processors too. Counting the primes below 20,000 in 64 calls at once took 0.14 ms for each in the program, and 0.39 ms in JavaScript, which does one after the other.

WebAssembly in the browser and on Cloudflare is not faster than on Bun. In Chrome and in Cloudflare's runtime on the same machine, adding up 1,000 records took 0.12 and 0.13 ms, 20,000 records 3.1 and 2.9 ms, sorting them 6.9 and 6.7 ms, the table with 1,000 rows 0.24 and 0.25 ms, and the primes 10.6 and 10.7 ms. JavaScript was faster in each of them there too.

The table was measured one call after the other, with the same functions in both languages, on Bun 1.5.0 and Duoryn 0.10.0; the 64 calls at once with Duoryn 0.9.0 and up to 14 processes. The machine is a laptop with an AMD Ryzen AI 7 350 (16 threads). Measure your own function before you move it for speed.

What speaks for a Duoryn function:

- Exact integers, and types that are checked down to the JSON.
- As a program: files, network and databases, with permissions that the code states.
- As a program: work on several processors, while the server goes on with other requests. A long calculation holds up nobody.
- A mistake or an endless loop ends its own process and nothing else.

A very small call is slower in the program than in the other forms, because the way over the socket takes longer than the work.

## Limits

- A `.duo` file gives functions, not routes or pages. TypeScript is compiled to Duoryn only for the endpoints and pages of [a server in Duoryn](#a-server-in-duoryn).
- The arguments of one call to a program take up to 32 MB as JSON, and so does the result.
- As WebAssembly, each file that you import from is a module of its own, which is loaded once per process and takes about 13 MB of memory.
- How deep a function can call itself depends on the form. All of them end the call with an error when it is too deep.
- A function takes at most 16 parameters, and none of the type `Bytes` or with a type parameter.
- A file that a `.duo` file uses is found from its own folder, or as a package of the `duoryn.toml` there.
- Deno with single permissions needs `--allow-run` and `--allow-write` for the program, besides those of [the server](/docs/deployment).
