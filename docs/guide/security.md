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
  matches what is under `/docs` but not `/docs` itself, `/` and `/*` every path, `*` elsewhere one segment, and `**`
  any number of segments (`/docs/**/edit`). The same rule as [route lists](/docs/api-mode), `rateLimit` and `rules`,
  however a request escapes its address (`/café` is `/caf%C3%A9` too).
- `headers` is a shorthand for the `headers` of [route rules](/docs/routing#route-rules) by path: a layout, a route or
  a method can set its own headers the same way.
- Rules apply in the order written, after `security`. For one header, the last matching rule wins.
- A rule fills in a header the response does not have, and replaces Fyrqo's defaults (the `Cache-Control` of a page,
  of a file). It does not replace a header your code set (`setHeader` in a loader, a `+server.ts` response, hooks):
  the code is the more specific of the two. `null` removes the header in every case.
- A value is one line of Latin-1 text (`é`, not `日`). The build stops at a header that cannot be sent.
- On static hosts, `_headers` gets the same rules. Cloudflare and Netlify join the values of a header that two rules
  set, so Fyrqo writes `! Name` first where an earlier rule could have set the header: the last rule wins there too.
- A `_headers` file of your own in `public/` is still kept, after the generated rules. Each path is in the file once,
  with what the generated rules and yours say of it, because Cloudflare Pages reads only the last block of a path. To
  replace a header, take it away first: `! X-Frame-Options`, then `X-Frame-Options: SAMEORIGIN`. Cloudflare reads the first 100
  rules of the file (`/docs` and `/docs/*` are two). The build warns when there are more.
