---
title: Server and browser code
description: What reaches the browser and what never does. Server-only modules the build enforces, public environment variables, required server variables, and a scan for leaked secrets.
section: Data & server
order: 2
---

# Server and browser code

Pages render on the server. Only [islands](/docs/islands) run in the browser, and the build keeps the line between the two: an island that reaches server code, or reads a server variable, fails the build with a message that says how it got there.

## What reaches the browser

Besides the HTML your pages render, the browser receives exactly this:

| What | How | Keep in mind |
| --- | --- | --- |
| Island code and everything it imports | JavaScript files under `/_fyrqo/` | Anyone can read these files. A module an island imports is public |
| Island props | JSON in the page's HTML | Pass only what the island shows. Props over 16 KB get a warning in dev (`app.islands.propsWarn` sets the size in bytes; `0` for never) |
| The state of [stores](/docs/state-management) used while rendering | JSON in the page's HTML | A store holds what the page shows, not what the server knows |
| Public environment variables | Their values, inlined into the code at build time | Only variables named `FYRQO_PUBLIC_…` |
| What [endpoints](/docs/data-loading#endpoints) return | The response | Choose the fields; don't return a database row as it is |

Nothing else. Loaders, actions, `head`, `search` schemas, middleware, endpoints and channels run on the server, and so does everything only they import.

### A page or layout file with an island

An island may stand in the same file as its page. The browser then gets the island and what it needs, and nothing else of the file: none of the page's options (`loader`, `guard`, `before`, `rules`, `cache` and the others), not its markup, its other exports or its comments.

```tsx title="src/routes/pay/+page.tsx"
import { signal } from 'fyrqo' // both
import { audit } from '../../lib/audit.ts' // server
import { euro } from '../../lib/format.ts' // both: the island uses it

export const after = [audit] // server
const LIMIT = 500 // both

function Amount() { // the island
  const n = signal(0)
  return <button onClick={() => n.value < LIMIT && n.value++}>{euro(n.value)}</button>
}

export default function Pay() { // server
  return <main><Amount /></main>
}
```

- **A statement at the top of the file** runs on the server. It runs in the browser too when it may change something the island uses: `labels.set('de', 'Preis')`, `LANGUAGES.forEach((l) => add(labels, l))` or `setLocale('de')`. So does a constant that nothing uses, such as `const stop = effect(…)`. The build follows the functions of your app to see what they change, in other files too.
- **What is written for the browser** runs there as well: a statement that uses an object only a browser has (`window`, `document`, `navigator`, …) or a hook of `fyrqo/navigation`. An import without names (`import './setup.ts'`) runs in both.
- **For what only the server should run**, write `if (typeof window === 'undefined') { … }`. A branch at the top of the file that only a server takes is not in the browser file, an `else` after `if (typeof window !== 'undefined')` included. A constant of the file may hold the test: `const isServer = typeof window === 'undefined'`. What stands inside a function goes along with the function.
- **A package's functions are not read.** One that you call for what it does, `register(labels)`, counts as a change of what you give it, and of the package. One whose result you use, `const kinds = picklist(KINDS)`, counts as no change. When it does change something the island uses, make the call a statement of its own.
- **An island can't use an option of its page**, such as `search` or `rules`, and neither can a statement that runs in the browser: the build stops and names the line. Put what both need in a constant of its own, or pass it as a prop. The build also stops when an option changes something the island uses.
- **Another browser module may import from the file**, say a constant of `+layout.tsx`. The file then keeps its other exports and its statements in the browser. The options stay on the server even so.

A page or layout can be an [island](/docs/islands) itself: it binds an event, calls a function such as `signal`, says `'use island'`, is a page with [`ssr = false`](/docs/rendering), or is [an island of another file](/docs/islands#imported-hooks) that the route file exports. What its loader returns is its props, so all of it is in the HTML. Put the interactive part in a component of its own to send only what that part shows.

## Workers and other files by their address

Browser code names a file beside it with `new URL('./file', import.meta.url)`. The build puts the file among the
app's scripts, under a name with a hash, and writes its address into the code:

```tsx title="src/components/Report.tsx"
import { signal } from 'fyrqo'

export function Report(props: { rows: number[] }) {
  const total = signal<number | undefined>(undefined)
  const add = () => {
    const worker = new Worker(new URL('../lib/sum.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event) => (total.value = event.data)
    worker.postMessage(props.rows)
  }
  return <button onClick={add}>{total.value ?? 'Add up'}</button>
}
```

```ts title="src/lib/sum.worker.ts"
self.onmessage = (event: MessageEvent<number[]>) =>
  self.postMessage(event.data.reduce((sum, row) => sum + row, 0))
```

- **A script** (`.ts`, `.js`) is built with everything it imports, for a `Worker`, a `SharedWorker` or a worklet's
  `addModule()`. It obeys the same rules as an island: no server-only modules, and only public variables.
- **Any other file**, such as a `.wasm` module or a picture, is copied as it is. The
  [strict policy](/docs/security#content-security-policy) lets WebAssembly run once `script-src` has
  `'wasm-unsafe-eval'`.
- Functions of [`.duo` files](/docs/duoryn) become a `.wasm` file by themselves.
- Packages may do the same: the WebAssembly module or the worker of a package you import is in the build too.
- Write the path as plain text. The build cannot see one that is put together at run time. Put such files in `public/`
  and use their address: `fetch('/models/' + name)`.
- Use it in code that runs in the browser, such as an event handler or `onMount`. The server has another address for the
  same file. For markup, use [`<Image>`](/docs/images) or a file in `public/`.

## Server-only modules

A module is server-only when one of these is true:

| Rule | Example |
| --- | --- |
| Its file name ends in `.server.ts`, `.server.tsx` or `.server.duo` | `src/lib/db.server.ts` |
| It is in the server-only folder, `src/server/` | `src/server/mail.ts` |
| It imports the marker `'fyrqo/server-only'` | A shared package, or a file you can't rename |
| It is one of Fyrqo's server entry points | `fyrqo/server`, `fyrqo/openapi`, `fyrqo/adapters/*` |

```ts title="src/lib/payments.ts"
import 'fyrqo/server-only'

/** Asks the payment service, with the key only the server has. */
export const payment = (id: string): Promise<Response> =>
  fetch(`https://api.stripe.com/v1/payment_intents/${encodeURIComponent(id)}`, {
    headers: { authorization: `Bearer ${process.env.STRIPE_KEY}` },
  })
```

`fyrqo build` and `fyrqo dev` walk the imports of every island. When one reaches a server-only module, the build fails and prints the whole chain:

```
✖ src/lib/db.server.ts is server-only, but the browser build reaches it:
    src/routes/cart/Cart.tsx (island)
    → src/lib/cart.ts
    → src/lib/db.server.ts
  Load the data in the page's loader and pass what the island needs as props, or fetch it from an endpoint.
```

- **A page or layout file may import server-only modules** for any of its options (`loader`, `action`, `head`, `guard`, `before`, …), even when it also defines an island. The check comes after the options and what only they use are gone ([A page or layout file with an island](#a-page-or-layout-file-with-an-island)).
- **Type imports are always fine**: `import type { Row } from './db.server.ts'` leaves no code behind.
- **Node and Bun built-ins** written as `node:fs` or `bun:sqlite` fail the same way, with the chain.
- **A file that re-exports a server-only module is a way in**, even when the island uses nothing of it: the check follows imports, not what the bundler manages to drop. Import the helper from its own file, and keep server-only modules out of shared `index.ts` files.
- **The server build is not checked.** Islands render on the server too: put code that needs `window` in `onMount`, or in a page with `ssr = false`. When a module needs it to load, the build stops and prints the imports that lead to it.

Other folders can be server-only too. `serverOnly.dirs` replaces the default:

```ts title="fyrqo.config.ts"
export default defineConfig({
  serverOnly: { dirs: ['src/server', 'src/jobs'] },
})
```

## Environment variables

A variable belongs to the server unless its name starts with `FYRQO_PUBLIC_`.

| Variable | Read it as | Where | Its value comes from |
| --- | --- | --- | --- |
| Public: `FYRQO_PUBLIC_API_URL` | `import.meta.env.FYRQO_PUBLIC_API_URL` | Anywhere: islands, components, loaders | The environment of `fyrqo build`: the value is written into the code |
| Server: `DATABASE_URL`, `STRIPE_KEY` | The host's way: `process.env.DATABASE_URL` on a server, also in code compiled to Rust or Duoryn, `ctx.platform.env.DATABASE_URL` on Cloudflare Workers ([Storage](/docs/storage#bindings-on-cloudflare)) | Loaders, actions, endpoints, middleware | The environment the server runs in |

```tsx title="src/components/Search.tsx"
const api = import.meta.env.FYRQO_PUBLIC_API_URL ?? '/api'

export function Search() {
  return <input onInput={(e) => fetch(`${api}/search?q=${encodeURIComponent(e.currentTarget.value)}`)} />
}
```

- **Public values are fixed at build time**, in server and browser code alike, so both runtimes render the same HTML. To change one, build again. A public variable that isn't set is `undefined`.
- **Browser code can't read anything else.** `process.env.STRIPE_KEY` or `import.meta.env.MODE` in a module the browser build includes fails the build, naming the variable and the file. `import.meta.env.DEV` and `process.env.NODE_ENV` stay available everywhere, in code compiled to Rust too: both are fixed when the code is built, `false` and `"production"` by `fyrqo build`, `true` and `"development"` in `fyrqo dev`. `import.meta.env.FORM` is the third: the name of the [form](/docs/services#one-app-in-several-forms) that is built.
- **Only your own modules are checked.** A package's reads of `process.env` are left as they are and never inlined.
- **`ctx.platform.env` is the server's environment,** also on Bun, Node and Deno. On Cloudflare `fyrqo sync` types it from your `wrangler.jsonc`. For any other host, name the variables you read once:

  ```ts title="src/env.d.ts"
  export {}

  declare module 'fyrqo/router' {
    interface Platform {
      env: { DATABASE_URL: string; STRIPE_KEY: string }
    }
  }
  ```
- `env.publicPrefix` changes the prefix.

```
✖ src/lib/pay.ts reads process.env.STRIPE_KEY, but this code runs in the browser, where server variables do not exist.
  Browser code reads only public variables, as import.meta.env.FYRQO_PUBLIC_…: their values are inlined at build time.
  Read any other variable in a loader, an action or an endpoint, and pass what the page needs as data.
```

### Objects in `ctx.platform.env`

On Cloudflare a database or a store is an object in `ctx.platform.env`. `bindings` in the config puts one there on every host, from a package or from a file of your app:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ bindings: { DB: './src/db.ts' } })
```

```ts title="src/db.ts"
import { readFile } from 'node:fs/promises'

export const DB = {
  async user(id: string): Promise<{ name: string } | undefined> {
    const users = JSON.parse(await readFile('users.json', 'utf8'))
    return users[id]
  },
}
```

```ts title="src/routes/api/users/[id]/+server.ts"
import { json, type RequestContext } from 'fyrqo/server'

export const GET = async (ctx: RequestContext<'/api/users/[id]'>) =>
  json((await ctx.platform.env.DB.user(ctx.params.id)) ?? null)
```

- The name is that of the export: `DB` is `export const DB` of the module. `fyrqo sync` gives `ctx.platform.env.DB` its type.
- The module loads once in each process of the server. Loaders, endpoints, hooks and jobs all get the same object, and browser code never does.
- It wins over a variable of the server with the same name. A binding in your `wrangler.jsonc` needs another name.
- In a [Rust server](/docs/rust-backend) such calls stay JavaScript beside it. A [server in Duoryn](/docs/duoryn#objects-of-packages) calls the object itself when its package has a form in Duoryn.

### `.env` files

A command reads the `.env` files of the app's folder. A later file wins over an earlier one:

1. `.env`
2. `.env.production` or `.env.development`
3. `.env.local`
4. `.env.production.local` or `.env.development.local`

A variable set in the environment itself (your shell, the CI system) wins over every file. So does one of a file you give to Bun: `bun --env-file=.env.staging ./node_modules/.bin/fyrqo build`. Which of the two modes counts depends on the command:

| Command | Mode |
| --- | --- |
| `fyrqo build`, `preview`, `start`, `deploy`, `config`, `resources`, `routes`, `jobs` | `production` |
| `fyrqo dev` and all the others | `development` |

The command sets `NODE_ENV` to that mode, so `fyrqo.config.ts` sees it too. If the environment sets `NODE_ENV` itself, that value counts: `NODE_ENV=development fyrqo build` reads the files of `development`. `NODE_ENV=test` reads `.env.test` and leaves out `.env.local`. A `NODE_ENV` line in a `.env` file decides nothing.

`fyrqo build` and `fyrqo jobs` print what they used:

```txt
environment: production (.env, .env.production, .env.local; set by the environment itself: DATABASE_URL)
```

Two cases need care:

- **A built server you start without `fyrqo`** follows its runtime, not this table. See [environment variables of a deployment](/docs/deployment#environment-variables).
- **A Bun script of yours that starts `fyrqo build`** passes on the variables Bun read for the script. Start the script with `NODE_ENV=production`.

On macOS and Windows a command can't see where a variable came from. If your shell sets one to exactly the value `.env.development` has for it, the command takes it for the file's. Set `NODE_ENV=production` to rule that out.

The app's folder is the one the command works on. `fyrqo build --root apps/web`, run from the workspace, reads `apps/web/.env` and builds what `fyrqo build` run inside `apps/web` builds. The `.env` files of the folder you run the command from aren't the app's: their variables are left out, unless the environment itself sets them too.

### Declare the variables you need

Declaring is optional. It adds types and checks:

```ts title="fyrqo.config.ts"
export default defineConfig({
  env: {
    public: { FYRQO_PUBLIC_API_URL: { required: true }, FYRQO_PUBLIC_ANALYTICS_ID: {} },
    server: { DATABASE_URL: { required: true }, STRIPE_KEY: { required: true } },
  },
})
```

| Declared in | You get |
| --- | --- |
| `env.public` | Types: `fyrqo sync` (and `dev`, `build`) writes `.fyrqo/types/env.d.ts`, so `import.meta.env.FYRQO_PUBLIC_API_URL` is a `string` and an optional one is `string \| undefined` |
| `env.public`, with `required` | `fyrqo build` fails when the variable is unset or empty, naming every one that is |
| `env.server`, with `required` | The server refuses to start when the variable is unset or empty, naming every one that is. Not at the first request that needs it |
| `env.server` | The [secret scan](#the-secret-scan) looks for its value, wherever it is set |

The start check runs in the Fyrqo server, on both runtimes with the same message: `fyrqo preview`, the Bun, Node and Deno adapters, and the Rust binary. Hosts that start nothing ahead of a request (Cloudflare Workers, Vercel, Netlify, AWS Lambda) don't run it.

```
[fyrqo] Missing required environment variables: DATABASE_URL, STRIPE_KEY. Set them where the server runs, or remove `required` from `env.server` in fyrqo.config.ts.
```

## The secret scan

The import check can't see every way a secret travels: a key copied into a constant, or a JSON file an island imports. So after the browser build, Fyrqo searches its files for the values of your server variables. A match fails the build, naming the variable and the file, never the value:

```
✖ The value of STRIPE_KEY, a server variable, is in the browser build: _fyrqo/src/routes/cart/Cart-x1y2z3.js
```

| Searched for | Not searched for |
| --- | --- |
| Variables declared in `env.server` | Variables set only by the machine or the CI system (`HOME`, `GITHUB_SERVER_URL`): their values turn up in honest code |
| Variables your `.env` files define (`.env`, `.env.local`, `.env.production`, …) | Public variables, and a server value that a public value contains |
| Of those: the ones set at build time, 8 characters or longer (`env.scanMinLength`) | Shorter values, which are found by chance |
| In a JSON value, such as a service account, also each part with a name like `private_key`, `clientSecret` or `token` | Its other parts alone: a project's name, an address, or nothing but words, such as `same-origin` |

Line breaks match however they are written, as in a private key that `.env` has in one line with `\n`.

A secret your CI system passes to the build without a `.env` file is searched for once it's declared in `env.server`. `env.scan: false` turns the scan off.

A match means that the same text occurs in browser output. The scanner cannot tell whether a value
came from the environment or was already in source code. For example, a database credential could
match a common form label. Replace such a credential on the server and in its environment. Keep
the scan enabled. A private variable stays private even if the build reports a matching string.

Every option is in the [config reference](/docs/config#all-options).
