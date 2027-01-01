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

Use `fyrqo --help` or append `-h` or `--help` to a command, including nested commands such as
`fyrqo i18n extract --help`. The help of a command has its own lines and the options that it reads. Help never runs the
command or loads the project's configuration. Arguments after `--` do not request help.

| Command | What it does |
| --- | --- |
| `fyrqo init` | Preview with `--dry-run`, then add missing starter files in the current folder or `--root <dir>`. Existing files stay untouched. |
| `fyrqo generate <kind> <name>` | [Generate files](#generate-files) for routes, contracts, islands, stores and channels. Alias `fyrqo g`. Use `--dry-run` to preview the path. In projects with services, choose one with `--service <name>`. |
| `fyrqo dev [name]` | Dev server with live updates. Rebuilds on save and updates open pages in place (see [Live updates](#live-updates)); build errors show in the terminal and as an overlay in the browser. See [app selection](/docs/services#selecting-apps) for named services |
| `fyrqo build` | Production build with a [route report](#build-reports), server bundle, island chunks, CSS, size report and budgets, then the adapter. With [`services`](/docs/services), each selected app into `dist/<name>/`; `fyrqo build billing` builds that one |
| `fyrqo preview [name]` | Serves the production build: the server bundle, or the Rust binary or the server in Duoryn that it was built for. A static build is served as a static host serves it: compressed, with the settings of `compression()` where the app lists it, so a local Lighthouse run measures what visitors download |
| `fyrqo config show [name]` | Inspect effective options and their sources with private values redacted. Use `fyrqo config diff first second` to compare apps |
| `fyrqo resources [name]` | Inspect enclosing CPU, memory and filesystem capacity, requested limits and utilization targets |
| `fyrqo deploy proxy <name>` | Serve the [built-in TCP proxy](/docs/blue-green#built-in-tcp-proxy) independently of the two application slots |
| `fyrqo deploy plan [name]` | Resolve [deployment plans](/docs/blue-green). Use `fyrqo deploy apply name --release <revision>` with a prepared target |
| `fyrqo start` | Runs the build as production does: the TypeScript server, the Rust binary or the server in Duoryn, whichever it was built for. `fyrqo start billing` runs that [service](/docs/services#fyrqo-build-and-fyrqo-start); without a name, every service, each with a process and [a port of its own](/docs/services#fyrqo-build-and-fyrqo-start) |
| `fyrqo routes [service]` | Lists every route (page, endpoint or both) and realtime channel, whether `backend.routes`, narrowed by `--include` / `--exclude`, serves it, the layouts that cover each endpoint, the `summary` of its methods, and its effective [route rules](/docs/routing#route-rules) for its page and each method, with where each value came from. It says why [only the server caches](/docs/rendering#behind-a-guard-or-a-hook) a route with `revalidate`, and warns about a path that matches no route |
| `fyrqo jobs [list] [--service name]` | Lists the [jobs](/docs/jobs) of the last build: their options, schedule and next run |
| `fyrqo jobs failed` | The dead letters (`--limit <n>`, default 100), with the `database` driver: what every instance shares |
| `fyrqo jobs retry <id>` | Queues a dead letter again, its attempts counted from zero |
| `fyrqo jobs send <name> [json]` | Queues a run of a job, with a JSON payload, for a server's runner to pick up |
| `fyrqo check` | Check project setup, routes and island modules without bundling, and name [files and exports that are a letter off](/docs/routing#names-that-are-a-letter-off). Use `fyrqo check --json` for diagnostics and the island list. It notes an app whose [callers get no types](/docs/existing-api#types-for-its-callers). Errors exit 1. `fyrqo check --targets` lists [what stays JavaScript on Duoryn and Rust](#what-stays-javascript-on-duoryn-and-rust) |
| `fyrqo packages [name]` | Checks which [npm packages compile to Rust](/docs/rust-backend#npm-packages) and writes `fyrqo.packages.json`. `--check` writes nothing and exits with 1 when the file is out of date (CI), `--target rust` checks for one target |
| `fyrqo mcp` | Run the [local assistant tools](/docs/ai) over stdio |
| `fyrqo doctor` | Checks the project and says how to fix what it finds: a Bun too old, old `@fyrqo/*` packages, a different installed `fyrqo`, config options that don't exist, a Rust crate on another release of the `fyrqo` crate, two services with the same address, generated types missing or older than the routes, `tsconfig.json` without them, `.env` files git would commit. Exits with 1 when something must be fixed |
| `fyrqo info` | Prints the versions (Fyrqo, Bun, and the Node version Bun stands for), the OS, the adapter, the backend and the features in use, to paste into a bug report. No secrets and no environment values |
| `fyrqo sync --workspace` | [Generate declarations for the workspace](#workspace-types), contracts first. |
| `fyrqo sync` | Writes generated types (`.fyrqo/types`: route ids and channels (`routes.d.ts`), the comparison of [each channel with its contract](/docs/realtime) (`channels.ts`), CSS imports, `rust:` imports, the public environment variables the config declares (`env.d.ts`), the API client, each of `clients` from its OpenAPI document (`clients/<name>.d.ts`; it fetches a URL's and keeps a copy in `clients/<name>.json`, which builds read: see [Other services' APIs](/docs/openapi#other-services-apis)), and the adapter's `platform`, such as Cloudflare bindings from `wrangler.jsonc`; with a crate, `.fyrqo/rust/routes.rs`). `fyrqo dev` writes them too, and `fyrqo build` all but the adapter's |
| `fyrqo api verify <url> --contracts <package-or-file>` | Check a deployed API against [local OpenAPI contracts](/docs/openapi#contracts-across-repositories) |
| `fyrqo api diff <old> <new>` | Compares two OpenAPI documents (files, URLs or packages) and lists each change as breaking or not for a client of the old one. `--fail-on breaking` exits with 1 on a breaking change (a CI gate), `--json` prints the changes as JSON; 2 when a document can't be read. See [Breaking changes](/docs/openapi#breaking-changes) |
| `fyrqo translator [--languages de,ta] [--port 8790] [--host <address>] [--workers <n>] [--folder <dir>] [--fetch-only]` | Serves Mozilla's translation models for [text written after the build](/docs/i18n#a-translation-server-of-your-own). The key is in `MOZILLA_KEY`; `--fetch-only` fetches the models and ends |
| `fyrqo migrate typed-routes` | Rewrites `PageProps<T>`, `LayoutProps` and `RequestContext` in route files to their route ids (`PageProps<'/blog/[slug]'>`). Review the diff; the generic forms keep working |
| `fyrqo migrate one-package` | Moves an app from the `@fyrqo/*` packages to `fyrqo` alone (0.7): rewrites imports such as `@fyrqo/adapter-node` to `fyrqo/adapters/node` in code and tsconfig, removes `@fyrqo/*` from package.json and depends on `fyrqo`. Then run your install. An import with no public path now is reported, not changed |
| `fyrqo i18n extract [--route <path>] [--locale <tag>] [--json]` | Update all translation catalogs or [just one page](/docs/i18n#update-one-page) |
| `fyrqo i18n inspect <phrase>` | Find source references and reasons for inclusion or exclusion |
| `fyrqo i18n status`, `fyrqo i18n diff` | Compare verified and shipped coverage or show source changes. Filter by `--locale` and `--route`, use `--json` for tools |
| `fyrqo i18n check` | Enforce shipped coverage with `--min <percent>` and reject broken entries. Use `--ci --no-fuzzy --no-ai` for [strict checks](/docs/i18n#release-checks) |
| `fyrqo i18n add <locale>` | Create a catalog and update a literal locale list. `--from <locale>` shows how to configure a source language |
| `fyrqo i18n export --locale <code>` | Print a compiled JSON dictionary |
| `fyrqo i18n import --locale <code> --file <path>`, `fyrqo i18n pull --locale <code>` | Stage drafts from a file or a configured store |
| `fyrqo i18n translate --locale <code> --dry-run` | Estimate a [drafting job](/docs/i18n#optional-drafts) before sending any approved text |
| `fyrqo i18n review --locale <code>`, `fyrqo i18n approve --locale <code> --key <id>` | Inspect proposals or clear review flags on a reviewed key |
| `fyrqo i18n prune` | Drops obsolete messages |
| `fyrqo add <feature>` | [Add a feature](#add-a-project-feature) in the current app or a named service. Preview with `--dry-run`. |
| `fyrqo add <names>` | Adds npm packages (`-d` or `--dev`: as dev dependencies), or crates with `crate:<name>`; suggests Rust equivalents for server packages in portable apps. `fyrqo add <feature>` installs what a feature needs (see [below](#feature-packages)); `fyrqo add cloudflare` also sets the app up for [Cloudflare](/docs/cloudflare) |
| `fyrqo tauri init [--service name]` | Scaffolds `src-tauri` ([Apps](/docs/apps)); `--identifier com.example.app` |

| Option | What it does |
| --- | --- |
| `--runtime <ts\|rust\|duoryn>` | Build for this runtime, or [develop on it](#development-on-the-runtime-of-the-build) (env `FYRQO_RUNTIME`; default `backend.runtime`) |
| `--system <name>` | Build for a server on this [system](/docs/deployment#build-for-another-system), such as `linux-arm64` (default `backend.system`, else this machine) |
| `--include <paths>` | Serve only the routes under these comma-separated paths. `fyrqo build` leaves the others out of the build; `dev`, `preview`, `start`, `routes` and the built server [narrow what is served](/docs/api-mode#narrow-a-deployment) (env `FYRQO_ROUTES_INCLUDE`) |
| `--exclude <paths>` | Leave out the routes under these paths, in the same places (env `FYRQO_ROUTES_EXCLUDE`) |
| `--service <name>`, `--all` | Select named apps for `dev`, `build` and `preview`. Use `--service` for a single app in translation commands |
| `--parallel[=N]` | Run selected apps concurrently, or all apps when no names are given. Defaults to two at a time when present |
| `--host <address>` | Bind dev or preview to an interface. Defaults to `127.0.0.1`. Use a LAN IP only on a network you trust. |
| `--port <n>` | Port for `dev` and `preview`. Default 3977 for dev and 3978 for preview |
| `--workers <auto\|n>` | The built server (`bun dist/index.js`, `node dist/node/index.js`, `dist/server/app`): how many run requests in parallel (env `FYRQO_WORKERS`; default `server.workers`). See [Capacity](/docs/deployment#capacity) |
| `--jobs <on\|off\|only>` | The built server: run the [jobs](/docs/jobs#where-jobs-run) next to HTTP (`on`), not at all (`off`, HTTP only), or alone with no HTTP (`only`) (env `FYRQO_JOBS`; default `server.jobs`) |
| `--strict-port` | Fail if the port is taken, instead of moving to the next free one |
| `--root <dir>` | Project root (default: current directory). Its [`.env` files](/docs/server-and-browser-code#env-files) are the ones read, not those of the folder the command is run from. The command decides whether they are those of `production` or `development` |
| `--cf-env <name>` | Cloudflare: the Wrangler environment to build, sync or dev for (env `CLOUDFLARE_ENV`) |
| `--sbom` | `build`: also write the app's SBOM, CycloneDX JSON, to `dist/sbom.cdx.json` (config `sbom`). See [Supply chain](/docs/security#supply-chain) |
| `-v`, `--version` | Prints the version |
| `-h`, `--help` | Prints usage |

A command stops at an option it does not read, such as a misspelt `--exlude`, and at one without a value, such as
`--exclude "$NOT_SET"`. The built server does the same. Options of your own go after `--`:
`bun dist/index.js --port 8080 -- --my-option`, or `fyrqo start -- --my-option`. An option of the server stops it there,
since the server would not read it. A package manager can hand on a `--` that you write for it, so leave that out:
`pnpm start --port 8080`.

## Resource controls

Use `--usage` with `inherit`, `full` or a percentage such as `95%`. Use `--cpu`, `--memory`, `--workers` and
`--build-jobs` for explicit allocations and pool sizes. See [resource controls](/docs/blue-green#resource-controls)
for scope, units, platform enforcement and storage limits. Inspection commands accept `--json`.

## What a build leaves in dist

`fyrqo build` makes the whole output in a folder beside `dist` (or `outDir`), and puts it in its place when everything
has succeeded: the checks, the budgets, the Rust compile, prerendering and the adapter. A build that fails or that you
stop leaves the last good one as it was, so a server that runs from it goes on, and can be started again.

- A successful build replaces everything in the folder. Keep no files of your own there.
- Where the folder itself can't be replaced, such as a Docker volume mounted at `dist`, the build writes its new files
  into it first and removes the old ones last.
- When `dist` is a link to another folder, that folder gets the build and the link stays.
- The build needs room for both versions while it runs. What a killed build leaves (`.dist.fyrqo-…`) is removed by the
  next one.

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

- `islands` says why each island is one, and the terminal prints it. `components` names what makes it an island with its line: an event (`onClick`), a `ref`, `signal()`, an imported hook such as `useCart()`, or `'use island'`. `brotli` counts its module with everything it imports statically, `own` the part that no other island and not the router needs: what a page saves without it. `parts` lists the files and packages in that own part by their minified bytes, largest first, and `routes` the patterns that can render it:

  ```text
  islands · why each is one, and the JavaScript it adds
    src/Chart.tsx · adds 8.10 KiB of 11.40 KiB · most from charts
      Chart · onClick, line 4
  ```

- `publicAssets` lists the files under `publicDir` with their `path`, original `bytes` and `included` flag after [per-app filtering](/docs/services#public-assets). It includes excluded filenames, so keep the report local.
- Match a path in `documents` to its `profile` index in `profiles`. Variants sharing a route can emit different islands. The document also lists responsive image alternatives and local script references without measured sizes.
- Each document lists script preload hints in `preloads`. A hint may initiate an early request. Execution groups follow the actual script and island entries. Each production build clears any previous loading report.
- Initial JavaScript combines `immediate` (including the router) and `load`. The other groups are `idle`, `visible` (the default), `interaction`, `dynamic` and `inventoryOnly`. Each file belongs to its first matching group in that order. Shared dependencies count once. Dynamic imports can run at any time. The inventory can include conditional islands absent from the HTML.
- `profiles[document.profile].initial` summarizes the measured initial modules once, with raw `bytes` and estimated `brotli` bytes. `depth` counts the deepest static dependency chain using each file's shortest path from HTML. Entry modules are round 1, their imports round 2, and so on. `requestDepth` treats initial modules with emitted preload hints as round 1. Both values are zero without measured initial files.
- Follow `initial.files[].from` for a static chain or `requestFrom` for the chain after hints. Each file records both depths and sizes. A chunk shared by several roots appears once. Deferred roots, dynamic edges and hints to files outside the initial graph do not increase these counts. This models discovery rounds, without predicting cache hits, scheduling, time to paint or actual network timings. Compare a browser trace before enabling [shared preloads](/docs/islands#preload-shared-static-imports).
- Each group's `brotli` is in bytes. Look up a file in `chunks` for its size, static imports and dynamic edges. Follow `from` in the profile back to an entry to see an import chain. An inventory-only file has no path from this document. Measure actual traffic with a cold browser visit and a deep link. The build cannot predict the viewport, browser cache, user actions or external scripts.
- `chunks[].kind` distinguishes `javascript` from translation `catalog` data. `totals.javascriptBrotli` and `totals.catalogBrotli` count unique emitted chunks. `maps` lists source maps separately and `totals.mapBytes` is their uncompressed size. `mapPolicy.javascript` reports `linked`, `hidden` or `disabled`. `mapPolicy.catalog` is `generated`. Exempt only the generated catalogs when checking executable bundles for missing maps.
- `documents[].visit` estimates transfers for this document. `initialBrotli` is the immediate and load groups. `reachableBrotli` also includes deferred and dynamic dependencies. `catalogBrotli` is the catalog subset of those reachable bytes. The latter two skip inventory-only chunks. Actual requests depend on the visitor and cache.
- [`elements[pattern]`](/docs/elements) breaks out each matched route's registration loader, dynamic dependencies and duplicate owners. It reuses the script measurements.
- `css.sheets` explains source imports, route coverage and promotion to shared CSS. `css.bundles` lists the actual outputs with a content ID, Brotli bytes, `href` for a linked sheet and the route patterns that use each local sheet. A shared output applies everywhere. Inline CSS text stays out of the report. `css.brotli.routes` adds the sizes of the local sheets for each pattern. Add `css.brotli.shared` for the page total. Use [layout splitting](/docs/styling#reusing-layout-styles) to reuse a layout across pages with different styles.
- `css.brotli.shared` measures the shared sheet, or the whole sheet with splitting off.
  `css.brotli.routes[pattern]` measures the additional sheet for that route. A missing key means
  zero extra CSS. Inline and linked sheets use the same Brotli measurement as `budgets.css`.
  Fonts and images are separate. Inlined bytes can compress differently in HTML.

The CLI caches Brotli measurements for the last production build under the service's work directory.
It reuses a measurement only for identical bytes with the same compression runtime. A changed file
is measured again, even when it has the same name and length. Development skips size checks.
Use `--report summary` to skip HTML analysis on large exports unless `budgets.routes` requires it. During long measurements the CLI reports how many JavaScript files it has processed. It measures at most two at once.

The static adapter prints the number of files in its output directory after writing previews and host metadata. This includes copied public files and the 404 page. The rendered total covers response bodies only. A postbuild script can add more files after the CLI exits.

### Checking individual pages in CI

Set [per-page limits](/docs/budgets#per-page-limits) with `budgets.pageJs` or `budgets.routes`.
For checks on a specific URL within a route pattern, run `fyrqo build --report files`.
This optional script checks the emitted home page in
`.fyrqo/loading.json`. Change the limits (KiB) and select other documents by `path` or `pattern`.
Use it alongside the build's overall budgets. Server-only URLs without emitted HTML need a
separate visit in a browser.

```js title="check-page.mjs"
import { readFileSync } from 'node:fs'

const report = JSON.parse(readFileSync('.fyrqo/loading.json', 'utf8'))
const home = report.documents.find(doc => doc.path === '/')
if (!home?.pattern) throw new Error('No emitted home route to check')
const js = report.profiles[home.profile]
const css = report.css.brotli
function check(name, bytes, limit) {
  if (bytes > limit * 1024) throw new Error(`${name} exceeds ${limit} KiB on ${home.path}`)
}
check('initial', js.immediate.brotli + js.load.brotli, 30)
check('deferred', js.visible.brotli + js.idle.brotli, 40)
check('interaction', js.interaction.brotli, 20)
check('dynamic imports', js.dynamic.brotli, 80)
check('CSS', css.shared + (css.routes[home.pattern] ?? 0), 20)
```

Review `unmeasured` entries separately. An interaction island can fetch on pointer intent, and a
dynamic import can run during startup. To investigate a slow first paint or largest contentful
paint, record a cold visit in the browser's Performance panel. Identify the paint and its element,
check request initiators and main-thread tasks before that paint, then match the chunk names to
`from` in the report. Repeat with the suspected import delayed. A static import path alone cannot
establish which dependency delayed paint.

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

## Workspace types

Run `fyrqo sync --workspace` in the directory with `package.json` and its `workspaces` array
(or `workspaces.packages`). Fyrqo resolves local member globs, including `!` exclusions, skipping
links, hidden directories, `node_modules`, `dist` and `target`. Only use it in trusted workspaces.
It runs the installed TypeScript compiler for packages marked `"fyrqo": { "contracts": true }`
and then runs `fyrqo sync` for each member with `fyrqo.config.ts`, one at a time. Each package
owns its `.fyrqo/types` folder. For an example of the exports and compiler settings, generate
a [monorepo](/docs/project-structure#starter-layouts).

Set `types: { workspace: false }` in an app to skip that app in a workspace pass. At the workspace
root it disables the pass. You can still run an individual app's `fyrqo sync`. A contracts package
opts in with its marker. Remove it if your own tooling manages that package's declarations.

## Add a project feature

```sh
fyrqo add api --dry-run
fyrqo add api
fyrqo add contracts
fyrqo add service billing
fyrqo add sessions --service billing
fyrqo add channel news --service billing
```

Choose one feature per command. `--dry-run` previews file paths and config additions.
Fyrqo edits literal objects and plugin arrays using the syntax tree. Existing comments, aliases,
plugin order and the first service on a shared dev port are preserved. A spread, computed key or
conflicting setting can require a manual edit. No existing route or contract is overwritten.
In a multi-service project use `--service name` for changes inside that service. Add a new service
at the project root.

| Feature | Files and settings |
| --- | --- |
| `api` | A sample GET endpoint at `/api/hello`, using the configured API directory and type choices when present |
| `contracts` | Enable shared contract generation, with a status contract, handler and test. Existing endpoints stay unchanged |
| `service <name>` | A new entry and status endpoint under `services/<name>`. On first use, keep the current app as the first service, normally `main`. From then on it [builds into `dist/main/`](/docs/services#fyrqo-build-and-fyrqo-start), so change the command that starts it |
| `i18n` | English source messages and a Spanish example catalog |
| `pwa` | Enable the PWA build, with `public/favicon.svg` as its icon when the app has that file and no `icon` yet |
| `api-docs` | Enable the OpenAPI document and API reference. Check who should have access before deployment |
| `sessions` | Sessions and a guarded endpoint at `/private`. Follow the [session guide](/docs/sessions) to provide the secret |
| `store <name>`, `channel <name>` | Generate a named store or realtime channel |
| `prismora` | Add `@prismora/elements`, use the [existing theme or default tokens](/docs/styling#using-a-design-system-prismora) and allow the Trusted Types policies of its elements where `securityHeaders` lists the allowed ones. Register only the controls your feature uses |
| `adapter <name>` | Set a deployment adapter. The Cloudflare adapter also checks Wrangler files and adds the development packages |

Use `--no-install` to edit dependencies without installing them. The CLI otherwise runs `bun install`
after new dependencies are added. Use `fyrqo add --npm <name>` for an npm package whose name
matches a feature. Run `fyrqo sync`, `fyrqo check` and your typecheck and tests after a change.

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
- `route` uses `create.types`, `create.schema` and `create.apiDir`. An existing API directory prefix
  in the path is used once. A contract-based route also gets a Bun test. Use `server` to write one
  plain handler at the exact supplied path, or `contract` for just the contract.
- `create.contractsDir` selects a folder relative to `srcDir`. Alternatively, set
  `create.contractsPackage` to the name of a unique contracts member in the same workspace.
  The generator writes contracts under that member's `src`. A service uses the directory of its start file.
  With no type preference, a local contracts directory or contracts package selects contracts.
  A configured schema alone selects route-local schemas. Otherwise you get a plain handler.
  These options affect new files only.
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
  props did not change keeps its state, and stores keep their values. A changed island binds the
  new code with compatible local signal values.
- **Only CSS:** the stylesheets are swapped; nothing else in the page is touched.
- **The code of a store**, in a module with `defineStore` or one that such a module imports, reloads the open pages that hold a store: they would go on with its old functions and fields.
- **Configuration changes** reload the page. Dev follows `fyrqo.config.ts`, the selected service’s start file and their statically resolved local imports, including nested settings and JSON files. It switches to new source and public folders and releases the old watchers. A broken config leaves the last good build running. Restart after changing installed packages or computed dynamic imports.
- **A build error:** an overlay shows it; the fix updates the page and closes the overlay.

For example, editing the button label or click handler in a component with
`const count = signal(0)` keeps the current count. Changing the initializer to `signal(5)`
or renaming the binding starts a new signal. This applies to direct declarations inside
the island function, including an imported alias for `signal`. The fresh signals get the same
values, not copies, before the replacement binds its effects: an object that two signals share is still one object.
Keep that state to primitives, arrays and plain data. A value that is a class instance itself starts fresh, and so do
functions, DOM handles, whatever holds one of them, and signals created inside loops or callbacks. A different component, changed props, a different number
of otherwise identical instances or a full reload resets local state. Identical repeated
instances match by document order. CSS edits never perform a state transfer.

The browser error overlay uses the live build's inline source maps on demand. It sends the
dev server same-origin script paths and frame positions, excluding messages and query values.
Fyrqo resolves generated scripts from the current and previous builds only. Unmapped and
expired frames keep their original locations. Generated JSX expressions can point to the
start of the enclosing JSX. Development keeps source lines when adding helpers or removing
server declarations. Production uses your configured `sourcemap` setting.

The watcher groups file notifications from a single save. If you save again during a rebuild, the next build picks up those changes together. The dev server releases
discarded builds from Bun's module cache. It discards failed builds and continues serving the last successful page.
The previous generation remains available for outstanding asset requests. The live server keeps its
manifest in memory and skips writing deployment files. On server-only edits, unchanged browser bundles
share storage between generations when the filesystem supports hard links and no plugin writes files. Edits to known CSS files
can skip JavaScript bundling. When a linked stylesheet changes, the browser loads its replacement before
removing the old link. It can do this without running the page loader again. Inline styles and changes between
linked and inline styles use the page response.

Development serves public files directly. For an edit confined to known TypeScript inputs, the live server can reuse the island loader, stylesheets and extracted assets. The build compares the ordered CSS imports before reusing styles. CSS transpilation and file-writing plugins disable stylesheet reuse. The watcher follows local images and fonts referenced by CSS, including files in linked folders. When only a stylesheet uses an image or font, editing that asset can swap the sheet without running page loaders. Assets also imported by code still trigger a full rebuild. Each service reuses unchanged JSX transforms from its previous
server and browser builds separately. A change to the source or compiler options, including public environment
values, invalidates that transform. Modules with translation enabled are compiled against the current catalog.
On Bun and Node targets the dev server splits the request handler from page, endpoint and layout modules.
Even a single page can reuse the handler code on an edit. Each service resolves new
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

```text
port 3977 is in use, using 3978
```

Preview starts one port above dev, normally **3978**. Both commands try up to `portAttempts` ports
(default 20), including the preferred one. At 65535 the search continues below the preferred port.
Use `--port 0` to let the OS assign a port, or `--port 4100 --strict-port` to require exactly 4100.
Local preview binds `127.0.0.1`. Use the URL printed after binding. A deployment's `PORT` or `HOST` does not override the local preview.
Rebuild older Rust binaries to get preview retries. [Named services](/docs/services) can each have a port.

Production servers built by the Bun, Node and Deno adapters follow the hosting convention instead: they listen on `$PORT`, or 3000. They do not start when `$PORT` is no port, and neither does a Rust server. [Services started together](/docs/services#fyrqo-build-and-fyrqo-start) without a port of their own count up from there.

## Development on the runtime of the build

`fyrqo dev` runs your app on the runtime that you build it for: `backend.runtime` in the config, or
`fyrqo dev --runtime duoryn` and `--runtime rust` for one start. Without a choice that is TypeScript on Bun.

After a save the JavaScript of your app answers at once, so you never wait for a compiler. The compiled server is made
beside it, and answers from when it is ready until the next save:

```
✓ built in 41 ms
✓ the server in Duoryn answers, after 690 ms
```

The page is the same from both. The header `x-fyrqo-runtime` in the network panel of your browser says who has answered
a request: `duoryn`, `rust`, or `bun` for what a program in Duoryn has passed on. It is missing while the compiled server
is being made.

- Error pages come from the JavaScript, which knows the line in your source. When the compiled server fails where the
  JavaScript does not, the terminal says so.
- WebSockets, live updates and the files of the app are always the dev server's.
- With Rust, the first start compiles all crates, which takes a while. Later saves compile only your app. It is a
  debug build, so measure speed with `fyrqo build`.
- A system without the compiler, or an app that has no form there, runs on Bun, and the terminal gives the reason.
- `fyrqo dev --runtime ts` leaves the runtime of the config aside.

## What stays JavaScript on Duoryn and Rust

`fyrqo dev` also reads your app as a build for [Duoryn](/docs/duoryn) and for [Rust](/docs/rust-backend) does, whatever
it runs on. The first time it says how much would stay JavaScript there. After a save it says only what is new:

```
stays JavaScript: 2 on Duoryn (`fyrqo check --targets` lists them)
stays JavaScript on Rust: src/routes/report/+page.tsx:4 loader: …
```

These are notes. Code that a target has no form for runs as JavaScript beside the compiled server and gives the same
answers, only slower. The check runs in a process of its own with a low priority after the page is updated, and the next
save ends it. It needs no cargo, and the Duoryn compiler only when your app has
`.duo` files. For Duoryn your project needs TypeScript 7.1 or later.

`bunx fyrqo check --targets` lists all of it with the reasons, and `--json` gives it to a tool. Choose the targets in the
config:

```ts
// fyrqo.config.ts
export default defineConfig({
  dev: { targets: ['rust'] }, // [] checks none
})
```

## Other host names in dev

The dev server answers requests for `localhost`, names below it (`shop.localhost`), IP addresses, the name of your
machine (`my-laptop.local`, for a phone in your network when you start with `--host`) and the names your config already
has: the `hosts` of a [service](/docs/services), the domains of [`i18n`](/docs/i18n) and the site's own.
It refuses every other name with a `403` that names it. This keeps other websites away from the server on your machine,
which knows your sources. Live updates and the error overlay are only for pages of these names, too.

Behind a tunnel or a proxy, for a name in your hosts file, or for another container that asks for `http://app:3000`,
add the name. A dot in front takes every name below it:

```ts title="fyrqo.config.ts"
export default defineConfig({
  dev: { hosts: ['shop.test', '.ngrok-free.app'] },
})
```

For one run, use `bunx fyrqo dev --allow-host shop.test`. Several names are separated by commas.

## create-fyrqo

```bash
bun create fyrqo my-app                       # Bun server
bun create fyrqo my-site --adapter static     # static site
bun create fyrqo my-app --adapter cloudflare  # Cloudflare Workers
bun create fyrqo my-api --backend rust        # compiled to Rust, with a server/ crate
bun create fyrqo my-api --include /api        # serves /api and what is under it (backend.routes)
```

See [Quick start](/docs/quick-start#choose-the-starter) for the questions and defaults. To use
saved answers, put them in a JSON file and supply `--preset ./starter.json --yes`.

```json
{
  "kind": "app-api",
  "layout": "single",
  "types": "contracts",
  "schema": "zod",
  "apiDir": "rpc",
  "adapter": "node",
  "with": ["sessions", "i18n"],
  "git": false,
  "install": false
}
```

Flags take precedence. `--kind`, `--layout`, `--types`, `--schema`, `--api-dir`, `--backend`,
`--adapter`, `--with`, `--include` and `--exclude` accept the same choices as the questions.
Lists on the command line are comma-separated. An invalid combination fails before writing.
For example, `--kind api --adapter static` cannot serve a dynamic API.

```sh
bun create fyrqo shop --preset ./starter.json --yes --adapter bun
bun create fyrqo docs --template ./starters/docs --dry-run
bunx fyrqo init --template internal --dry-run
```

`--template` selects a complete local folder or a credential-free HTTPS Git URL with a root
`package.json`. The last example assumes a trusted local `fyrqo.config.ts` containing
`create: { templates: { internal: './starters/internal' } }`. Named templates also appear in
interactive `init`. Paths in presets resolve from the preset, names in config from the project root.
Use a template on its own, without the built-in starter choices.

A remote preview still needs a shallow Git checkout in a temporary directory. The copier skips
dependency and build folders, Git metadata and local environment files except `.env.example`.
It refuses symbolic links. Review your template for secrets and scripts. A custom template or
`fyrqo init` leaves repository setup and installation to you. `--dry-run` leaves the target untouched.
