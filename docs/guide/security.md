---
title: Headers & security
description: Response headers by path and security headers, including a Content Security Policy Fyrqo writes itself, from fyrqo.config.ts, the same on every host and both runtimes.
section: Data & server
order: 13
---

# Headers & security

Two options in `fyrqo.config.ts` decide the headers of every response: `headers` for any header by path, and
`security` for the security headers, including a Content Security Policy that Fyrqo computes for you. They apply the
same way everywhere:

- pages, endpoints and files served by the TS runtime (Bun, Node, Deno, Cloudflare Workers, Vercel, `fyrqo preview`),
- the same on the Rust runtime (the native server, the Cloudflare Rust Worker),
- static hosts (the static adapter, Cloudflare Pages, Netlify), in the `_headers` file the build writes.

## `headers`

```ts
// fyrqo.config.ts
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  headers: {
    '/*': { 'X-Robots-Tag': 'noindex' },
    '/feed.xml': { 'Cache-Control': 'public, max-age=3600' },
    '/fonts/*': { 'Access-Control-Allow-Origin': '*' },
    '/legacy/*': { 'X-Robots-Tag': null }, // null removes a header
  },
})
```

- A path is a base: `/docs` matches `/docs` and everything under it, by whole segments (never `/docsx`). `/docs/*`
  matches what is under `/docs` but not `/docs` itself, `/` and `/*` every path, and `*` elsewhere one segment. The
  same rule as [route lists](/docs/api-mode) and `rateLimit`.
- Rules apply in the order written, after `security`. For one header, the last matching rule wins.
- A rule fills in a header the response does not have, and replaces Fyrqo's defaults (the `Cache-Control` of a page,
  of a file). It does not replace a header your code set (`setHeader` in a loader, a `+server.ts` response, hooks):
  the code is the more specific of the two. `null` removes the header in every case.
- On static hosts, `_headers` gets the same rules. Cloudflare and Netlify join the values of a header that two rules
  set, so Fyrqo writes `! Name` first where an earlier rule could have set the header: the last rule wins there too.
- A `_headers` file of your own in `public/` is still kept, after the generated rules.

## `security`

```ts
export default defineConfig({
  security: {
    csp: true,
    hsts: true,
    frameOptions: 'DENY',
    crossOriginOpenerPolicy: true,
    permissionsPolicy: { camera: [], microphone: [], geolocation: ['self'] },
  },
})
```

