# create-fyrqo

## 0.12.26

### Patch Changes

- New apps depend on `fyrqo` ^0.44.0.

## 0.12.25

### Patch Changes

- New apps depend on `fyrqo` ^0.43.0.

## 0.12.24

### Patch Changes

- 014624a: - `fyrqo sync` and `fyrqo check` note an API of the project whose endpoints all return a plain `Response`: `createClient` then knows its addresses and not its answers. `fyrqo check` also notes an API that answers in its hooks. In the JSON of `fyrqo check` these have the level `note`, and the exit code stays 0.
  - The `AGENTS.md` of a new app says how to call an API with end-to-end types.
  - `fyrqo doctor` and `fyrqo check` compare the route types of a project with named apps with the routes of all of them. They said they were old, also right after `fyrqo sync`.

## 0.12.23

### Patch Changes

- New apps depend on `fyrqo` ^0.41.0.

## 0.12.22

### Patch Changes

- New apps depend on `fyrqo` ^0.40.0.

## 0.12.21

### Patch Changes

- New apps depend on `fyrqo` ^0.39.0.

## 0.12.20

### Patch Changes

- New apps depend on `fyrqo` ^0.38.0.

## 0.12.19

### Patch Changes

- 59fc573: The notes for new apps say what Fyrqo does now: `effect()` does not run on the server, an island may hide its children, `prerender.entries` names the pages of a dynamic route, and `bun run dev` of a Rust app also runs the Rust server.

## 0.12.18

### Patch Changes

- New apps depend on `fyrqo` ^0.36.0.

## 0.12.17

### Patch Changes

- New apps depend on `fyrqo` ^0.35.0.

## 0.12.16

### Patch Changes

- 0aa7fc4: A new app with Prismora's theme gets Prismora 0.21, and one with ArkType gets ArkType 3. They got Prismora 0.16 and
  ArkType 2. A release now stops when a starter names an older version than the newest one.

## 0.12.15

### Patch Changes

- New apps depend on `fyrqo` ^0.33.1.

## 0.12.14

### Patch Changes

- New apps depend on `fyrqo` ^0.33.0.

## 0.12.13

### Patch Changes

- New apps depend on `fyrqo` ^0.32.0.

## 0.12.12

### Patch Changes

- New apps depend on `fyrqo` ^0.31.0.

## 0.12.11

### Patch Changes

- New apps depend on `fyrqo` ^0.30.0.

## 0.12.10

### Patch Changes

- New apps depend on `fyrqo` ^0.29.0.

## 0.12.9

### Patch Changes

- New apps depend on `fyrqo` ^0.28.0.

## 0.12.8

### Patch Changes

- New apps depend on `fyrqo` ^0.27.0.

## 0.12.7

### Patch Changes

- New apps depend on `fyrqo` ^0.26.0.

## 0.12.6

### Patch Changes

- New apps depend on `fyrqo` ^0.25.2.

## 0.12.5

### Patch Changes

- New apps depend on `fyrqo` ^0.25.1.

## 0.12.4

### Patch Changes

- New apps depend on `fyrqo` ^0.25.0.

## 0.12.3

### Patch Changes

- New apps depend on `fyrqo` ^0.24.1.

## 0.12.2

### Patch Changes

- cdfa9ae: With a Bun older than 1.4.5, `fyrqo` and `bun create fyrqo` say so in one line and name `bun upgrade`. Before, the app was created, and each command in it stopped at a syntax error inside Fyrqo.
  
  The commands print no colours when `NO_COLOR` is set.
- c951005: The rules for `main` and `button` in the `src/app.css` of a new app are in `@layer base`. Your own rules and those of a design system win over them, whatever the selector. Before, the look of the starter's buttons also covered the buttons inside a design system's menus. `fyrqo add prismora` still recognizes the stylesheet of an app that an older version created.
- 1a91dad: `fyrqo init` in an existing project ends with what your own `package.json`, `tsconfig.json` and `.gitignore` still need: scripts that run Fyrqo, the compiler options for strict types, TSX and imports with an extension, and `.fyrqo`. `fyrqo doctor` finds the same. Before, it had nothing to say about them.

## 0.12.1

### Patch Changes

- New apps depend on `fyrqo` ^0.23.1.

## 0.12.0

### Minor Changes

- 1ccba2b: Fyrqo needs Bun 1.4.5 or newer, and its tests run on that version too, not only on the newest one. Older ones never
  worked completely: with Bun 1.4.0 `fyrqo dev` answered with build errors after an edit.
  
  Changes (Build): with a Bun older than 1.4.5, every command starts with a line that says so.
  
  **What to do:** `bun upgrade`.

### Patch Changes