- With [`i18n`](/docs/i18n#rules-and-route-lists), a rule covers the page in every language.

## `security`

Use the [`securityHeaders()` plugin](/docs/plugins#built-in-plugins) to set response headers. The older
`security` configuration key continues to work until 1.0.

```ts
import { defineConfig } from 'fyrqo/config'
import { securityHeaders } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [
    securityHeaders({
      csp: true,
      hsts: true,
      frameOptions: 'DENY',
      crossOriginOpenerPolicy: true,
      permissionsPolicy: { camera: [], microphone: [], geolocation: ['self'] },
    }),
  ],
})
```

| Key | Header | Default |
| --- | --- | --- |
| `contentTypeOptions` | `X-Content-Type-Options` | off (`'nosniff'` sends it) |
| `referrerPolicy` | `Referrer-Policy` | off (a policy sends it: `'strict-origin-when-cross-origin'`, …) |
| `csp` | `Content-Security-Policy` | off |
| `hsts` | `Strict-Transport-Security` | off (`true`: two years, with subdomains) |
| `frameOptions` | `X-Frame-Options` (and CSP `frame-ancestors`) | off (`true`: `SAMEORIGIN`) |
| `crossOriginOpenerPolicy` | `Cross-Origin-Opener-Policy` | off (`true`: `same-origin`) |
| `crossOriginResourcePolicy` | `Cross-Origin-Resource-Policy` | off (`true`: `same-origin`) |
| `permissionsPolicy` | `Permissions-Policy` | off (`true`: no camera, microphone, geolocation, payment, USB, topics) |

Fyrqo sends none of these unless the config asks: a proxy or CDN in front may set them already, and each one is the
app's choice. `false`, or leaving a key out, sends nothing. A CSP can block a third-party script your pages rely on,
and browsers remember HSTS for as long as it says, so turn it on once HTTPS is there to stay. `preset: 'strict'`,
below, turns them all on.

### The strict preset

`preset: 'strict'` turns everything on at once. New apps from `bun create fyrqo` start with it:

```ts
import { defineConfig } from 'fyrqo/config'
import { securityHeaders } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [securityHeaders({ preset: 'strict' })],
})
```

Every key you don't set takes its strictest value:

- `csp`: the default policy, plus `base-uri 'none'` and Trusted Types (`require-trusted-types-for 'script'`,
  `trusted-types fyrqo`);
- `frameOptions: 'DENY'`, so `frame-ancestors 'none'`;
- `crossOriginOpenerPolicy` and `crossOriginResourcePolicy`: `same-origin`;
- `permissionsPolicy: true`;
- `hsts` with `includeSubDomains` and `preload`;
- `contentTypeOptions: 'nosniff'` and `referrerPolicy: 'strict-origin-when-cross-origin'`;
- `sri: true`;
- `report: true`: pages whose scripts or security headers change are reported ([below](#script-inventory-and-change-reports)).

The policies go with every answer, JSON as well. A browser opens JSON as a document too, and scanners look for them there.
Over HTTP/2 and HTTP/3 a header that repeats costs a byte or two after the first answer of a connection. An app that answers
nothing but JSON can leave the long one out: `securityHeaders({ preset: 'strict', csp: false })`.

A key you set wins. Directives in a `csp` object change the strict policy: `{ 'trusted-types': ['fyrqo', 'dompurify'] }`
adds a policy of yours. `hsts: false` leaves HSTS out until HTTPS is there to stay.

HSTS of the preset covers all subdomains. A browser that has been on `acme.dev` then opens `shop.acme.dev` over HTTPS only,
and one that has no HTTPS can't be reached any more. When you don't know all of them, limit it to this host:
`hsts: { includeSubDomains: false }`. `preload` is off then too.

## Cross-site form posts

A form on another site can post to yours with your visitor's cookies (CSRF). Fyrqo refuses such posts with a `403`,
on pages with an `action` and on endpoints, on both runtimes: a `POST` (or other method) from another site, when its
body is a form (`application/x-www-form-urlencoded`, `multipart/form-data`, `text/plain`) or has no type. JSON can't be
sent across sites without CORS, so it is not checked. Each refusal is a `csrf.refused` [audit event](/docs/sessions).

- **The browser says where the page is from.** On HTTPS it sends `Sec-Fetch-Site`, which no page can change:
  `same-origin` passes and `cross-site` is refused. That also holds behind a proxy that hides the address from the
  server, and on pages with `Referrer-Policy: no-referrer`, whose forms send `Origin: null`.
- **Else the `Origin` decides.** Older browsers (Safari before 16.4), and all of them on plain HTTP, send no
  `Sec-Fetch-Site`. Chrome sends none with a WebSocket. Their `Origin` has to be the address that the server sees. Behind
  a proxy that ends HTTPS that takes [`server.trustProxy`](/docs/deployment#forwarded-request-headers). When it is
  missing, the log says so, and [channels](/docs/realtime) use their event stream.

On an endpoint the check comes right after a missing credential's 401 (`api.securityCheck`) and before the body
limit, the guards and the hooks: a post without the credential acts as no one, and one with it (a cookie scheme sends
it from any site) is refused before its body is read or any code of yours runs. On a page, it comes before the action.

This is on by default, as in SvelteKit and Next.js. When another site may post forms here, name it:

```ts
export default defineConfig({
  app: { trustedOrigins: ['https://checkout.example.com'] },
})
```

`app.csrf: false` turns the check off, for an API behind its own tokens or an app with a check of its own in
`src/hooks.ts`.

The origins of [`cors`](/docs/api-mode) may post too. Realtime channels refuse cross-site connections whatever `csrf`
says because a WebSocket carries the visitor's cookies. Treat the room query parameter as untrusted input.
Authorize room membership in the channel’s `join` and check each send, RPC and history read. See
[Realtime](/docs/realtime) for the room migration and SSE affinity requirements.

## Content Security Policy

`csp: true` sends a strict policy:

```text
default-src 'self'; script-src 'self' 'sha256-…'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self';
frame-ancestors 'self'
```

Fyrqo adds to `script-src` the hash of every inline script it writes: the island loader, the streaming script, the
Speculation Rules and the inline scripts of `app.head`. These are the same on every page and every request of a build,
so the policy is one string, computed at build time. It works the same for prerendered pages, rendered and streamed
pages, cached (ISR) pages and static hosts, with nothing that changes per request.

For a site that restricts styles to its own origin, set `'style-src': ["'self'"]`. Fyrqo hashes the exact
layout and bundled shared CSS that it can render in a `<style>` element. With `css.split` it links
the per-route sheets to keep the header size independent of the number of routes.
This works with both server runtimes and with the static adapter.

The build uses [`style-src-elem`](https://www.w3.org/TR/CSP3/#directive-style-src-elem) when present,
otherwise `style-src`. It adds style hashes only to an explicit list containing `'self'` and neither
`'unsafe-inline'` nor `'none'`. It leaves `style-src-attr` unchanged. If the application needs style
attributes, decide separately whether to permit them. Hashes for arbitrary `<style>` elements in
page markup, hooks or `app.head` are the application's responsibility.

Change directives with an object. A directive given replaces the default one, `false` drops it, and the hashes are
still added to `script-src`:

```ts
import { defineConfig } from 'fyrqo/config'
import { securityHeaders } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [
    securityHeaders({
        csp: {
          'img-src': ["'self'", 'data:', 'blob:', 'https://images.example.com'],
          'script-src': ["'self'", 'https://plausible.io'],
          'connect-src': ["'self'", 'https://plausible.io'],
          'report-uri': ['/csp-report'],
        },
    }),
  ],
})
```

- **Pictures the page makes**, such as the preview of a file before its upload, have a `blob:` address
  (`URL.createObjectURL`). Only the page's own scripts can make one. Keep `blob:` in a list of your own if you show any.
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
  most DOM XSS happens. Fyrqo's own sinks (compiled templates, pages the client router fetched with their scripts,
  the address of the [`pwa`](/docs/pwa#offline) service worker) go through a policy named `fyrqo`, so turning them on
  is two directives:

  ```ts
  securityHeaders({
    csp: {
      'require-trusted-types-for': ["'script'"],
      'trusted-types': ['fyrqo'],
    },
  })
  ```

  An `innerHTML` prop of your own then needs a `TrustedHTML` from a policy you name in `trusted-types`, for example
  one that runs a sanitizer. That is the point: raw HTML is a decision made in one place. A library can make a policy
  too, as [elements built with Lit](/docs/elements#trusted-types-policies-of-a-library) do: `fyrqo build` warns about
  one that your list does not allow. It also names the lines of your browser code that write HTML from a plain string.
  HTML that is written out in the JSX, `innerHTML="<b>1</b>"`, is part of the page's template and needs no policy.
- **Try a policy first** with `cspReportOnly: true`: browsers report what it would block
  (`Content-Security-Policy-Report-Only`) without blocking it.
- **In dev** the policy is tried: `fyrqo dev` sends it as `Content-Security-Policy-Report-Only`, so nothing is blocked,
  and the console names what the build would refuse. HTML from a string, `eval` and inline scripts open the error overlay
  too, with the line of your source. `csp: { dev: true, preview: true, production: true }` enforces the policy in dev (the
  dev client's script is hashed too), and `csp: { preview: true, production: true }` sends none there.
- **Inline scripts of your own** in a page (`<script>` with code in JSX) are not hashed: move the code to a file, or add
  its hash to `script-src`. Fyrqo pages have no `on*` attributes (events are compiled to listeners), so no
  `'unsafe-inline'` is needed for them.
- **Styles** keep `'unsafe-inline'`: Fyrqo inlines critical CSS and writes `style` attributes, and a style cannot run
  code.
- **Data blocks** (`<script type="application/json">`, JSON-LD) are not run, so the policy does not apply to them.

## Script inventory and change reports

`fyrqo build` writes `dist/security/scripts.json`: every script each route's pages can run, its hash, and why it is
there, with the security headers each path gets.

```json
{
  "version": 1,
  "build": "1x9k2…",
  "routes": {
    "/checkout": [
      { "hash": "sha256-cr2y…", "reason": "loader" },
      { "hash": "sha384-rRhl…", "src": "/_fyrqo/src/components/Card-qncwey7f.js", "reason": "island" },
      { "src": "https://js.pay.example/v3", "reason": "app", "why": "The card fields." }
    ],
    "*": ["…every script of the build, for pages no route matched"]
  },
  "headers": [{ "path": "/*", "set": { "Content-Security-Policy": "default-src 'self'; …" } }],
  "reasons": { "loader": "Fyrqo's island loader: …" },
  "unlisted": [{ "script": "script#fyrqo-state[type=\"application/json\"], …", "why": "The state handoff: …" }]
}
```

- **Inline scripts** are listed by the `sha256-…` of their text, the hash the CSP lists: the island loader
  (`loader`), the streaming script (`streaming`), the import map (`import-map`), the Speculation Rules
  (`speculation-rules`), the before-paint modules (`before-paint`), the preference and locale scripts of prerendered
  pages (`preference`, `locale`), and the scripts of `app.head` (`head`).
- **Files** are listed by URL, with the `sha384-…` that `integrity` checks: each island's module and the chunks it
  imports (`island`, on the routes whose page, layouts or error pages render it), and the client router (`router`).
- **The state handoff** (`<script type="application/json" id="fyrqo-state">`) is not listed, and `unlisted` says
  why: it is data the browser never runs, and its text changes with each page's data.
- **Scripts of your own**, a payment provider's for example, go in `security.scripts`, with why the page needs
  them. A key is a URL, or an inline script's `sha256-…`. The list is for the inventory. What the browser may load is
  the policy's part, so allow the provider there too: its script, its frames and the addresses it calls:

  ```ts
  securityHeaders({
    preset: 'strict',
    scripts: { 'https://js.pay.example/v3': 'The card fields of the checkout page.' },
    csp: {
      'script-src': ["'self'", 'https://js.pay.example'],
      'frame-src': ['https://js.pay.example'],
      'connect-src': ["'self'", 'https://api.pay.example'],
    },
  })
  ```

### Change reports

With `security.report` on (the strict preset turns it on), the server compares each HTML page it answers with the
inventory, and reports what differs:

- a script the page's route doesn't list: an inline script whose text changed, another site's file, a file whose
  `integrity` is not the build's;
- a security header the inventory names (those `security` and your `headers` rules set: CSP, HSTS, `X-Frame-Options`,
  COOP, CORP, `Permissions-Policy`, `Referrer-Policy`, `X-Content-Type-Options`) whose value is not the one the rules
  give the path: a hook that set a weaker policy, a header taken away.

Scripts match by the hash of their content, never by nonce: a page with `cspNonce` reads the same on every request,
and a policy's nonce reads as `'nonce-{fyrqo}'`. A route the inventory lists but a page doesn't use is no difference.

```ts
// src/hooks.ts: where the reports go
import type { SecurityReporter } from 'fyrqo/server'

export const securityReport: SecurityReporter = async (report) => {
  const body = JSON.stringify(report)
  const answer = await fetch('https://monitoring.example/alerts', { method: 'POST', body })
  if (!answer.ok) throw new Error(`the alerts were answered ${answer.status}`) // so that the log gets the report
}
```

`report: 'https://…'` posts each report there as JSON instead (both, if you set both). With neither, it is one JSON
line on standard error. So is a report that the hook failed on or the URL did not take (no answer, or an error status),
because a difference is reported only once. A report is the same on both runtimes:

```json
{
  "build": "1x9k2…",
  "route": "/checkout",
  "path": "/checkout",
  "at": "2026-12-15T10:00:00.000Z",
  "scripts": [{ "src": "https://cdn.evil.example/skim.js" }],
  "headers": [{ "name": "content-security-policy", "expected": "default-src 'self'; …", "actual": "…'unsafe-inline'…" }]
}
```

It costs the page nothing:

- The response is never held back or changed. The comparison runs after it, in the background (`waitUntil`
  where the host has it); a streamed page is read from a copy as it is sent.
- Each route's allowed set is made once, from the inventory; a page is one scan of its `<script>` tags and island
  modules, and a SHA-256 of each inline script.
- Each difference is reported once per route and process. A process remembers at most 1,000
  (`security.reportMaxEntries`, RFC 0017); past them it says so once and reports no new ones.
- Off in dev, and off outside the strict preset unless `report` is set. `report: false` turns it off in the preset.

Not compared: pages served as files (prerendered pages a static host or the file server sends), and the HTML of an
endpoint's own response.

### PCI DSS 4.0

Requirements 6.4.3 and 11.6.1 of PCI DSS 4.0 ask a merchant to manage the scripts of payment pages (an inventory,
why each is needed, their integrity) and to detect unauthorized changes to those scripts and to the page's security
headers. This helps with both:

| Fyrqo provides | The merchant's responsibility |
| --- | --- |
| `security/scripts.json`: each script of each route, its hash, and why Fyrqo writes it | Reviewing and authorizing the inventory, and writing why each of the app's own scripts is needed (`security.scripts`) |
| Hashes in the CSP and `integrity` on its files, so the browser refuses a script that changed | The policy of third-party scripts, and the scripts a payment provider loads itself |
| Change reports from the server, once per route and difference | Receiving the reports, alerting, investigating, and running the check as often as the merchant's risk analysis says |
| The same on both runtimes | What happens between the server and the browser (a CDN, a proxy, an extension), which a server can't see |

The report is what the server sends; a check of what the browser receives is a separate tool. Fyrqo makes no claim
of compliance: an assessor decides that, for the merchant's whole environment.

## Turning off Cloudflare's analytics beacon

With Web Analytics on, Cloudflare injects a script into every page. Turn off its automatic setup in the dashboard
(Analytics & Logs → Web Analytics → your site → Manage site, or the Pages project's Metrics). A `no-transform` header
also stops the injection, but it stops Cloudflare's compression with it: pages are then sent at their full size.

## Supply chain

### Your app's SBOM

`fyrqo build --sbom`, or `sbom: true` in `fyrqo.config.ts` for every build, writes the app's software bill of
materials to `dist/sbom.cdx.json`, in [CycloneDX](https://cyclonedx.org) 1.7 JSON. It sits next to the served files,
not among them. It lists:

- the app itself, with the name, version and license of its `package.json`;
- every npm package installed for it, dependencies of dependencies included, each with its package URL
  (`pkg:npm/…`), its license and the integrity hash from `bun.lock` or `package-lock.json`. A workspace package
  without a version has `0.0.0` and no package URL. devDependencies have the scope `excluded`, unless their code is
  in one of the builds: they build the app but are not part of it;
- the packages the browser build bundled, Fyrqo's own runtime among them (islands, the island loader, the client
  router, before-paint scripts). They carry the property `fyrqo:bundle` = `client` and are always `required`, since
  they run in every visitor's browser;
- the packages whose code is in the server or copied next to it, `required` with the property
  `fyrqo:bundle` = `server`, wherever `package.json` has them. One that only another package brought in is listed too;
- with the Rust runtime, the server binary (`dist/server/<name>`, with its SHA-256) and the crates it is built from,
  with their checksums from `Cargo.lock`. Dev-dependencies are left out.

It lists what is installed: an optional package for another platform that the build machine did not install is not
in it. For crates it is the other way round: the dependencies of every platform are listed. The document's time is
`SOURCE_DATE_EPOCH` when it is set, so a rebuild that makes the same files writes the same SBOM.

To sign your build, attest it in the workflow that builds it, with GitHub's own action (pin it to a commit, as the
action's README shows):

```yaml
permissions:
  contents: read
  id-token: write
  attestations: write
steps:
  # …checkout, install
  - run: bunx fyrqo build --sbom
  - uses: actions/attest@v4
    with:
      subject-path: dist/server/app # the Rust binary, or a tarball of dist
      sbom-path: dist/sbom.cdx.json
```

### What Fyrqo publishes

- **npm**: `fyrqo` and `create-fyrqo` are published by the release workflow through npm trusted publishing, with npm
  provenance. `npm audit signatures` in your app checks it. The job that may publish installs and builds nothing: it
  takes the files a job without that right has packed, and checks their checksums.
- **GitHub releases**: each `fyrqo@<version>` release has the npm tarball, its SBOM (`fyrqo-<version>.cdx.json`), the
  SBOM of each crate (`fyrqo-server-<version>.crate.cdx.json`, …) and the `.crate` files. `create-fyrqo` releases have
  their tarball and SBOM.
- **Attestations**: each of those files has a build provenance attestation, signed through Sigstore by the workflow
  that built it. In an app with Fyrqo installed, check the matching release with the GitHub CLI.
  Use `gh` with the `attestation` command.

  ```bash
  version=$(bun -p "require('./node_modules/fyrqo/package.json').version")
  gh release download "fyrqo@${version}" --repo fyrqo/fyrqo --pattern "fyrqo-${version}.tgz"
  gh attestation verify "fyrqo-${version}.tgz" --repo fyrqo/fyrqo
  ```

- **Crates** go to crates.io through its trusted publishing, from the same workflow. Fyrqo publishes no binaries: the
  crates are libraries, and your app's server binary is built by `fyrqo build` on your machine or in your CI.

### Reproducible builds

The npm tarballs, the `.crate` files and the SBOMs are built twice and compared byte for byte in CI on every change
(`bun scripts/reproducible.ts`, and `--crates`). A tarball that would record the path it was built in fails the check
too. From the directory holding the verified tarball, use the same `version` value to compare
the rebuilt package with the release.

```bash
umask 022   # file modes are part of the tarball: the release's checkout has 644 and 755
git clone --depth 1 --branch "fyrqo@${version}" https://github.com/fyrqo/fyrqo && cd fyrqo
bun install --frozen-lockfile
bun run release:dry           # builds and packs into .publish/tarballs, publishes nothing
cmp ".publish/tarballs/fyrqo-${version}.tgz" "../fyrqo-${version}.tgz"
```

Use the Bun version the release was packed with: another version may compress differently. `packageManager` in the
`package.json` of the release's tag names it, and so does the release's SBOM, under `metadata.tools`. A crate's SBOM
names the Cargo version in the same place. Older releases, without `packageManager`, do not record them.
