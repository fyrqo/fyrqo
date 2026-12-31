---
title: Quick start
description: Create a Fyrqo app, run the dev server, build for production and deploy.
section: Getting started
order: 2
---

# Quick start

Fyrqo's CLI runs on [Bun](https://bun.sh) 1.4.5 or newer. The apps it builds run anywhere.
For an existing Node toolchain, [compile components with Vite](/docs/vite).

```bash
bun create fyrqo my-app
cd my-app
bun run dev
```

Open the URL printed by the dev server. It tries http://localhost:3977 first and picks a free port
when needed. Edit `src/routes/+page.tsx` to see the page update.

## Choose the starter

Press Enter to accept each default. Use `--yes` for unattended setup. A shell without a terminal
also takes the defaults. These are the choices for a new project.

| Question | Default | Other choices |
| --- | --- | --- |
| Folder | `fyrqo-app` | A new or empty directory |
| Kind | `app-api` for pages and endpoints | `app` for pages, `api` for endpoints, `static` for prerendered pages |
| Layout | `single` | `monorepo` for separate packages or `services` for multiple servers in one project |
| API types | `contracts` for shared request and response schemas | `routes` for local schemas or `none` for plain handlers |
| Schema | `fyrqo` with the built-in `s` helpers | `zod`, `valibot`, `arktype`, `typebox` or `none` |
| API directory | `api`, or the service root for the services layout | A relative path such as `rpc/v2` or `none` |
| Runtime and host | TypeScript on Bun | [Deployment targets](#pick-a-deployment-target), including compiled Rust |
| Optional features | None | `i18n`, `pwa`, `api-docs`, `channel`, `store`, `sessions`, `prismora` |
| Routes served | All | [Include or exclude paths](/docs/api-mode) |
| Setup | Install dependencies and initialize Git outside an existing repository | `--no-install` and `--no-git` |

The default app serves `GET` and `POST` at `/api/hello`. Try the button on `/example` to call the API.
The example loads its client on demand. A plain API without schemas starts with a GET handler.
Setup only asks about applicable options. For instance, a static site has no session middleware.

```bash
bun create fyrqo site --yes --kind static --with pwa
bun create fyrqo backend --yes --kind api --types routes --schema zod --api-dir rpc/v2
bun create fyrqo team --yes --layout monorepo
bun create fyrqo services --yes --layout services --with api-docs
```

See [project layouts](/docs/project-structure#starter-layouts) and [presets and templates](/docs/cli#create-fyrqo).
The starter determines which files exist. [Route lists](/docs/api-mode) choose what each deployment serves.

In an existing directory, preview the files first. The second command adds missing files and keeps
existing files, including your package manifest. It ends with what your own `package.json`, `tsconfig.json` and
`.gitignore` still need: the scripts, the compiler options and the folder of generated files.
`bunx fyrqo doctor` finds the same.

```bash
bunx fyrqo init --kind app-api --dry-run
bunx fyrqo init --kind app-api --yes
bun install
bunx fyrqo generate page 'articles/[slug]'
bunx fyrqo g route '/users/[id]' --methods GET,PATCH
```

## Scripts

| Command | What it does |
| --- | --- |
| `bun run dev` | Dev server with live updates and CSS swaps. |
| `bun run typecheck` | Refresh generated declarations and typecheck the app. |
| `bun run lint` | Lint source files and tests. |
| `bun run test` | Run the generated tests, including in-process requests. |
| `bun run build` | Production build: hashed assets, size report, budgets, then the adapter. |
| `bun run preview` | Serves the production build locally. |

## Pick a deployment target

A TypeScript app can target `bun`, `node`, `deno`, `cloudflare`, `vercel`, `netlify` or `aws-lambda`.
Use `--backend rust` with `rust`, `cloudflare` or `static`. To prerender a site for a static host, run

```bash
bun create fyrqo my-site --kind static --yes
```

For Cloudflare Workers, `--adapter cloudflare` ([Cloudflare](/docs/cloudflare)). Any other host is one line in `fyrqo.config.ts`: see [Deployment](/docs/deployment).

## Your first island

```tsx title="src/components/Counter.tsx"
import { signal } from 'fyrqo'

export function Counter() {
  const count = signal(0)
  return (
    <button type="button" onClick={() => count.value++}>
      Clicked {count.value} times
    </button>
  )
}
```

Use it from any page. Because it uses a signal and a click handler, the compiler turns it into an island. The page stays HTML, and about 2.5 KB of JavaScript (compressed) loads when the button scrolls into view.

## End-to-end types

An endpoint says what it takes and what it answers:

```ts title="src/routes/api/greet/[name]/+server.ts"
import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

export const GET = route(
  { params: s.object({ name: s.string() }), responses: { 200: s.object({ text: s.string() }) } },
  ({ params }) => json({ text: `Hello ${params.name}` }),
)
```

The client knows it by its address:

```tsx title="src/components/Greeting.tsx"
import { signal } from 'fyrqo'
import { createClient } from 'fyrqo/client'

const api = createClient()

export function Greeting() {
  const text = signal('')
  const greet = async () => {
    const answer = await api.get('/api/greet/[name]', { params: { name: 'Ada' } })
    text.value = answer.text // a string, from the schema
  }
  return (
    <button type="button" onClick={greet}>
      {text.value || 'Greet'}
    </button>
  )
}
```

Rename `text` in the endpoint, and `bun run typecheck` stops at each place that reads it. A wrong address or a missing
parameter does not compile either.

If you know tRPC: this is as type-safe, but the endpoints are plain HTTP, so other programs can call them too. It works
[between the apps of a project](/docs/services#calls-between-services), with [errors](/docs/openapi#typed-errors), and for
[APIs with an OpenAPI document](/docs/openapi#other-services-apis).
