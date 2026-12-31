---
title: Serving some routes
description: Choose which routes a deployment serves (an API alone, pages alone, or any mix) with include and exclude lists, and CORS for frontends elsewhere.
section: Deploy
order: 6
---

# Serving some routes

A Fyrqo server serves every route by default: pages, endpoints (`+server.ts`), or both at one URL. `backend.routes` chooses which of them a build serves, so one project can deploy its API on its own, its pages on their own, or both:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { cors } from 'fyrqo/plugins'

export default defineConfig({
  backend: {
    routes: {
      include: ['/api', { path: '/', exact: true }], // only these (none: every route)
      exclude: ['/api/internal'], // then not these
    },
  },
  plugins: [cors({ origins: ['https://app.example.com'], credentials: true })],
})
```

- **A path is a base.** `/api` is `/api` and every route under it (`/api/users`, `/api/users/1`), by whole segments, so never `/apiary`. `*` is one segment (`/users/*/posts`), and inside a segment any run of characters (`/feeds/*.xml`). `{ path, exact: true }` is that path alone. Every option that takes paths (`headers`, `rateLimit`) reads them the same way, on both runtimes.
- **Write a path as it reads:** `/café`, `/users/@me`. A rule holds however a request escapes its address (`/caf%C3%A9`, `/users/%40me`). A param can hold an encoded slash, a second one or a `..` (`/api/internal%2Fx`, `/api//internal/x`): `exclude`, `headers`, `rateLimit` and `rules` take that for a path under `/api/internal`, as a route reads it that opens a file by its param.
- **`include` first, then `exclude`.** Use either or both; with neither, every route is served.
- **A route left out is not built.** It isn't bundled or prerendered, and its URL answers 404 like any unknown URL. The build lists how many routes it left out, and warns about a pattern that matches no route (most likely a typo).
- **Realtime channels count as well**, at `/_fyrqo/ch/<name>`: `src/channels/chat.ts` is `/_fyrqo/ch/chat`, and `/_fyrqo/ch` is all of them. So an `include` list has to name the channels that its pages use. The build says which ones it left out.
- **Files in `public/` are served, too.** The lists are about routes. One case is left: an `.html` file, or one without an ending, whose address a dynamic page of the build has as well (`[...path]`). It counts as that page.
- **No page served, JSON errors.** When the lists leave no page, every error is [JSON](/docs/error-handling), browsers included.

## Endpoint-only builds

To ship only a service under `/api`, set `backend.routes.include` to `['/api']` before building.
When the selection contains no HTML page, the build drops page loading and error components,
client navigation, islands and page CSS. An endpoint can still inherit its layout's rules. Files
you explicitly put in the public directory and separate API reference assets remain available.

Generated Rust servers and Workers omit the `renderer` Cargo feature when the compiled application
uses no page rendering. This leaves out the document renderer, its per-app loader scripts and its
render state. A direct Rust dependency enables `renderer` by default. If you disable default features
in your own crate, enable `renderer` for HTML routes. A hand-written app registering pages without
that feature fails at startup.

A runtime route override narrows access to an existing binary. Rebuild with the appropriate lists
to remove the page code. See [unary gRPC and Connect](/docs/grpc) for typed service endpoints.

## Check the routes before deployment

Run `fyrqo routes` to see the pages, endpoints and channels each [service](/docs/services) will serve.
Put the lists in `backend.routes` for one app or `services.<name>.routes` for a specific service.
The build and `fyrqo sync` use the same selection for the route modules and their generated types.

| Rule | Matches |
| --- | --- |
| `/api/*/status` | `/api/v1/status` and its descendants. The star takes one nonempty segment. |
| `/api/**/status` | `/api/status` and `/api/v1/jobs/status`, including their descendants. The double star takes zero or more segments. |
| `{ path: '/api/*/status', exact: true }` | `/api/v1/status` alone for version `v1`. A further segment such as `/log` falls outside this rule. |
| `/api/**` | `/api` and everything under it, even with `exact: true`. |

The pattern `/*` by itself is an alias for the root base `/`. Inside a longer pattern, `*` needs a
segment. For instance, `/docs/*` matches `/docs/start` and leaves out `/docs` and `/docs/`.

A dynamic route can match only part of a list. For example, `include: ['/guides']` keeps the
`/[[lang]]/guides/[slug]` module because `/guides/intro` is reachable. The server still checks
each URL and returns 404 for `/fr/guides/intro`. Use both `/guides` and `/*/guides` to allow
the unprefixed and localized URLs. While a page remains available, HTML requests keep their
error pages. If only endpoints remain, errors use JSON.

## Narrow a deployment

To make a build for some of the routes without changing the config, give the lists to the build: `fyrqo build --include /api` holds the API alone, and `fyrqo build --exclude /api` everything else.

At deploy time, `--include` and `--exclude` (or `FYRQO_ROUTES_INCLUDE` and `FYRQO_ROUTES_EXCLUDE`, comma-separated, a platform variable on Cloudflare) narrow what the build serves. They never widen it, since a route the build left out isn't in it:

```bash
./dist/server/app --include /api                                       # Rust
NODE_ENV=production FYRQO_ROUTES_INCLUDE=/api bun dist/index.js        # TS
```

The static file server follows the lists too: a prerendered page or endpoint they leave out is not served, in any [language](/docs/i18n#rules-and-route-lists).

CORS is off unless the [`cors()` plugin](/docs/plugins#built-in-plugins) is listed (`backend.cors` before). Origins listed there may also post forms (the cross-site form check allows them). For a typed client in the separate frontend, see [OpenAPI](/docs/openapi#typed-client).

One build can serve two places, such as a trial at an address of its own. Name a variable of the host with `originsEnv`:

```ts
import { defineConfig } from 'fyrqo/config'
import { cors } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [cors({ origins: ['https://www.example.com'], originsEnv: 'APP_ORIGINS', credentials: true })],
})
```

Where `APP_ORIGINS` is set (`https://trial.example.com`, several separated by commas or spaces), its origins take the place
of `origins`, for forms and channels too. Where it isn't, `origins` holds. A server doesn't start with a value that is no
origin. `rules.cors` takes `originsEnv` as well.

`backend.mode` (`app` / `api`) is gone: `include: ['/api']` is what `mode: 'api'` was, for an API under `/api`.
