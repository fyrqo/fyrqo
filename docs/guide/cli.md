---
title: CLI
description: fyrqo dev, build and preview. Plus create-fyrqo to scaffold new apps.
section: Reference
order: 1
---

# CLI

```bash
fyrqo <command> [options]
```

| Command | What it does |
| --- | --- |
| `fyrqo init` | Preview with `--dry-run`, then add missing starter files in the current folder or `--root <dir>`. Existing files stay untouched. |
| `fyrqo generate <kind> <name>` | [Generate files](#generate-files) for routes, contracts, islands, stores and channels. Alias `fyrqo g`. Use `--dry-run` to preview the path. In projects with services, choose one with `--service <name>`. |
| `fyrqo dev [name]` | Dev server with live updates. Rebuilds on save and updates open pages in place (see [Live updates](#live-updates)); build errors show in the terminal and as an overlay in the browser. With [`services`](/docs/services#fyrqo-dev), every service |
| `fyrqo build` | Production build with a [route report](#build-reports), server bundle, island chunks, CSS, size report and budgets, then the adapter. With [`services`](/docs/services), each one into `dist/<name>/`; `fyrqo build billing` builds that one |
| `fyrqo preview [name]` | Serves the production build: the server bundle, or the Rust binary with `--runtime rust`. A static build is served as a static host serves it: compressed unless `server.compression` says otherwise (`false` serves it uncompressed, settings are used as given), so a local Lighthouse run measures what visitors download |
| `fyrqo start` | Runs the build as production does: the TS server, or the Rust binary it was built for. `fyrqo start billing` runs that [service](/docs/services#fyrqo-build-and-fyrqo-start); without a name, every service, a process each |
| `fyrqo routes [service]` | Lists every route (page, endpoint or both), whether `backend.routes`, narrowed by `--include` / `--exclude`, serves it, and its effective [route rules](/docs/routing#route-rules) for its page and each method, with where each value came from; warns about a path that matches no route |
| `fyrqo jobs [list] [--service name]` | Lists the [jobs](/docs/jobs) of the last build: their options, schedule and next run |
| `fyrqo jobs failed` | The dead letters (`--limit <n>`, default 100), with the `database` driver: what every instance shares |
| `fyrqo jobs retry <id>` | Queues a dead letter again, its attempts counted from zero |
| `fyrqo jobs send <name> [json]` | Queues a run of a job, with a JSON payload, for a server's runner to pick up |
| `fyrqo check` | Check project setup, routes and island modules without bundling. Use `fyrqo check --json` for diagnostics and the island list. Errors exit 1 |
| `fyrqo mcp` | Run the [local assistant tools](/docs/ai) over stdio |
| `fyrqo doctor` | Checks the project and says how to fix what it finds: a Bun too old, old `@fyrqo/*` packages, a different installed `fyrqo`, config options that don't exist, a Rust crate on another release of the `fyrqo` crate, generated types missing or older than the routes, `tsconfig.json` without them, `.env` files git would commit. Exits with 1 when something must be fixed |
| `fyrqo info` | Prints the versions (Fyrqo, Bun, Node), the OS, the adapter, the backend and the features in use, to paste into a bug report. No secrets and no environment values |
| `fyrqo sync` | Writes generated types (`.fyrqo/types`: route ids and channels (`routes.d.ts`), CSS imports, `rust:` imports, the public environment variables the config declares (`env.d.ts`), the API client, each of `clients` from its OpenAPI document (`clients/<name>.d.ts`; it fetches a URL's and keeps a copy in `clients/<name>.json`, which builds read: see [Other services' APIs](/docs/openapi#other-services-apis)), and the adapter's `platform`, such as Cloudflare bindings from `wrangler.jsonc`; with a crate, `.fyrqo/rust/routes.rs`). `fyrqo dev` writes them too, and `fyrqo build` all but the adapter's |
| `fyrqo api diff <old> <new>` | Compares two OpenAPI documents (files, URLs or packages) and lists each change as breaking or not for a client of the old one. `--fail-on breaking` exits with 1 on a breaking change (a CI gate), `--json` prints the changes as JSON; 2 when a document can't be read. See [Breaking changes](/docs/openapi#breaking-changes) |
| `fyrqo migrate typed-routes` | Rewrites `PageProps<T>`, `LayoutProps` and `RequestContext` in route files to their route ids (`PageProps<'/blog/[slug]'>`). Review the diff; the generic forms keep working |
| `fyrqo migrate one-package` | Moves an app from the `@fyrqo/*` packages to `fyrqo` alone (0.7): rewrites imports such as `@fyrqo/adapter-node` to `fyrqo/adapters/node` in code and tsconfig, removes `@fyrqo/*` from package.json and depends on `fyrqo`. Then run your install. An import with no public path now is reported, not changed |
| `fyrqo i18n extract` | Brings every translation catalog in step with the code ([Translation](/docs/i18n)) |
| `fyrqo i18n status` | Translated, fuzzy and missing messages per locale |
| `fyrqo i18n check` | Fails on broken translations, or a locale under `--min <percent>`; `--no-fuzzy`, `--no-ai` (for CI) |
| `fyrqo i18n add <locale>` | A new catalog, and the locale in the config; `--from <locale>` copies one |
| `fyrqo i18n prune` | Drops obsolete messages |
| `fyrqo add <names>` | Adds npm packages, or crates with `crate:<name>`; suggests Rust equivalents for server packages in portable apps. `fyrqo add <feature>` installs what a feature needs (see [below](#feature-packages)); `fyrqo add cloudflare` also sets the app up for [Cloudflare](/docs/cloudflare) |
| `fyrqo tauri init [--service name]` | Scaffolds `src-tauri` ([Apps](/docs/apps)); `--identifier com.example.app` |

| Option | What it does |
| --- | --- |
| `--runtime <ts\|rust>` | Build for this runtime (env `FYRQO_RUNTIME`; default `backend.runtime`) |
| `--include <paths>` | Serve only the routes under these comma-separated paths (env `FYRQO_ROUTES_INCLUDE`) |
| `--exclude <paths>` | Leave out the routes under these paths (env `FYRQO_ROUTES_EXCLUDE`) |
| `--port <n>` | Port for `dev` and `preview`. Default 3977 for dev and 3978 for preview |
| `--workers <auto\|n>` | The built server (`bun dist/index.js`, `node dist/node/index.js`, `dist/server/app`): how many run requests in parallel (env `FYRQO_WORKERS`; default `server.workers`). See [Capacity](/docs/deployment#capacity) |
| `--jobs <on\|off\|only>` | The built server: run the [jobs](/docs/jobs#where-jobs-run) next to HTTP (`on`), not at all (`off`, HTTP only), or alone with no HTTP (`only`) (env `FYRQO_JOBS`; default `server.jobs`) |
| `--strict-port` | Fail if the port is taken, instead of moving to the next free one |
| `--root <dir>` | Project root (default: current directory). Its [`.env` files](/docs/server-and-browser-code#env-files) are the ones read, not those of the folder the command is run from |
| `--cf-env <name>` | Cloudflare: the Wrangler environment to build, sync or dev for (env `CLOUDFLARE_ENV`) |
| `--sbom` | `build`: also write the app's SBOM, CycloneDX JSON, to `dist/sbom.cdx.json` (config `sbom`). See [Supply chain](/docs/security#supply-chain) |
| `-v`, `--version` | Prints the version |
| `-h`, `--help` | Prints usage |

## Build reports

```bash
fyrqo build                         # progress, budgets and routes
fyrqo build web --report summary    # just the totals and progress for one service
fyrqo build --report files          # list browser files and write loading.json
```

`--report routes` is the default. Each service reports elapsed time as the build moves through
server compilation, browser bundling, compression, styles and packaging. All modes enforce the same budgets.

| Mode in the route table | What the build measured |
| --- | --- |
| `static` | A written HTML page or GET response, including concrete paths for dynamic entries and translations. The static adapter also writes a 404 page. |
| `cache` | A rendered response that starts the revalidation cache. |
| `request` | A server-rendered page (SSR), client-rendered page, form action or API method. Sizes are unknown until a request, so the build prints a dash and never calls a handler just to measure it. |

**Bytes** counts the uncompressed response body, including inline scripts, styles and SVG.
**Assets** counts distinct local paths referenced directly by that HTML in scripts, island entries,
stylesheets, preload links, icons, manifests and media sources. It ignores query strings and fragments.
The same path counts once per page and once in the overall set. External URLs, CSS dependencies, imports
inside JavaScript and assets selected at runtime are outside that count. It estimates neither network
requests nor the total bytes a visitor downloads. **JS** counts the distinct browser JavaScript files reachable from that page's route pattern.
**Lazy** counts files reached only through dynamic imports. **Static KiB** measures the Brotli size of the scripts reachable through static imports. **All KiB** includes the lazy subset too. An eager dependency of an island can still wait for that island to start. These columns use the same dependency graph as the size report
in `.fyrqo/sizes.json`. They can overlap with **Assets**. Never sum the rows to estimate a download.
The build total counts shared chunks once.

Image references include candidates from `picture`, `img[srcset]` and image preloads with `imagesrcset`. A browser selects among the alternatives according to media queries, supported formats, display density and the rendered size. Counting the paths does not imply all images transfer.

For an analysis of the HTML actually emitted, run `fyrqo build --report files`. The extra lines show estimated Brotli KiB. Each service writes `loading.json` in its work directory beside `sizes.json`. The default routes report and summary skip that extra output.

- Match a path in `documents` to its `profile` index in `profiles`. Variants sharing a route can emit different islands. The document also lists responsive image alternatives and local script references without measured sizes.
- Each document lists script preload hints in `preloads`. A hint may initiate an early request. Execution groups follow the actual script and island entries. Each production build clears any previous loading report.
- Initial JavaScript combines `immediate` (including the router) and `load`. The other groups are `idle`, `visible` (the default), `interaction`, `dynamic` and `inventoryOnly`. Each file belongs to its first matching group in that order. Shared dependencies count once. Dynamic imports can run at any time. The inventory can include conditional islands absent from the HTML.
- Each group's `brotli` is in bytes. Look up a file in `chunks` for its size, static imports and dynamic edges. Follow `from` in the profile back to an entry to see an import chain. An inventory-only file has no path from this document. Measure actual traffic with a cold browser visit and a deep link. The build cannot predict the viewport, browser cache, user actions or external scripts.
- `css.sheets` shows which routes reach each stylesheet and why it is shared or local. For layout isolation, set `css: { split: true, shared: 1 }` and import family styles from their nested layout. Routes with the same ordered files reuse one output. Root styles, error boundaries and loading views can still require global CSS. With a lower `shared` fraction, a file used by more than that share of routes becomes global.

The CLI caches Brotli measurements for the last production build under the service's work directory.
It reuses a measurement only for identical bytes with the same compression runtime. A changed file
is measured again, even when it has the same name and length. Development skips size checks.
Use `--report summary` to skip HTML analysis on large exports. During long measurements the CLI reports how many JavaScript files it has processed. It measures at most two at once.

The static adapter prints the number of files in its output directory after writing previews and host metadata. This includes copied public files and the 404 page. The rendered total covers response bodies only. A postbuild script can add more files after the CLI exits.

## Generate types from project schemas

Put `types` in the root configuration. `fyrqo sync` and the first development build run each command in order before writing route declarations. Each entry is an executable and its arguments, run from the project root without shell expansion. A failure stops the sequence and identifies the command by index. Only configure commands you trust.

```ts
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  types: {
    generate: [['bun', 'run', 'generate-models']],
    inputs: ['schema.json', 'scripts/models.ts'],
  },
})
```

Define `generate-models` in your package scripts. For example, it can read a JSON Schema file and write TypeScript models. With Prisma, put the schema and generator configuration in the inputs and run your installed generator. For Drizzle, list the schema modules and run the script that exports your validation schemas. With Kysely or SQL, pair the generated row types with runtime schemas at the API boundary. A TypeScript type alone does not validate incoming data.

During development, list individual input files in existing directories. A save reruns the sequence once across services. Exclude the files the generator writes. The build after generation includes source modules written during that pass, so their watcher events do not queue a second build. Without `inputs`, restart development or run `fyrqo sync` to regenerate. Production builds never launch these commands. Run `fyrqo sync` first in CI or check generated files into source control.

## Generate files

Preview the paths first. Remove `--dry-run` to write them. In a service project add `--service <name>`
to choose the service's source directory.

```sh
fyrqo g page /account --dry-run
fyrqo g route '/users/[id]' --methods GET,PATCH --dry-run
fyrqo g island Counter --dry-run
fyrqo g store cart --dry-run
fyrqo g channel chat --dry-run
```

- `page`, `layout`, `server`, `error` and `404` write one route file under `routesDir`.
- `route` writes a server endpoint. When the source directory contains a `contracts` folder, it also
  creates a contract under that folder and a Bun test next to the endpoint. Use `server` for a plain
  handler or `contract` to generate just the contract for a path.
- `--methods` defaults to GET. Use a comma-separated list of GET, POST, PUT, PATCH and DELETE.
  A plain endpoint also accepts OPTIONS.
- `island`, `store` and `channel` take a name starting with a letter, followed by letters, digits or
  underscores. They write to `components`, `stores` and the configured `channelsDir` under the source
  directory. `fyrqo add store cart` and `fyrqo add channel chat` are shortcuts.

Each command checks every destination before writing. It refuses symlinks and existing files. Run
`fyrqo sync` to refresh the route and channel types.

## Feature packages

Some features use another project's tool: image codecs, an SVG renderer, a layout engine, Wrangler, Tauri. Those
packages are your app's dev dependencies, never Fyrqo's (not even optional ones), so an app installs only what it
uses. A build that needs one that is missing stops with the command to run. `fyrqo add <feature>` runs the same
command, with no versions: your package manager picks the latest and your lockfile keeps it.

| Feature | Install | `fyrqo add` |
| --- | --- | --- |
| [`<Image>`](/docs/images#install) | `bun add -d @jsquash/avif @jsquash/jpeg @jsquash/oxipng @jsquash/png @jsquash/resize @jsquash/webp` | `fyrqo add images` |
| [App icons from an SVG](/docs/pwa#install) | `bun add -d @resvg/resvg-wasm` | `fyrqo add icons` |
| [Link preview images](/docs/head-seo#link-preview-images) | `bun add -d satori @resvg/resvg-wasm @fontsource/inter` | `fyrqo add og` |
| [Cloudflare](/docs/cloudflare#setup) | `bun add -d wrangler @cloudflare/workers-types` | `fyrqo add cloudflare` |
| [`fyrqo/tauri/client`](/docs/apps#install) | `bun add -d @tauri-apps/api` | `fyrqo add tauri` |

Upgrading from 0.7: `fyrqo` 0.8 no longer installs the image codecs and resvg, and lists no optional peers. An app
that uses `<Image>`, app icons from an SVG, link preview images, Cloudflare or Tauri runs the matching command once.


## Live updates

`fyrqo dev` rebuilds when you save and updates the pages you have open without reloading them:

- **A page, layout, component or server file:** the page is fetched again and morphed into place, the way client
  navigation does it. Scroll, focus, what you typed and open `<details>` stay as they are. An island whose code and
  props did not change keeps its state, and stores keep their values. An island whose code changed renders again
  from the new code.
- **Only CSS:** the stylesheets are swapped; nothing else in the page is touched.
- **`fyrqo.config.ts`:** the page reloads. The watcher switches to the configured source and public folders and releases the old ones.
- **A build error:** an overlay shows it; the fix updates the page and closes the overlay.

The watcher groups file notifications from a single save. If you save again during a rebuild, the next build picks up those changes together. The dev server releases
generated modules from Bun's cache after each attempt. It discards failed builds and continues serving the last successful page.
The previous generation remains available for outstanding asset requests. The live server keeps its
manifest in memory and skips writing deployment files. On server-only edits, unchanged browser bundles
share storage between generations when the filesystem supports hard links and no plugin writes files. Edits to known CSS files
can skip JavaScript bundling. When a linked stylesheet changes, the browser loads its replacement before
removing the old link. It can do this without running the page loader again. Inline styles and changes between
linked and inline styles use the page response.

Development serves public files directly. For an edit confined to known TypeScript inputs, the live server can reuse the island loader, stylesheets and extracted assets. The build compares the ordered CSS imports before reusing styles. CSS transpilation and file-writing plugins disable stylesheet reuse. The watcher follows local images and fonts referenced by CSS, including files in linked folders. When only a stylesheet uses an image or font, editing that asset can swap the sheet without running page loaders. Assets also imported by code still trigger a full rebuild. Each service reuses unchanged JSX transforms from its previous
server and browser builds separately. A change to the source or compiler options, including public environment
values, invalidates that transform. Modules with translation enabled are compiled against the current catalog.
Multi-route dev servers split server code at page, endpoint and layout boundaries. Each service resolves new
imports on every rebuild and reuses unchanged modules between code edits. Keep request data on the request.
A module-level value can outlive the edit of another route. When a server edit affects only known page trees,
other open pages can skip the update. An edit to shared hooks, a change in CSS dependencies, a config reload,
translation, or recovery from a failed build can require a wider update. Generation and portability checks
still run as configured. Production bundling is unchanged.

For local server builds, Fyrqo inspects the first import graph. Installed JavaScript packages that only
reach installed JavaScript and JSON can stay loaded in Bun between edits. Packages that import styles,
images, JSX or linked source still go through the build plugins. Restart dev after installing a dependency.
Browser bundles and production builds keep their usual dependency and boundary checks. Only production builds calculate compressed size budgets.
Builds without islands omit the island loader code from the server manifest.

Every file the build reads is watched, not only `src/` and `public/`: a package linked from outside the project
(`file:`, `link:`, a workspace) and modules or CSS imported from another folder are seen too. Installed packages
change only with an install, so `node_modules` is not watched.

After each update the page gets a `fyrqo:dev-update` event (`detail.kind` is `'css'` or `'update'`), for code
that must redo something by hand. If an update can't be applied, the page reloads.

## Ports

Fyrqo's dev server defaults to **3977** ("FYRQ" on a phone keypad), so it doesn't collide with the many tools that use 3000, 5173 or 8080. If the port is taken, Fyrqo uses the next free one and prints:

```bash
port 3977 is in use, using 3978
```

Preview starts one port above dev, normally **3978**. Both commands try up to `portAttempts` ports
(default 20), including the preferred one. At 65535 the search continues below the preferred port.
Use `--port 0` to let the OS assign a port, or `--port 4100 --strict-port` to require exactly 4100.
Local preview binds `127.0.0.1`. Use the URL printed after binding. A deployment's `PORT` or `HOST` does not override the local preview.
Rebuild older Rust binaries to get preview retries. [Named services](/docs/services) can each have a port.

Production servers built by the Bun, Node and Deno adapters follow the hosting convention instead: they listen on `$PORT`, or 3000.

## create-fyrqo

```bash
bun create fyrqo my-app                       # Bun server
bun create fyrqo my-site --adapter static     # static site
bun create fyrqo my-app --adapter cloudflare  # Cloudflare Workers
bun create fyrqo my-api --backend rust        # compiled to Rust, with a server/ crate
bun create fyrqo my-api --include /api        # serves /api and what is under it (backend.routes)
```

In a terminal, `bun create fyrqo` asks for what the flags leave out: the name, TypeScript or Rust, where it
deploys, and which routes the app serves (all, only some, or all but some). `--yes`, or no terminal (CI), takes the
defaults: TypeScript, the Bun server, every route.

The template contains a layout, a home page with a counter island, a stylesheet, a favicon, `fyrqo.config.ts`, a strict `tsconfig.json`, `.gitignore`, and an `AGENTS.md` (with a `CLAUDE.md` that imports it) that tells AI coding assistants how to write Fyrqo code for this app.