- b114233: Changes (Pages): Prismora's elements work in a production build with `securityHeaders({ preset: 'strict' })`, which every new app has. They are built with Lit, which makes a Trusted Types policy named `lit-html`. The strict preset allows only the policy `fyrqo`, so the browser stopped the elements, and dev showed nothing because it sends no such list. `bun create fyrqo --with prismora` and `fyrqo add prismora` now put `lit-html` and `prismora` on the list.
  
  **What to do:** in an app that has Prismora already, run `fyrqo add prismora` once.
  
  `fyrqo build` warns when a library or your own browser code makes a Trusted Types policy that your Content-Security-Policy does not allow. The warning names the policy, the file and the line to add. An app that uses Lit in another way sees it too: add the name to `csp: { 'trusted-types': [...] }`, and keep `fyrqo` there.
- b114233: Register the service worker of `pwa` under `securityHeaders({ preset: 'strict' })`, which every new app has: it goes through the `fyrqo` Trusted Types policy, which accepts the address of that worker and no other. Apps with `pwa` and the strict preset work offline from the next build on. With a `trusted-types` list of your own, keep `fyrqo` in it.
  
  `bun create fyrqo --with pwa` and `fyrqo add pwa` now set an icon too, `public/favicon.svg`, with `@resvg/resvg-wasm` as a dev dependency: browsers offer to install an app only when it has one.
  
  Changes (Apps): the build warns when `pwa` has no icon.
  
  **What to do:** run `fyrqo add pwa` again in an app made before. Or set `icon`, or `pwa: { display: 'browser' }` for an app that only has to open offline.
  
  Changes (Apps): an app with a PWA has another inline script to register its worker (`<script>if("serviceWorker"in navigator)…`).
  
  **What to do:** nothing. If you wrote its hash into a Content-Security-Policy yourself, write the new one.
  
  A page whose text shows something like `(//[a-z])` no longer stops the worker from installing.
- 6c5980f: The starters' `AGENTS.md` says that a row of `<For>` follows its object, and that a list whose data is fetched again needs a `key`, set on the list.
- 428041d: The project notes of a new app say to start the built server with `bunx fyrqo start` or `NODE_ENV=production bun dist/index.js`, so that it reads `.env.production`.
- 93d9752: New apps start with TypeScript 7.1, Biome 2.6.11 and the types of Bun 1.5.

## 0.11.9

### Patch Changes

- a3fdd0b: The starters' `AGENTS.md` says when an imported `use…` hook makes a component an island, that it never does so for a page or layout, and why these belong in their route file.
- f263e17: The starter's `AGENTS.md` says how to protect a section: with a `guard` in its `+layout.tsx`.

## 0.11.8

### Patch Changes

- 92fe56f: Keep server-rendered children in islands, translate literal route segments with `i18n.translatePaths` and control prefetch memory with `navigation.prefetchMaxEntries` and `navigation.prefetchMaxBytes`. Add `css.fontFallbacks`, Cloudflare image transformations and opt-in Vercel ISR for public pages. Validate element module names and activation modes before generating browser imports. Update starter guidance for static slots and support Prismora 0.15 and 0.16 in themed starters.

## 0.11.7

### Patch Changes

- New apps depend on `fyrqo` ^0.21.0.

## 0.11.6

### Patch Changes

- New apps depend on `fyrqo` ^0.20.3.

## 0.11.5

### Patch Changes

- New apps depend on `fyrqo` ^0.20.2.

## 0.11.4

### Patch Changes

- New apps depend on `fyrqo` ^0.20.1.

## 0.11.3

### Patch Changes

- 38c98a5: Translate shared labels at render time, audit exactly what each route serves and review optional translation drafts before publication. Configure language, script, direction, detection, indexing and edge redirects per app. The loading report separates catalogs, scripts and source maps.
  
  Define named apps alongside shared settings in one config. Select a default, use the terminal picker or run a chosen set with bounded parallelism in dev, build and preview. New service starters keep translations with their UI and include the relevant project commands.

## 0.11.2

### Patch Changes

- New apps depend on `fyrqo` ^0.19.1.

## 0.11.1

### Patch Changes

- dc69f0c: The starter checks route filters with the same rules as Fyrqo. A star inside a longer path needs a nonempty segment. For example, `/api/*` matches the sample endpoint `/api/hello` and leaves out `/api`.
- 080115a: New projects use Fyrqo `^0.19.0`. Choose `--with prismora` for the default palette and `@prismora/elements` `^0.13.0`. If you generate a complete theme later, `fyrqo add prismora --dry-run` shows how to remove the extra palette from an unchanged starter.

## 0.11.0

### Minor Changes

