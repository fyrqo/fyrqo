---
title: Size budgets
description: Every build prints brotli sizes per page and fails when JavaScript or CSS goes over budget.
section: Performance
order: 1
---

# Size budgets

`fyrqo build` ends with a brotli-size report of every JavaScript file it produced for the browser, and of your CSS:

```bash
client JS (brotli):
  _fyrqo/c-xrcz670c.js                                        1.74 KB
  _fyrqo/c-45vbpzny.js                                        1.49 KB
  _fyrqo/src/components/islands/Cart-84wm9819.js              1.28 KB
  _fyrqo/src/components/islands/Search-gdcj54hg.js            1.15 KB
  _fyrqo/src/components/islands/ThemeControls-fgckch7s.js     0.73 KB
  …
  total                                                      11.96 KB
css (brotli): 22.09 KB
```

That's the real report for this website: fourteen islands across all pages, about 12 KB of JavaScript in total.

A page only downloads the chunks for the islands it uses, so the total is an upper bound for any single page.

Set budgets in the config. Going over **fails the build**, so CI stops regressions before users notice them:

```ts title="fyrqo.config.ts"
export default defineConfig({
  budgets: { clientJs: 15, css: 16 }, // brotli KB, defaults 30 and 20
})
```

## What the numbers are

| Piece | Brotli | Ships on |
| --- | --- | --- |
| Island loader | {{size:loader}} | pages with islands (inlined) |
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
| Store | {{size:store}} | {{budget:store}} |
| Store, every export | {{size:store-full}} | {{budget:store-full}} |
| Client router | {{size:router}} | {{budget:router}} |
| Client router with `css.split` | {{size:router-split}} | {{budget:router-split}} |
| Typed client | {{size:client}} | {{budget:client}} |
| Typed client with `backoff()` | {{size:client-retry}} | {{budget:client-retry}} |
| Typed client with `credentials()` | {{size:client-auth}} | {{budget:client-auth}} |

These numbers are measured when this site is built, by the same script.