| Key | Header | Default |
| --- | --- | --- |
| `contentTypeOptions` | `X-Content-Type-Options` | `nosniff` |
| `referrerPolicy` | `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `csp` | `Content-Security-Policy` | off |
| `hsts` | `Strict-Transport-Security` | off (`true`: two years, with subdomains) |
| `frameOptions` | `X-Frame-Options` (and CSP `frame-ancestors`) | off (`true`: `SAMEORIGIN`) |
| `crossOriginOpenerPolicy` | `Cross-Origin-Opener-Policy` | off (`true`: `same-origin`) |
| `crossOriginResourcePolicy` | `Cross-Origin-Resource-Policy` | off (`true`: `same-origin`) |
| `permissionsPolicy` | `Permissions-Policy` | off (`true`: no camera, microphone, geolocation, payment, USB, topics) |

`false` leaves a header out. The first two break nothing, so they are on. The others are yours to turn on: a CSP can
block a third-party script your pages rely on, and browsers remember HSTS for as long as it says, so turn it on once
HTTPS is there to stay.

### The strict preset

`preset: 'strict'` turns everything on at once. New apps from `bun create fyrqo` start with it:

```ts
export default defineConfig({
  security: { preset: 'strict' },
})
```

Every key you don't set takes its strictest value:

- `csp`: the default policy, plus `base-uri 'none'` and Trusted Types (`require-trusted-types-for 'script'`,
  `trusted-types fyrqo`);
- `frameOptions: 'DENY'`, so `frame-ancestors 'none'`;
- `crossOriginOpenerPolicy` and `crossOriginResourcePolicy`: `same-origin`;
- `permissionsPolicy: true`;
- `hsts` with `includeSubDomains` and `preload`;
- `sri: true`.

A key you set wins. Directives in a `csp` object change the strict policy: `{ 'trusted-types': ['fyrqo', 'dompurify'] }`
adds a policy of yours. `hsts: false` leaves HSTS out until HTTPS is there to stay.

## Content Security Policy

`csp: true` sends a strict policy:

```text
default-src 'self'; script-src 'self' 'sha256-…'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;
font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self';
frame-ancestors 'self'
```

Fyrqo adds to `script-src` the hash of every inline script it writes: the island loader, the streaming script, the
Speculation Rules and the inline scripts of `app.head`. These are the same on every page and every request of a build,
so the policy is one string, computed at build time. It works the same for prerendered pages, rendered and streamed
pages, cached (ISR) pages and static hosts, with nothing that changes per request.

Change directives with an object. A directive given replaces the default one, `false` drops it, and the hashes are
still added to `script-src`:

```ts
export default defineConfig({
  security: {
    csp: {
      'img-src': ["'self'", 'data:', 'https://images.example.com'],
      'script-src': ["'self'", 'https://plausible.io'],
      'connect-src': ["'self'", 'https://plausible.io'],
      'report-uri': ['/csp-report'],
    },
  },
})
```

- **Scripts you can't hash** (a third-party tag manager, a widget that injects scripts): turn on
  `cspNonce: true`. Every rendered page then gets a fresh nonce:
  - The policy's `script-src` carries it.
  - Every script Fyrqo writes carries it, as do the scripts of `app.head`.
  - It's in `ctx.nonce` for your own, for example `<script src="https://…" nonce={data.nonce}>` with
    `loader: (ctx) => ({ nonce: ctx.nonce })`.

  Page content never gets the nonce, so markup injected into a page can't run. The hashes stay in the policy, so
  prerendered and cached (ISR) pages, which can't carry a per-request nonce, still run Fyrqo's scripts. Put the
  pages that load nonce-only scripts outside the cache. Both runtimes do the same.
- **Files changed on a CDN or in transit:** `sri: true` turns on Subresource Integrity. The build hashes every script
  and stylesheet it writes (SHA-384):
  - the stylesheet, the island preloads and the router script get an `integrity` attribute;
  - pages with islands start with an import map that lists the hash of every module, so the islands the loader
    imports, and the chunks they import, are checked too.

  A browser refuses a file whose bytes differ from its hash. The import map is an inline script: its hash is added
  to the policy with the others. Both runtimes do the same.
- **Trusted Types** make the browser refuse a string written into an HTML sink (`innerHTML`, `DOMParser`…), the way
  most DOM XSS happens. Fyrqo's own sinks (compiled templates, pages the client router fetched) go through a policy
  named `fyrqo`, so turning them on is two directives:

  ```ts
  security: {
    csp: {
      'require-trusted-types-for': ["'script'"],
      'trusted-types': ['fyrqo'],
    },
  }
  ```

  An `innerHTML` prop of your own then needs a `TrustedHTML` from a policy you name in `trusted-types`, for example
  one that runs a sanitizer. That is the point: raw HTML is a decision made in one place.
- **Try a policy first** with `cspReportOnly: true`: browsers report what it would block
  (`Content-Security-Policy-Report-Only`) without blocking it.
- **In dev** the policy is not sent, since the dev server adds scripts of its own. Ask for it there with
  `csp: { dev: true, preview: true, production: true }` (the dev client's script is hashed too).
- **Inline scripts of your own** in a page (`<script>` with code in JSX) are not hashed: move the code to a file, or add
  its hash to `script-src`. Fyrqo pages have no `on*` attributes (events are compiled to listeners), so no
  `'unsafe-inline'` is needed for them.
- **Styles** keep `'unsafe-inline'`: Fyrqo inlines critical CSS and writes `style` attributes, and a style cannot run
  code.
- **Data blocks** (`<script type="application/json">`, JSON-LD) are not run, so the policy does not apply to them.

## Turning off Cloudflare's analytics beacon

With Web Analytics on, Cloudflare injects a script into every page. Turn off its automatic setup in the dashboard
(Analytics & Logs → Web Analytics → your site → Manage site, or the Pages project's Metrics). A `no-transform` header
also stops the injection, but it stops Cloudflare's compression with it: pages are then sent at their full size.