- e25f430: Choose a single app, a workspace or multiple services when creating a project. New projects default to pages and a typed API, install dependencies and initialize Git where needed. Use `--kind app` for pages alone or `--no-install --no-git` to handle setup yourself. Save answers in JSON or use a reviewed local or HTTPS template.
  
  Use `fyrqo sync --workspace` for shared contracts, `fyrqo add` for optional features and `fyrqo g` for files that follow your project's directories and schema library. Preview changes with `--dry-run`. Use `fyrqo add --npm` when a package shares a feature's name. Test one service with `loadApp(root, { service })`. The in-process test handler builds the local Rust addon for `rust:` imports. Keep build-only schema constants out of the Rust runtime and infer response bodies from third-party schemas.

## 0.10.9

### Patch Changes

- New apps depend on `fyrqo` ^0.17.5.

## 0.10.8

### Patch Changes

- New apps depend on `fyrqo` ^0.17.4.

## 0.10.7

### Patch Changes

- New apps depend on `fyrqo` ^0.17.3.

## 0.10.6

### Patch Changes

- New apps depend on `fyrqo` ^0.17.2.

## 0.10.5

### Patch Changes

- New apps depend on `fyrqo` ^0.17.1.

## 0.10.4

### Patch Changes

- New apps depend on `fyrqo` ^0.17.0.

## 0.10.3

### Patch Changes

- New apps depend on `fyrqo` ^0.16.1.

## 0.10.2

### Patch Changes

- New apps depend on `fyrqo` ^0.16.0.

## 0.10.1

### Patch Changes

- New apps depend on `fyrqo` ^0.15.1.

## 0.10.0

### Minor Changes

- 6422cca: Use fyrqo check --json to inspect routes and islands. Connect fyrqo mcp to search the installed guide offline, inspect an app and generate route files.

## 0.9.1

### Patch Changes

- fc0bb70: Keep the template's strict security headers when generating a config with `bun create fyrqo` or `fyrqo init`. Existing configs stay unchanged. Apps generated with 0.14.0 or create-fyrqo 0.9.0 should check their plugins against the security guide.

## 0.9.0

### Minor Changes

- c0f2393: Initialize a directory with `fyrqo init` and create route files with `fyrqo generate`. Preview either command with `--dry-run`. Choose a starter with `--kind` and select any supported TypeScript deployment adapter. The scaffolder now rejects missing option values, unknown flags and ambiguous arguments.

## 0.8.5

### Patch Changes

