# RFC 0001: Response headers and security (CSP) from the config

- Start date: 2026-12-09
- Author(s): axxra
- Status: accepted
- Tracking issue: —

## Summary

Two options in `fyrqo.config.ts` decide the headers of every response, the same way on every host:

- `headers`: rules by path (`'/*'`, `'/docs/*'`, `'/feed.xml'`) that set or remove headers.
- `security`: the security headers, by name, including a Content Security Policy that Fyrqo computes itself.

Both runtimes (TS and Rust) apply them to pages, endpoints and static files. Static hosts get them in the `_headers`
file. They replace `noTransform`, which is removed.

## Motivation

- Headers are set in three places today, none of them shared: the `_headers` the static adapters write (with hardcoded
  values), `server.static` for `@fyrqo/serve` and `fyrqo-server`, and the app's own `public/_headers`. A header set in
  one of them is missing on the others: deploy the same app to Cloudflare Pages and to a server and the headers differ.
- A strict CSP is the best defence against XSS, but writing one by hand means hashing every inline script the framework
  writes, and redoing it on every build. The framework knows these scripts; it should write the policy.
- `noTransform` solved one Cloudflare problem with a flag. It also turned off Cloudflare's compression. A general rule is
  what people need: `{ '/*': { 'Cache-Control': '…, no-transform' } }` for whoever really wants it.

## Detailed design

### `headers`

```ts
export default defineConfig({
  headers: {
    '/*': { 'X-Robots-Tag': 'noindex' },
    '/feed.xml': { 'Cache-Control': 'public, max-age=3600' },
    '/legacy/*': { 'X-Robots-Tag': null }, // null removes
  },
})
```

- A path is exact (`/feed.xml`) or ends in `*` (`/docs/*` matches `/docs/` and everything below it; `/*` matches all).
- Rules apply in the order written, after the built-in ones. For one header, the last matching rule wins: set replaces,
  `null` removes. This is the same on every host (on Cloudflare and Netlify, Fyrqo writes `! Header` before a header
  that an earlier rule could have set, so values are replaced, not joined).
- The built-in rule for hashed build files comes from `server.static.immutablePrefix` and
  `server.static.immutableCacheControl`; nothing is hardcoded in the adapters.
- Headers the app sets itself (in a `+server.ts`, `ctx.setHeader`, hooks) win over rules: rules only fill in what the
  response does not already have, except `null`, which removes.
- An app's own `public/_headers` is still kept, after the generated rules.

### `security`

```ts
export default defineConfig({
  security: {
    csp: { 'img-src': ["'self'", 'data:', 'https://images.example.com'] }, // or true for the default policy
    hsts: true,                          // or { maxAge, includeSubDomains, preload }
    frameOptions: 'SAMEORIGIN',          // X-Frame-Options; also sets CSP frame-ancestors
    crossOriginOpenerPolicy: 'same-origin',
    permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
    // on by default:
    contentTypeOptions: 'nosniff',
    referrerPolicy: 'strict-origin-when-cross-origin',
  },
})
```

- Every key is a header; `false` leaves it out. Defaults live in `@fyrqo/config` (`defaults.ts`), as all defaults do.
- On by default, because they break nothing: `X-Content-Type-Options: nosniff` and
  `Referrer-Policy: strict-origin-when-cross-origin`. Everything else is opt-in: a CSP can block a third-party script
  the app relies on, and HSTS cannot be taken back once browsers have seen it.
- `security` becomes a `'/*'` rule ahead of the app's `headers`, so a `headers` rule can still change it for a path.

### The Content Security Policy

`csp: true` gives:

```
default-src 'self'; script-src 'self' 'sha256-…'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;
font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self';
frame-ancestors 'self'
```

An object instead of `true` sets directives: a directive given replaces the default one (`'img-src': [...]`), `false`
drops it. Fyrqo adds, to `script-src`, the hashes of every inline script it writes:

- the island loader (one per build),
- the streaming script (a constant),
- the speculation rules (one per build),
- the inline scripts in the config's `head`.

These are the same for every page and every request of a build, so the policy is one string, computed at build time.
That makes it work the same everywhere, without nonces:

- prerendered pages (SSG): in `_headers` for static hosts, or by the server for files it serves;
- rendered pages (SSR, ISR, streaming), on both runtimes;
- cached pages (ISR, CDNs): nothing in the HTML changes per request.

For that, streamed regions no longer carry a script each (`<script>$fq(3)</script>`). They end with an element,
`<fyrqo-swap for="3"></fyrqo-swap>`, that the streaming script defines once.

Not covered, by design: an inline `<script>` a page writes itself, and `on*` attributes (Fyrqo compiles events to
listeners, so its pages have none). Move such scripts to a file, or add their hash to `script-src`. Styles keep
`'unsafe-inline'`: Fyrqo writes inline critical CSS and `style` attributes, and a style cannot run code.

In dev the policy is not sent (the dev server injects its own scripts); `security.csp` takes `{ dev, preview,
production }` like other options for anyone who wants it there.

`report-to`/`report-uri` are plain directives: `{ 'report-uri': ['/csp-report'] }`. `cspReportOnly: true` sends
`Content-Security-Policy-Report-Only` instead, to try a policy before enforcing it.

## Cost

- Client: the streaming script grows by a few bytes (a custom element instead of a function). No other client code.
- Server: matching a handful of path rules per response; the CSP string is precomputed.
- Teaching: one page, `docs/guide/security.md`.

## Alternatives

- Nonces per request: cannot be cached (ISR, CDNs, static hosts), and a static host cannot add them.
- `<meta http-equiv="Content-Security-Policy">`: does not support `frame-ancestors`, `report-uri` or sandboxing, and
  does not cover non-HTML responses.
- Keeping `noTransform`: a flag for one host's one feature, with a hidden cost (no compression).

## Adoption

- `noTransform` is removed (it shipped in 0.1.3; the two sites using it have dropped it). Anyone who wants the header
  writes it as a rule.
- Responses gain `X-Content-Type-Options` and `Referrer-Policy` by default; `security: { contentTypeOptions: false,
  referrerPolicy: false }` restores the old output.
- The streaming markup changes (`<fyrqo-swap>` instead of an inline call), in both runtimes at once.

## Unresolved questions

- Hashing inline scripts that pages write themselves (the compiler could hash static ones).
