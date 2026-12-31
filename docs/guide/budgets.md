---
title: Size budgets
description: Read the JavaScript and CSS budgets, inspect lazy chunks by route and check the current runtime sizes.
section: Performance
order: 1
---

# Size budgets

`fyrqo build` reports the Brotli size of each browser JavaScript file. The JavaScript budget counts
all generated chunks once, including dynamic imports. The CSS budget counts the shared stylesheet plus
the largest sum of local sheets used by any one route when [CSS splitting](/docs/styling#one-stylesheet-or-one-per-page) is enabled.

## What one route can load

The [size tool](/docs/ai) reads `sizes.json` in the project's work directory. Each route lists its reachable
`files` and their total `brotli` bytes. Within that total, `lazyFiles` and `lazyBrotli` count files and bytes
outside the static imports of that route's island entries and router. A shared chunk reached both ways
counts once, with the static imports.

For example, a lookup table with a dynamic import for every icon can produce hundreds of files.
The browser fetches a chunk when the lookup runs. Import individual exports for a fixed set of icons.
For names chosen at runtime, limit the lookup table to supported names and test the unknown-name fallback.

Use the browser's Network panel with an empty cache to measure the actual first visit. Island activation,
locale selection, inline scripts, fonts and images all affect the transfer.

## Enforce the budgets

Set budgets in the config. Going over **fails the build**, so CI stops regressions before users notice them. The message
names the pages and files with the most JavaScript:

```ts title="fyrqo.config.ts"
export default defineConfig({
  budgets: { clientJs: 15, css: 16 }, // brotli KB, defaults 30 and 20
})
```

For different limits on individual pages, use the [CI example](/docs/cli#checking-individual-pages-in-ci)
with `fyrqo build --report files`. The JavaScript limit in `fyrqo.config.ts` still applies to
the complete build.

## What the numbers are

| Piece | Brotli | Ships on |
| --- | --- | --- |
| Island loader | {{size:loader}} | pages with islands (inlined) |
| Island loader with the client router | {{size:loader-router}} | replaces the default loader in apps with `navigation: 'client'` |
| Island loader with [lifecycle events](/docs/islands#observe-an-island-before-it-mounts) | {{size:loader-lifecycle}} | replaces the default loader when `app.islands.lifecycle` is enabled |
| Runtime (signals + DOM) | {{size:runtime}} | the first island on a page |
| A counter island | ≈0.2 KB | when it's needed |
| `defineStore` + persistence | {{size:store}} | pages whose islands use stores |
| Client router (opt-in) | {{size:router}} | apps with `navigation: 'client'` |
| Client router with [`css.split`](/docs/styling#one-stylesheet-or-one-per-page) | {{size:router-split}} | apps with client navigation whose pages have their own stylesheets |
| [`<Image>`](/docs/images) in an island | {{size:image}} | islands that render images (server-rendered images ship no JS) |
| [Typed client](/docs/openapi#typed-client) (`createClient`) | {{size:client}} | islands that call the API |
| Typed client with `backoff()` | {{size:client-retry}} | islands that retry failed calls |
| Typed client with `credentials()` | {{size:client-auth}} | islands whose calls carry credentials |
| Static page | **0 KB** | — |

Shared code is split into chunks, and the browser caches them across pages, because every file under `/_fyrqo/` has a content hash and `Cache-Control: immutable`.

## The framework has budgets too

The Fyrqo repository checks its own bundles on every pull request (`bun run size`), and fails if any goes over its brotli budget:

| Bundle | Now | Budget |
| --- | --- | --- |
| Runtime | {{size:runtime}} | {{budget:runtime}} |
| Island loader | {{size:loader}} | {{budget:loader}} |
| Island loader with the client router | {{size:loader-router}} | {{budget:loader-router}} |
| Island loader with lifecycle events | {{size:loader-lifecycle}} | {{budget:loader-lifecycle}} |
| Store | {{size:store}} | {{budget:store}} |
| Store, every export | {{size:store-full}} | {{budget:store-full}} |
| Client router | {{size:router}} | {{budget:router}} |
| Client router with `css.split` | {{size:router-split}} | {{budget:router-split}} |
| Typed client | {{size:client}} | {{budget:client}} |
| Typed client with `backoff()` | {{size:client-retry}} | {{budget:client-retry}} |
| Typed client with `credentials()` | {{size:client-auth}} | {{budget:client-auth}} |

These numbers are measured when this site is built, by the same script.

## Per-page limits

Use `budgets.pageJs` to cap reachable JavaScript on each page, including conditional and
dynamic imports. The site-wide limits still apply. In `budgets.routes` use the exact route
pattern printed by the build. A page can override the per-page limit and set a CSS limit for
the shared and local styles it loads.

```ts
export default defineConfig({
  budgets: {
    clientJs: 180,
    pageJs: 75,
    routes: {
      '/': { initial: 12, deferred: 18, interaction: 24, dynamic: 20, css: 12 },
      '/articles/[slug]': { pageJs: 48 },
    },
  },
})
```

All values are Brotli KiB. Phase limits use the generated HTML of **each** prerendered variant.
They count immediate and load scripts as `initial`, idle and visible as `deferred`, interaction
roots as `interaction`, and later import edges as `dynamic`. A shared chunk counts at its first
phase. These are local bundle costs. They exclude external scripts, HTML and inline code.
If a pattern is absent or a phase has no generated HTML to measure, the build fails with the
route name. For request-only pages use `pageJs` and `css`. A summary build can enforce the same
limits without writing a detailed report.