- fdfde18: Fyrqo's built-in HTTP features are plugins now (RFC 0031 §1), from the new `fyrqo/plugins`: `cors()`, `rateLimit()`,
  `cache()` (the response cache's store and CDN purge by tag), `compression()`, `etag()` and `securityHeaders()`
  (everything `security` holds, `preset: 'strict'`, CSP nonces, SRI, Trusted Types and change reports included). Each
  takes the options of the config key it replaces and answers as it did, at the same place in the request, on both
  runtimes. Nothing is on unless listed. A build that doesn't list one has none of its code: the server entry passes
  the handler only the built-ins in use, and the Rust binary is built with only their Cargo features (`cors`,
  `rate-limit`, `cache`, `etag`, `security-headers` of the `fyrqo` crate, `compression` of `fyrqo-server`). An app's
  plain server bundle is about 13 kB smaller (minified).
  
  The old keys (`backend.cors`, `app.rateLimit`, `app.cache`, `app.cdn`, `server.compression`, `app.etag`, `security`)
  keep working until 1.0. Each warns once per start with the line to write, and `fyrqo doctor` lists them. With both,
  the plugin wins. `definePlugin()` refuses the built-ins' names. An app's own Rust crate should depend on `fyrqo` with
  `default-features = false` (new crates do), so that the build decides which built-ins are in the binary. The starter
  lists `securityHeaders({ preset: 'strict' })` in place of `security`.

## 0.8.4

### Patch Changes

- New apps depend on `fyrqo` ^0.12.0.

## 0.8.3

### Patch Changes

- New apps depend on `fyrqo` ^0.11.3.

## 0.8.2

### Patch Changes

- New apps depend on `fyrqo` ^0.11.2.

## 0.8.1

### Patch Changes

- New apps depend on `fyrqo` ^0.11.1.

## 0.8.0

### Minor Changes

- eb39d1c: `fyrqo routes` lists every route (page, endpoint or both) and whether `backend.routes`, narrowed by `--include` / `--exclude`, serves it, and warns about a path that matches no route. `bun create fyrqo --include /api --exclude /api/internal` writes the lists into the new app's config. In a terminal, `bun create fyrqo` asks for what the flags leave out (name, TypeScript or Rust, where it deploys, which routes it serves); `--yes` or no terminal takes the defaults.
- 777a480: New apps start with `security: { preset: 'strict' }`: a CSP with Trusted Types, Subresource Integrity, `DENY` framing, COOP and CORP `same-origin`, a Permissions-Policy and HSTS.

## 0.7.5

### Patch Changes

- New apps depend on `fyrqo` ^0.10.0.

## 0.7.4

### Patch Changes

- New apps depend on `fyrqo` ^0.9.1.

## 0.7.3

### Patch Changes

- New apps depend on `fyrqo` ^0.9.0.

## 0.7.2

### Patch Changes

- New apps depend on `fyrqo` ^0.8.1.

## 0.7.1

### Patch Changes

- 61bda3b: New apps depend on the current `fyrqo` release (0.7.1 shipped without a create-fyrqo release, so `bun create fyrqo` wrote `^0.7.0`). From now on a release that moves `fyrqo` releases create-fyrqo with it.

## 0.7.0

### Minor Changes

- 24a76f5: Fyrqo is one package (RFC 0010). The adapters and the Tauri target are part of `fyrqo` now, under new import paths, and an app needs no other Fyrqo dependency:
  
  | Before | Now |
  | --- | --- |
  | `@fyrqo/adapter-node` (and every other adapter) | `fyrqo/adapters/node` |
  | `@fyrqo/adapter-cloudflare/runtime` | `fyrqo/adapters/cloudflare/runtime` |
  | `@fyrqo/target-tauri`, `@fyrqo/target-tauri/client` | `fyrqo/tauri`, `fyrqo/tauri/client` |
  
  `bunx fyrqo migrate one-package` makes these changes for you (imports, tsconfig and `package.json`).
  
  Every other import (`fyrqo`, `fyrqo/server`, `fyrqo/config`, …) is unchanged. `wrangler`, `@cloudflare/workers-types` and `@tauri-apps/api` are optional peers of `fyrqo`, installed by the apps that deploy there (`fyrqo add cloudflare` does it). The `@fyrqo/*` packages get one last release that re-exports the new paths, and are then deprecated; replace them in your imports and remove them from `package.json`. `fyrqo sync` writes the route, channel and API types for the new paths (`fyrqo/router`, `fyrqo/realtime`, `fyrqo/client`).
  
  `create-fyrqo`: new apps depend on `fyrqo` alone and import their adapter from `fyrqo/adapters/<name>`.

## 0.6.1

No changes in this release.

## 0.6.0

No changes in this release.

## 0.5.0

### Minor Changes

- 2929509: Typed routes (RFC 0004). `fyrqo sync`, `dev` and `build` write `.fyrqo/types/routes.d.ts`, and types take a route id: `PageProps<'/blog/[slug]'>` reads `data` from the page's loader and `form` from its action, `RequestContext<'/blog/[slug]'>` and `LayoutProps<'/blog'>` type `params`. The compiler fails the build when an id doesn't match its file (`routes.checkIds`). `href('/blog/[slug]', { slug }, { search, hash })` from `fyrqo` and `fyrqo/navigation` builds type-checked links, inlined when its arguments are literals. A page or endpoint can `export const search = s.object(…)` to get a parsed, defaulted and typed `ctx.search` / `props.search`; invalid values fall back to their defaults, or answer 400 with `routes.invalidSearch: '400'`. The API client (`createClient`) takes route ids typed from endpoint handlers (`json()` is now typed), and `connect('chat')` is typed from `src/channels`. `fyrqo migrate typed-routes` rewrites generic `PageProps<T>` uses; the generic forms keep working. The starter uses route ids.

## 0.4.0

### Minor Changes

- 9b8f2b0: `fyrqo add cloudflare` installs the Cloudflare adapter with wrangler and the Workers types, writes a `wrangler.jsonc` (or lists the keys to remove from an existing config) and sets the adapter in `fyrqo.config.ts`. `bun create fyrqo --adapter cloudflare` starts a new Workers app. The new Cloudflare guide covers setup, bindings, dev, `src/worker.ts`, channels, storage, Rust, environments and migration.

## 0.3.1

No changes in this release.

## 0.3.0

No changes in this release.

## 0.2.0

No changes in this release.

## 0.1.7

No changes in this release.

## 0.1.6

No changes in this release.

## 0.1.5

No changes in this release.

## 0.1.4

No changes in this release.

## 0.1.3

### Patch Changes

- 8a1cb78: New apps get an `AGENTS.md` (and a `CLAUDE.md` that imports it): commands, route files, data flow, island and signal rules, JSX differences from React and common mistakes, with a section for the chosen adapter and backend, so AI coding assistants write correct Fyrqo code.

## 0.1.2

No changes in this release.

## 0.1.1

No changes in this release.

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.
