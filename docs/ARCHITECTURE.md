# Architecture

Fyrqo is a compiler plus three small runtimes. This document explains how a `.tsx` file becomes HTML on the server and, only where needed, a few hundred bytes of JS in the browser.

## Pipeline

```
src/routes/**  ──scan──▶  .fyrqo/generated/server-entry.js (static imports of every route)
                                   │
            ┌──────────────────────┴───────────────────────┐
     Bun.build + compiler (ssr)                  island modules discovered during ssr compile
            │                                                │
   dist/server/app.js                         Bun.build + compiler (dom), code splitting
   dist/server/manifest.js  ◀── island id → chunk URL, CSS, inlined loader
   dist/server/entry.js     (exports handler, routes)        │
            │                                     dist/client/_fyrqo/*.js (hashed, immutable)
         adapter.build()  ─▶  bun | node | deno | cloudflare | vercel | netlify | lambda | static
```

## Three runtimes, one contract

`fyrqo build --runtime rust` compiles the server side of the same app into a Rust crate (no JS
engine) linked with the `fyrqo` crate. The TS build still writes the client and a few JSON files
into `dist/server`, which whichever runtime serves the app reads:

| File | Spec type |
| --- | --- |
| `options.json` | `AppOptions` (with `images`: what `<Image>` renders with; `i18n`: locales, rules and compiled catalogs; `preferences`) |
| `manifest.json` | `ClientManifest` |
| `serve.json` | `ServeOptions` |
| `operations.json` | `Operation` per route |
| `channels.json` | `ContractSchemas` per channel |

