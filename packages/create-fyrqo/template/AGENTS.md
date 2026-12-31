# AGENTS.md

This is a [Fyrqo](https://www.fyrqo.com) app: TypeScript, file-based routes, server-rendered HTML,
and islands (only interactive components ship JavaScript). Fyrqo is not React; read
"Common mistakes" below and https://www.fyrqo.com/docs/from-react before writing code.
Full docs: https://www.fyrqo.com/docs, for LLMs:
https://www.fyrqo.com/llms.txt (index) and https://www.fyrqo.com/llms-full.txt (every page).

<!-- this app -->

<!-- fyrqo -->
## Inspect this app first

Use the installed Fyrqo MCP tools (configured in .mcp.json) to search the matching guide, read routes
and inspect config. Without MCP, use `bunx fyrqo info`, `bunx fyrqo routes` and `bunx fyrqo check --json`.
Generate a file with `bunx fyrqo generate page /account --dry-run`, then omit the preview flag to write it.
Keep credentials in server modules. Never put a secret under the public prefix to silence a diagnostic.
If Prismora is installed, follow its project notes and ask for Fyrqo TSX when generating controls.
<!-- /fyrqo -->

## Commands

```sh
bun run dev        # dev server, http://localhost:3977 (or the next free port), live reload
bun run build      # production build: bundles, size budgets, then the adapter
bun run preview    # serve the production build (port 3978 by default)
bun run typecheck  # fyrqo sync && tsc --noEmit
bun run lint       # Biome checks the TypeScript files
bun run test       # in-process tests
```

## Layout

- `src/routes/`: routes. `src/components/`: any `.tsx`. `src/stores/`: `defineStore` stores.
- `src/app.css`: global CSS, bundled automatically. Other CSS: `import './x.css'` from a component.
- `src/hooks.ts` (optional): `export const handle: Handle` middleware for every request. It shares data and changes responses.
- `public/`: copied as-is. `fyrqo.config.ts`: `defineConfig` from `fyrqo/config` (adapter, `app.head`, budgets, `portable`, …).
- `.fyrqo/` and `dist/` are generated: never edit them.

Route files in a folder under `src/routes` (`blog/[slug]`, `docs/[...path]`, `[[lang]]`, `(group)`):

| File | Purpose |
| --- | --- |
| `+page.tsx` | Page. Exports `default` (receives `{ data, params, url, form }`), and optionally `loader`, `action`, `head`, `prerender`, `revalidate`, `ssr`, `cache` |
| `+layout.tsx` | Wraps pages below it: `export default function Layout(props: LayoutProps<'/'>)` renders `{props.children}`; may export `loader`, `head` and `guard` |
| `+server.ts` | Endpoint: `export const GET = (ctx: RequestContext<'/api/x'>) => json(…)`; also `POST`, `PUT`, … |
| `+error.tsx` | Error page for this folder and below; receives `ErrorProps` (`status`, `message`) |
| `+404.tsx` | Not-found page for this folder and below |
| `+loading.tsx` | Placeholder while a page here loads (client navigation) or streams; takes no props |

## Data flow

- Types take the route id (the folder path without groups): `loader(ctx: RequestContext<'/blog/[slug]'>)` runs on the server; the page gets its result as `data`, typed by `PageProps<'/blog/[slug]'>` (no hand-written data type). Page and layout loaders run in parallel. `fyrqo sync` writes the ids to `.fyrqo/types/routes.d.ts`; the build fails when an id doesn't match its file.
- Links: `href('/blog/[slug]', { slug })` from `fyrqo` checks the route and params. Query strings: `export const search = s.object({ … })` (from `fyrqo/openapi`) types `ctx.search` and `props.search`.
- `ctx` has `request`, `url`, `params`, `search`, `locals`, `platform`, `setHeader`, `kv`, `db`. With a route id, `params.slug` is a `string`; with plain `RequestContext` it is `string | undefined`.
- Protect a section with `export function guard(ctx)` in its `+layout.tsx`: it runs before every page, action and endpoint below. Return `false` for a 403, or `throw redirect('/login')`. Don't compare `ctx.url.pathname` in `handle`: one page can have several addresses.
- Short-circuit with `throw notFound()`, `throw error(403, 'msg')`, `throw redirect('/login')` (all from `fyrqo/server`).
- `action` handles `<form method="post">` on the same page; its return value arrives as `form`. Works without JS.
- `head`: an object or `({ data }) => ({ title, description, meta, links })`. Deeper levels replace `title` and `description`.
- `export const prerender = true` renders at build time; a dynamic route lists its params with `export const prerender = { entries: () => [{ slug: 'a' }] }`.
- `export const revalidate = 60` caches the page and refreshes it on the first request after 60 s; `{ every: 60 }` refreshes on a timer instead, `{ stale: false }` makes requests wait for a fresh copy, `{ tags: ['posts'] }` lets `revalidateTag('posts')` drop it. With `prerender` too, the build's copy starts the cache.
- `export const cache` sets `Cache-Control`: a string, `{ maxAge, sMaxAge, ... }`, or `false` (`no-store`). The same three exports work on a `GET` endpoint.
- Call an API with `createClient` from `fyrqo/client`, not with `fetch` and types of your own. It has end-to-end types: `createClient().get('/api/x')`, or `createClient<Services['api']>({ baseUrl })` for another app of the project.
- The types come from the endpoint: answer with `json(data)`, or use `route({ body, responses }, handler)` with schemas. See https://www.fyrqo.com/docs/openapi#typed-client.
- Loaders, actions and `head` never reach the browser. Only what you render or pass to an island as props does.

## Islands

A top-level, capitalized component becomes an island (gets client JS) if it binds an `on*` event or
`ref`, calls `signal`, `computed`, `effect`, `onMount`, `onCleanup` or `useStore` (imported from
`fyrqo` / `fyrqo/store`) or an imported `use…` hook that does, or contains `'use island'`. An imported
hook alone never makes a page or layout an island (the build warns), because its loader data would go
to the browser. So declare them in `+page.tsx` and `+layout.tsx`: a component of another file that is
exported there can be an island, and then gets all loader data. Everything else is static HTML (0 KB).

- When it loads: `client:visible` (default), `client:idle`, `client:load`, `client:interaction`, e.g. `<Search client:idle />`.
- Island props are serialized to JSON in the HTML: pass strings, numbers, booleans, null, arrays and plain objects. Functions are dropped and static children stay in the HTML; `Map`/`Set` arrive as `{}`. Never pass secrets.
- Share state between islands with a store (`defineStore` in `src/stores/`, `useStore` in each island), not callback props.
- Keep layouts static and use small islands. To wrap server HTML in an island, render `{props.children}` once, in its own JSX expression. A `<Show>` may hide it later, but the server has to render it.

## Signals and components

```tsx
import { computed, effect, onMount, signal } from 'fyrqo'

export function Ticker() {
  const count = signal(0) // read and write .value
  const double = computed(() => count.value * 2) // derived, cached
  effect(() => console.log(count.value)) // runs in the browser: now and after each change
  onMount(() => {
    const id = setInterval(() => count.value++, 1000) // browser only, after mount
    return () => clearInterval(id) // cleanup when the island is removed
  })
  return <button type="button" onClick={() => (count.value = 0)}>{count.value} × 2 = {double.value}</button>
}
```

- A component runs **once**; there is no re-render. Reactivity comes from reading `.value` inside JSX, `computed` or `effect`.
- Inside `effect`, register teardown with `onCleanup(fn)`. Also: `batch`, `untrack`, `sig.peek()`.
- The component body also runs during server rendering, `effect` and `onMount` do not: touch `window`, `document`, `localStorage` only in those two.
- Lists: `<For each={items.value}>{(item) => <li>{item.name}</li>}</For>`: a row follows its object. For data that is fetched again, give the list a key: `<For each={items.value} key={(item) => item.id}>{(item) => <li>{item().name}</li>}</For>`. Conditions: `<Show when={x.value} fallback={…}>` or `{cond && …}`.
- Do not destructure props if they must stay reactive: read `props.count` where you use it.

## JSX differences from React

- `class` (also `class={{ active: on.value }}`), `for`. `className`/`htmlFor` work but prefer the HTML names.
- Event name = the part after `on`, lowercased: `onClick` → `click`, `onKeyDown` → `keydown`. So `onInput` (not `onChange`) for every keystroke, `onDblClick` (not `onDoubleClick`). Handlers get the native DOM event.
- `innerHTML={html}` (unsanitized) instead of `dangerouslySetInnerHTML`. `ref={(el) => …}` is a callback.
- `style` takes a string or an object; numbers get no `px`.
- No hooks (`useState`, `useEffect`, …), no `<Link>`: use plain `<a href>`.

## TypeScript only

`fyrqo dev`/`build` refuse `.js`, `.jsx`, `.mjs`, `.cjs` under `src/` and require `strict` and
`exactOptionalPropertyTypes` in `tsconfig.json`. Local imports keep their extension:
`import { Counter } from '../components/Counter.tsx'`.

## Portable server code (Rust subset)

TypeScript allows npm packages and runtime-specific APIs by default. Set `portable: true` to
check server code for Rust compatibility in `fyrqo dev` and `fyrqo build`. A Rust build
lists the code that it can't compile and that stays JavaScript. Browser islands are unrestricted.
Explicit `portable: false` prevents selecting Rust. See https://www.fyrqo.com/docs/rust-backend.

## Common mistakes

- Writing React: `useState`/`useEffect`, `onChange` for typing, `onDoubleClick`, a `key` on the row, `dangerouslySetInnerHTML`. Prefer `<For>` over `.map` for lists.
- Reading `window`/`document`/`localStorage` in a component body: it runs on the server too. Use `onMount`.
- Passing callbacks to an island: functions are dropped.
- Fetching page data in an island with `fetch` + `effect` instead of a `loader` (use `resource()` from `fyrqo/store` for client-side data).
- Importing server-only modules (DB clients, secrets) into components that become islands: keep them in `loader`/`action`/`+server.ts`.
- Adding `.js` files, loosening `tsconfig.json`, or editing `.fyrqo/` or `dist/`.
- `prerender` or `revalidate` on pages that read cookies or need a login (everyone gets the same file).
- With the static adapter there is no server: no `action`s, no per-request loaders or middleware.
- Forgetting `prerender = { entries }` for a dynamic route that should be prerendered.
