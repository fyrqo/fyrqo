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

## Supply chain

### Your app's SBOM

`fyrqo build --sbom`, or `sbom: true` in `fyrqo.config.ts` for every build, writes the app's software bill of
materials to `dist/sbom.cdx.json`, in [CycloneDX](https://cyclonedx.org) 1.7 JSON. It sits next to the served files,
not among them. It lists:

- the app itself, with the name, version and license of its `package.json`;
- every npm package installed for it, dependencies of dependencies included, each with its package URL
  (`pkg:npm/…`), its license and the integrity hash from `bun.lock` or `package-lock.json`. devDependencies have the
  scope `excluded`: they build the app but are not part of it;
- the packages the browser build bundled, Fyrqo's own runtime among them (islands, the island loader, the client
  router, before-paint scripts). They carry the property `fyrqo:bundle` = `client` and are always `required`, since
  they run in every visitor's browser;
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
  provenance. `npm audit signatures` in your app checks it.
- **GitHub releases**: each `fyrqo@<version>` release has the npm tarball, its SBOM (`fyrqo-<version>.cdx.json`), the
  SBOM of each crate (`fyrqo-server-<version>.crate.cdx.json`, …) and the `.crate` files. `create-fyrqo` releases have
  their tarball and SBOM.
- **Attestations**: each of those files has a build provenance attestation, signed through Sigstore by the workflow
  that built it. Check one with the GitHub CLI:

  ```bash
  gh release download fyrqo@0.11.0 --repo fyrqo/fyrqo
  gh attestation verify fyrqo-0.11.0.tgz --repo fyrqo/fyrqo
  ```

- **Crates** go to crates.io through its trusted publishing, from the same workflow. Fyrqo publishes no binaries: the
  crates are libraries, and your app's server binary is built by `fyrqo build` on your machine or in your CI.

### Reproducible builds

The npm tarballs, the `.crate` files and the SBOMs are built twice and compared byte for byte in CI on every change
(`bun scripts/reproducible.ts`, and `--crates`). A tarball that would record the path it was built in fails the check
too. To rebuild a release and compare it with the published tarball:

```bash
umask 022   # file modes are part of the tarball: the release's checkout has 644 and 755
git clone --branch fyrqo@0.11.0 https://github.com/fyrqo/fyrqo && cd fyrqo
bun install --frozen-lockfile
bun run release:dry           # builds and packs into .publish/tarballs, publishes nothing
sha256sum .publish/tarballs/fyrqo-0.11.0.tgz
```

Use the Bun version the release ran with (its workflow log shows it): another version may compress differently.