Image imports are compiled into both: an `ImageSource` (the build's measured, hashed files) in the
TS bundle and as a constant in the Rust crate, and `<Image>` renders the same markup in both
(`#image`, `fyrqo::image`). Translated messages work the same way: the compiler rewrites
each text into a lookup by id before either backend compiles the module, and both runtimes render
it from the same catalogs, with locale resolution checked against shared vectors
(`packages/fyrqo/spec/fixtures/i18n.json`; `#i18n`, `fyrqo::i18n`).

`fyrqo build --runtime duoryn` compiles the endpoints and pages it can to one Duoryn program (`src/compiler/duoryn`,
`src/cli/duo-*.ts`), which has the public port. What it can't answer goes over a local socket to the JavaScript, or to the
Rust server, which runs beside it.

Their shapes, and the realtime wire frames, are defined once in `#spec` (`packages/fyrqo/spec/defs`)
and generated as TS types, JSON Schema and serde types, so the runtimes can't disagree on a shape.
Behaviour is held together by tests instead: byte-identical HTML (`bun run e2e:rust`), one server
conformance suite for Bun, Node, Deno and Rust (`bun run e2e:server`), and shared fixtures (routes,
`fyrqo/fmt`, the spec files).

## Areas and boundaries

Fyrqo is published as one package, `fyrqo` ([RFC 0010](rfcs/0010-one-package.md)), plus `create-fyrqo`. Its code is
split into areas, `packages/fyrqo/src/<area>/`, with their tests in `packages/fyrqo/test/<area>/`. An area reaches
another only through `#<area>` or one of that area's entries (`#dom/loader`, `#serve/bun`): the package's `imports`
map, generated from `scripts/areas.ts` by `bun run gen`. It never imports another area's files or leaves its folder
with `../`; `scripts/areas.test.ts` checks this, and `scripts/deps.test.ts` that every third-party import is a
dependency of `fyrqo` (only `oxc-parser`) or a package of a feature that the app installs and the build resolves from
the app (`src/config/packages.ts`, RFC 0013). The compiler and the build emit imports of `@fyrqo/<area>`
(`@fyrqo/dom`, `@fyrqo/server/runtime`), the names the areas had as packages; the build resolves them to the areas.

| Area | Knows about | Must not depend on |
| --- | --- | --- |
| `#config` | the base every area may import: defaults (the only place they live), env, schema, header rules, and one copy of the shared rules (`http.ts`: cookies, `Vary`, ETags, request ids, status titles; `text.ts`: HTML escaping, hex, base64url, secrets; `trace.ts`: W3C trace context). A helper two areas need goes here, not into both | any other area but `#spec` types |
| `#core` | reactivity, ownership, context, `For`/`Show` | DOM, server, Bun |
| `#dom` | DOM + core | server, Bun |
| `#server` | Web `Request`/`Response`, core, router types | DOM, Bun, Node built-ins |
| `#router` | route patterns (`scan` entry may use `Bun.Glob`/`node:path`) | DOM |
| `#compiler` | oxc AST → code | runtimes |
| `cli` (the CLI and the public entry points) | everything above, `Bun.build` | (none; no area imports it) |
| `#adapters/*`, `#targets/tauri`, `#targets/extension` | the built `entry.js` contract | framework internals |
| `#spec` | the JSON shapes both runtimes share (generated types only) | any runtime code |
| `#serve` | WinterTC fetch handlers on Bun, Node, Deno | the framework (serves any handler) |
| `#openapi`, `#realtime`, `#data`, `#jobs` | their feature, `#spec` types (`#jobs`: `#data` stores, `#openapi` schemas) | DOM (`realtime` client aside) |
| `#image` | `<Image>` markup from build-time data, core, `#spec` types | codecs (they are a CLI build dependency only) |
| `#i18n` | compiled message lookups, locale resolution and links, core, `#spec` types | server internals (the handler receives `resolve` from the generated entry) |
| crates `fyrqo`, `fyrqo-server`, `fyrqo-worker`, `fyrqo-tauri` | the same behaviour in Rust, `spec.rs` types | a JS engine |

The server bundle must stay web-standard so the same output runs on edge runtimes. CI builds it with `target: 'browser'` through the Cloudflare, Vercel and Deno adapters to enforce this.

## Reactivity (`#core`)

Push-pull with three node states (`CLEAN`, `CHECK`, `DIRTY`):

1. Writing a signal marks its direct observers `DIRTY` and their transitive observers `CHECK`, then queues effects.
2. Effects flush after the outermost `batch`. A `CHECK` node first updates its computed sources and re-runs only if one actually changed, so updates are glitch-free and redundant work is cut off early.
3. Each computation is an `Owner`. Re-running or disposing it disposes child computations and runs `onCleanup` callbacks. Context walks the owner chain.

`mapArray`/`For` keep rendered rows keyed by item identity and dispose removed rows.

## Compiler (`#compiler`)

Parses with oxc (a native Rust parser), rewrites only JSX ranges in place (`compiler/edits.ts`), and leaves TypeScript for Bun to strip.

**dom mode.** Each host-element tree becomes one hoisted `template("<div>…<!>…</div>")`. A module where the server can have rendered another one in its place calls `compare()` once: one with two templates of the same tag, one that uses components of other files, and one without an island, whose parts are for others. A use is `tmpl((el) => { …bindings })`: the template copies itself (or, while hydrating, takes the server's nodes) and runs the bindings on the result. Nodes inside are found with `n(el, 1, 0)` (child indexes, which in server HTML step over dynamic regions). Dynamic parts compile to:

- `insert(parent, value, marker)` for children: the `<!>` comment is the insertion anchor. The last child needs no marker. Its `<!>`, there if it has siblings, tells hydration that the server's HTML has a value in that place, and goes when the template is drawn
- `html` and `select` for the `innerHTML` of an element and the value of a `<select>`, so that only modules with one load their code
- `attr` / `prop` / `style` / `spread` for attributes
- `el.$$click = handler` plus a single document-level delegated listener per event type

An expression is *dynamic* if it contains a call, member access or JSX outside a nested function, and dynamic expressions are wrapped in `() =>` so the runtime can track them. Components compile to `c(Comp, props)`, with getters for dynamic props, which keeps props reactive without re-calling the component.

**ssr mode.** The same tree compiles to one text, ``ssr(`<div${ssrAttr(...)}>${put(at(), item.name)}…`)``, with escaping. Event handlers and refs are removed. `put` renders a dynamic child, and `at` takes its place in the tree before the child is read: what the child calls is found again there when the page is drawn once more, after what it waits for. `hole` does both for a component or a child that is a function; inside an island they wrap it in `<!--[-->…<!--]-->` (not in raw text elements such as `<textarea>`), so the browser can hydrate it. The children of an island stand in `<!--{-->…<!--}-->`: the browser has no code for them and finds them by these marks. The Rust renderer writes the same markers (`Render::hole`).

**Island detection.** A top-level component is an island if its body binds an event (`on*`) or `ref`, calls a reactive function imported from `fyrqo` (`signal`, `effect`, `useStore`…), or contains `'use island'` (per function, or at the top of the file). Outside route files, an imported `use…` function that reaches one of those counts too: `compiler/reactive-imports.ts` follows the import. The compiler opens no file. Each host passes it a lookup (`cli/reactive-modules.ts`), so the browser build, both server builds, `fyrqo/vite`, `fyrqo check` and `fyrqo/test` find the same islands. In dev a cached module is compiled again when an answer it was compiled with changed. A route file whose default export is such an island of another file gets a build warning, because all its loader data is in the HTML.

- In ssr mode the component is wrapped with `island(id, name, Comp)`.
- In dom mode the module re-exports it as `__fi_<Name>`, `hydrate` as `__fh` and `render` as `__fr`.

## Islands at runtime

The server wraps island output in `<fyrqo-island data-c=chunk data-e=export data-p=props data-s=strategy>` and records it (`data-k` is a tag of its children, for client navigation). The document then gets:

- `fyrqo-island{display:contents}`
- a `modulepreload` for `client:load` islands
- the inlined loader, under 1.62 KB

Pages without islands get none of these.

The loader defines the `fyrqo-island` custom element. On connect it schedules hydration according to its strategy:

| Strategy | When it hydrates |
| --- | --- |
| `visible` (default) | IntersectionObserver with a 200 px margin, then idle; idle at once if what it rendered has no box |
| `idle` | when the browser is idle |
| `load` | immediately |
| `interaction` | on first interaction |

Pointer-over, focus or touch start loading early. Click, input, change, submit or keydown events that arrive before the island is live are captured. The loader remembers what was pressed (its tag, `id`, `name`, label and the text of its row), and after rendering repeats the event on that element, or on none when it is gone or two could be meant. Typing stays in its field. For an event from an open shadow root it does the same inside the custom element. A press that waits sets `aria-busy` on the island. After 5 seconds, or when the code cannot be loaded, the browser gets the press if it sends a form with an `action` or `method="post"`.

Every wait is bounded: idle callbacks also get a timer (`ISLAND_IDLE_TIMEOUT`), and a `visible` island whose content has no box (`display: none`) hydrates when idle, since it can never intersect.

Hydration adopts the server markup inside the island ([RFC 0006](rfcs/0006-island-hydration.md)). While it runs, a template call returns a function that takes its nodes when they are inserted, in the owner the JSX was created in: JSX is a value that may be created before its place (a variable, an eager component argument), so taking them at creation would mix up their order. Each `insert` hands out the nodes of its region (between `<!--[-->` and `<!--]-->`, or the whole island at the root) in order: a template takes the next one if its structure matches, a value the next text, which it corrects if it differs. Of adjacent texts, one node in the HTML, the first takes the node. After a `compare()` a template also compares static texts and attributes with those of the templates that have the same tags, and writes its own where the server rendered another one (loaded only by modules that call it). Form fields that a visitor changed or a browser filled in again keep their value and tell the state (`fields()`, loaded only by modules with a field).

A template that doesn't match is drawn and takes the place of that node, and nodes that nothing took are removed. The rest of the island stays as it is. Either is a mismatch, also inside an error boundary: `fyrqo:mismatch` is dispatched on the island (`fyrqo dev` logs it). Only an island whose code throws while it hydrates is rendered from scratch. Client-only pages (`data-u` without a value) always render. `data-u="1"` says that the prop `url` is a `URL`.

## Server (`#server`)

`createHandler(app)` returns `(Request, platform?) => Promise<Response>`. For each request it:

1. Redirects trailing slashes and matches the route (static > param > rest).
2. For non-GET requests to pages, checks `Origin` and runs `action`.
3. Runs layout and page loaders in parallel, then merges `head`.
4. Renders synchronously to a string.
5. Assembles the document:
   - head: inlined CSS (when ≤ 14 KB, which saves a round trip), View Transitions, Speculation Rules
   - security headers and `Cache-Control`

`+server.ts` endpoints receive the same `RequestContext`. `Response`s (for example `redirect()`) and `HttpError`s become responses, thrown or returned: every value that app code gives back passes `unlessError` or `dataOf` (`src/router/answers.ts`; `crates/fyrqo/src/answers.rs` in Rust).

## Dev server

`fyrqo dev` runs the production build pipeline unminified into `.fyrqo/dev/<generation>`, imports the new server bundle, swaps the handler and tells the open pages, which update in place. With a compiled runtime, that server takes over when it is ready. Rebuilds take tens of milliseconds, and dev and production cannot drift.
