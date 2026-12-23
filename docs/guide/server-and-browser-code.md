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

A page or layout can be an [island](/docs/islands) itself: it binds an event, calls a function such as `signal`, says `'use island'`, is a page with [`ssr = false`](/docs/rendering), or is [an island of another file](/docs/islands#imported-hooks) that the route file exports. What its loader returns is its props, so all of it is in the HTML. Put the interactive part in a component of its own to send only what that part shows.

## Server-only modules

A module is server-only when one of these is true:

| Rule | Example |
| --- | --- |
| Its file name ends in `.server.ts` or `.server.tsx` | `src/lib/db.server.ts` |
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

- **A page file may import server-only modules** for its `loader`, `action`, `head` or `search`, even when it also defines an island. Those exports and what only they use are removed from the browser build before the check ([Server code stays on the server](/docs/data-loading#server-code-stays-on-the-server)).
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
| Server: `DATABASE_URL`, `STRIPE_KEY` | The host's way: `process.env.DATABASE_URL` on Bun, Node and Deno, `ctx.platform.env.DATABASE_URL` on Cloudflare Workers and in code compiled to Rust ([Storage](/docs/storage#bindings-on-cloudflare)) | Loaders, actions, endpoints, middleware | The environment the server runs in |

```tsx title="src/components/Search.tsx"
const api = import.meta.env.FYRQO_PUBLIC_API_URL ?? '/api'

export function Search() {
  return <input onInput={(e) => fetch(`${api}/search?q=${encodeURIComponent(e.currentTarget.value)}`)} />
}
```

- **Public values are fixed at build time**, in server and browser code alike, so both runtimes render the same HTML. To change one, build again. A public variable that isn't set is `undefined`.
- **Browser code can't read anything else.** `process.env.STRIPE_KEY` or `import.meta.env.MODE` in a module the browser build includes fails the build, naming the variable and the file. `import.meta.env.DEV` and `process.env.NODE_ENV` stay available everywhere, in code compiled to Rust too: both are fixed when the code is built, `false` and `"production"` by `fyrqo build`, `true` and `"development"` in `fyrqo dev`.
- **Only your own modules are checked.** A package's reads of `process.env` are left as they are and never inlined.
- `env.publicPrefix` changes the prefix.

```
✖ src/lib/pay.ts reads process.env.STRIPE_KEY, but this code runs in the browser, where server variables do not exist.
  Browser code reads only public variables, as import.meta.env.FYRQO_PUBLIC_…: their values are inlined at build time.
  Read any other variable in a loader, an action or an endpoint, and pass what the page needs as data.
```

### `.env` files

Bun reads the `.env` files of the app's folder before a command runs: `.env`, then `.env.development`, `.env.production` or `.env.test` (by `NODE_ENV`), then `.env.local`; a later file wins over an earlier one. A variable set in the environment itself (your shell, the CI system) wins over a file.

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

A secret your CI system passes to the build without a `.env` file is searched for once it's declared in `env.server`. `env.scan: false` turns the scan off.

A match means that the same text occurs in browser output. The scanner cannot tell whether a value
came from the environment or was already in source code. For example, a database credential could
match a common form label. Replace such a credential on the server and in its environment. Keep
the scan enabled. A private variable stays private even if the build reports a matching string.

Every option is in the [config reference](/docs/config#all-options).
