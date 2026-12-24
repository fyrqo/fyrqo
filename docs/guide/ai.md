---
title: Coding assistants
description: Use the installed guide, inspect routes and check an app with Fyrqo's local tools.
section: Getting started
order: 5
---

# Coding assistants

Start in the app directory. Run **bunx fyrqo info** for versions and **bunx fyrqo check --json**
for setup diagnostics, route errors and the modules the compiler treats as islands.
Check reads source files without bundling. Run the project's typecheck and build as well.
The build checks the full browser import graph and scans for private values.

Before generating files, read `create` in the app config. It tells you which API folder, contracts
package and schema provider the project uses. Run `bunx fyrqo g route '/users/[id]' --dry-run`
to see the exact output paths. Select a service with `--service`. In a workspace, start with
`bunx fyrqo sync --workspace` at the root. Preview [feature additions](/docs/cli#add-a-project-feature)
with `bunx fyrqo add <feature> --dry-run`.

## Choose a rendering boundary

Use the Fyrqo CLI for file routing, server rendering and native builds. For a component root in
an existing Node application, use [Vite](/docs/vite). Wrap existing server HTML with one
[static child slot](/docs/islands#static-children) to keep the original nodes during hydration.
When Rust owns an endpoint, [declare it once](/docs/rust-backend) with `#[fyrqo::api]` and
run `bunx fyrqo sync` for the client types.

## Pick an app and check translations

Read `services` and `defaultService` in the project config. For repeatable commands name the
[app](/docs/services#selecting-apps), for example `bunx fyrqo build web --report files`.
Use `--all` to select every app. Use `--parallel=2` only when the host has sufficient memory.
For [localized apps](/docs/i18n), use `bunx fyrqo i18n status --service web --json`,
`bunx fyrqo i18n inspect "Save" --service web` and `bunx fyrqo i18n check --service web --ci --no-ai --no-fuzzy`.
These commands leave catalogs unchanged. Render an actual page in each target language.
Use `localesFor(path)` from `fyrqo/i18n` for a page's language menu. Read the first matching
`i18n.pages` rule before changing which languages ship. For one page, `fyrqo i18n extract --route /about --locale fr --json` updates its French messages while keeping other entries.
Keep provider credentials out of source and browser code. Drafting requires an explicit decision
about which text may leave the project. Keep human review separate from translation generation.

When `i18n.translatePaths` is enabled, translate route literals in the `route` context.
Leave parameters intact and use the locale helpers for links. Run `i18n check` before shipping.

## Check the deployment before choosing a transport

Run `bunx fyrqo routes` to verify [route filters](/docs/api-mode). For a named app, inspect
`bunx fyrqo resources web --json`. When the project uses [blue-green deployment](/docs/blue-green),
`bunx fyrqo deploy plan web --json` shows the plan without changing the target. Verify readiness,
application state ownership and rollback before switching traffic.

For a typed request and response, [Connect or unary gRPC](/docs/grpc) can use the same POST
contract. Check end-to-end HTTP/2 and trailer support for gRPC. For a [realtime channel](/docs/realtime),
check which transports the host accepts. Enabling HTTP/3 alone does not create a WebTransport
endpoint.

## Connect an assistant

In a trusted app, configure an MCP stdio server named **fyrqo** with the command
**bunx --no-install fyrqo mcp**. Set its working directory to the app root.
Project tools load your configuration as code. The installed package includes the matching guide,
so reading it works offline. Its [bundle sizes and budgets](/docs/budgets) are measured when the package is built. Use the size tool for your own app. No account or model API key is needed.

- Use **docs_search** with a query, then **docs_read** with the page name and optional heading.
- Use **routes** to see the page, layouts and endpoint for a route. Supply a path to filter results.
- Use **config** to check a key and its default. **check** has the same diagnostics as the CLI.
  Its `files` takes source files by their path from the project root (`src/components/Card.tsx`) and names those it did
  not find.
- **size** reads the last production build's [compressed JS sizes](/docs/budgets#what-one-route-can-load).
  A route's total includes reachable lazy imports. Check the application budget and any
  [per-page limits](/docs/budgets#per-page-limits) in the project's configuration.
- **create_route** uses the same [generators](/docs/cli#generate-files) as `fyrqo g`. Pass `dryRun: true` to preview all paths. For example, use `{"kind":"route","id":"/users/[id]","methods":"GET,PATCH","dryRun":true}`. A store, channel or island uses a name for `id`. The tool refuses existing files and symlinks.

For [services](/docs/services), `routes` lists the service name on each route and respects each
service's include and exclude lists. `check` visits every service. Pass the `service` name to
`size` or `create_route` to select the right build or routes directory.

## Check loading before changing an app

Run `bunx fyrqo build --report files` and find the page in `.fyrqo/loading.json`.
Compare initial, deferred, interaction and dynamic imports, then confirm the requests in a cold
browser session. Set `budgets.routes` for the route pattern or [inspect individual documents](/docs/cli#checking-individual-pages-in-ci).

- For an expensive import that must wait for a click or key press, keep the native control
  usable and [load the feature on activation](/docs/islands#load-only-after-activation).
  Test the first action with a slow connection and a failed import.
- For [custom elements](/docs/elements), put readable content in the server HTML and list
  registrations in `elements` for tags that appear in project source. Use a direct import in
  the owning island for dynamically created tags. Run `fyrqo sync` before checking types.
- If the shell shows progress or recovery UI, enable `app.islands.lifecycle`. Read
  `data-fyrqo-state` on the host for its current state and listen for
  [`fyrqo:island-state`](/docs/islands#observe-an-island-before-it-mounts) for updates.
- If sibling pages repeat layout CSS, compare [`css.split: 'layout'`](/docs/styling#reusing-layout-styles)
  with the existing setting. Check stylesheet order and bytes on a direct visit, navigation
  between siblings, and Back. A shared layout can save repeat transfers and add a cold request.

## Build a screen with Prismora

Start with a plain Fyrqo app for a generated theme. The separate `--with prismora` option
supplies the default palette. For an existing app, see [how to switch themes](/docs/styling#using-a-design-system-prismora).
Preview the integration before writing any files.
For a non-interactive shell, use `--yes` after reviewing the dry run.

```sh
bunx @prismora/cli init --framework fyrqo --dry-run
bunx @prismora/cli init --framework fyrqo --yes
bunx prismora add dashboard --json
```

The full sample dashboard adds a chart and interactive controls. In a fresh app the combined
JavaScript measured about 90 KB Brotli. This exceeds the default 30 KB project budget. For a demo
you can explicitly set `budgets: { clientJs: 100 }` inside `defineConfig` in `fyrqo.config.ts`.
For an existing project, check its [budget](/docs/budgets) with the owner and trim the template
to fit. Keep the existing limits unless a change is agreed.

```sh
bunx prismora add dashboard --write
bunx fyrqo sync
bunx fyrqo check
bun run typecheck
bun run build
```

Use Prismora 0.13 or later for the theme-free foundation with this setup. Replace the template's sample data before shipping.
The [styling guide](/docs/styling) covers CSS and controls.
