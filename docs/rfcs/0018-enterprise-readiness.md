# RFC 0018: Enterprise readiness: security, compliance, operations and support

- Start date: 2026-12-11
- Author(s): axxra
- Status: implemented (2026-12-18; accepted 2026-12-11, when the maintainer approved the plan that includes it)
- Tracking issue:

## Summary

Make Fyrqo something a bank, an insurer or a large company can choose and get through its security review,
compliance audit and operations team. That means:
- secure defaults with evidence;
- the server primitives regulated apps need (cookies, sessions, auth hooks, rate limits, idempotency, audit
  events);
- standard observability;
- a supply chain that can be verified;
- a written support and stability policy.

Each part below is a separate deliverable. Some are recipes, not APIs: a framework shouldn't be an identity
provider.

## Motivation

An enterprise review asks the same questions every time. Where Fyrqo stands today:

| Question | Today | Gap |
| --- | --- | --- |
| Security headers, CSP | `security` options; CSP hashes for inline scripts are automatic | Strict defaults are opt-in; no nonce mode; no Trusted Types; no SRI |
| CSRF | Origin / `Sec-Fetch-Site` check on form posts and on WebSocket and SSE upgrades; `trustedOrigins` | Documented, but not mapped to OWASP |
| Request limits | Body size (413), timeouts and graceful shutdown on Bun, Node, Deno and Rust; a health path | No rate limiting; no slow-request (slowloris) limits documented |
| Cookies and sessions | Set by hand through headers | No cookie API with safe defaults; no sessions; no key rotation |
| Authentication | Nothing | No hooks, guards or recipes (OIDC, SAML through a proxy, passkeys, MFA) |
| Authorization | `handle` in `src/hooks.ts` | No per-route guard declared next to the route |
| Secrets in the browser | Server exports are stripped | Islands can import server code (RFC 0015) |
| Double submits (payments) | Nothing | No idempotency keys for actions and endpoints |
| Logging, tracing, metrics | Nothing built in | No structured logs, request ids, OpenTelemetry, metrics or error-reporting hook |
| Audit trail | Nothing | No audit events for security-relevant actions |
| Supply chain | npm provenance, crates.io trusted publishing, CodeQL, OpenSSF Scorecard, a rule set on `main`, pinned Actions, the dependency policy (RFC 0013) | No SBOM; no signed checksums for the Rust binaries; no published Scorecard badge or threshold |
| Accessibility | Lighthouse 100 on examples | No axe checks in CI; no WCAG 2.2 statement |
| Privacy | Consent switch for persistence (`enabled`); Fyrqo sends no telemetry | Not stated anywhere a reviewer will look |
| Support | Semver, changesets, migration notes | No stability or LTS policy; no supported-versions table; no security response times |
| Hosting | 9 adapters and a Rust binary | No container image; no Kubernetes probes documented; no air-gapped install guide |

## Detailed design

### 1. Secure defaults, with a switch for the strictest

- `security.preset: 'strict'` turns on everything at once:
  - CSP: `default-src 'self'`, hashes for inline scripts, no `unsafe-inline`, `object-src 'none'`,
    `base-uri 'none'`, `frame-ancestors 'none'`;
  - HSTS with preload;
  - `frameOptions: 'DENY'`;
  - COOP `same-origin`, CORP `same-origin`;
  - `Permissions-Policy` with everything off;
  - Trusted Types (`require-trusted-types-for 'script'`, `trusted-types fyrqo`). The DOM runtime builds templates
    from compiled strings (`dom/runtime.ts`), so it creates them through a `fyrqo` Trusted Types policy that only
    accepts the compiler's templates. An app's own `innerHTML` prop then needs a sanitizer or its own policy, which is
    the point.

  New apps from `create-fyrqo` start with it. The existing defaults stay for existing apps.
- **CSP nonces** for dynamic pages that load third-party scripts that can't be hashed:
  `security.csp: { nonce: true }`. A fresh nonce per request, applied to every script Fyrqo writes. Both runtimes.
- **Subresource Integrity:** `integrity` on every script and stylesheet the build emits, so an asset changed on a
  CDN is refused.
- **Script inventory for PCI DSS 4.0 (requirements 6.4.3 and 11.6.1):**
  - `fyrqo build` writes `dist/security/scripts.json`: every script a page can run, its hash, and why it's there
    (island, loader, before-paint, preference).
  - In the strict preset, a production response whose scripts or security headers differ from the inventory is
    reported to `security.report` (a URL or a hook). That is the change-detection mechanism PCI asks for on
    payment pages.
  - Built (2026-12-15), on both runtimes:
    - The inventory groups scripts by route id. Inline scripts are listed by the `sha256-…` the CSP lists, files
      by URL with the `sha384-…` SRI checks. An island is listed on the routes whose page, layouts or boundaries
      import it, with the chunks it imports. `*` lists every script of the build, for pages no route matched. The
      state handoff is listed under `unlisted`, with why: it is data, not code.
    - `security.report` is `true` (the `securityReport` hook in `src/hooks.ts`, else the console), a URL (a JSON
      `POST`), or `false`. The strict preset sets `true`. Setting it turns reports on outside the preset too.
    - Scripts of the app's own (a payment provider's) are declared with why in `security.scripts`.
    - Headers are compared with the rules the inventory holds (the build's resolved `security` and `headers`),
      resolved for the request's path, not the route's pattern: a rule for one URL under a dynamic route is exact.
    - Each difference is reported once per route and process, with at most `SECURITY_REPORT_MAX_ENTRIES`
      remembered. Reports come after the response, through `waitUntil`; the response is never held or changed.
    - Pages served as files (prerendered pages on a static host or the file server) are not compared.
- Unchanged: text and attributes are escaped by default; raw HTML needs the explicit `innerHTML` prop.

### 2. Cookies and sessions

```ts
ctx.cookies.get('theme')
ctx.cookies.set('theme', 'dark', { maxAge: 31_536_000 }) // defaults: Secure, HttpOnly, SameSite=Lax, Path=/
ctx.cookies.delete('theme')

// fyrqo.config.ts
session: { store: 'cookie', secret: ['current-key', 'previous-key'], maxAge: 86_400, idle: 1_800 }
ctx.session.get('userId'); ctx.session.set('userId', id); await ctx.session.regenerate(); ctx.session.destroy()
```

- **Cookies** default to `Secure`, `HttpOnly`, `SameSite=Lax` and the `__Host-` prefix for session cookies.
  Insecure options need an explicit flag, and production warns about them.
- **Sessions:**
  - **Encrypted and signed cookie** (AES-GCM through Web Crypto, available on every runtime), or a store:
    `ctx.kv`, or your own (`SessionStore` interface; RFC 0023: Fyrqo ships interfaces, not drivers).
  - **Key rotation:** the first key signs; any listed key verifies.
  - **Absolute and idle timeouts.**
  - **`regenerate()`** after sign-in, against session fixation.
  - **Both runtimes,** with the same format, checked by a parity test.
- Defaults live in `defaults.ts`.

**Stores for all of this.** Sessions, rate limits, idempotency keys and the response cache each take a `store`:
any `KvStore` or `Database` from `data`, or a driver object. RFC 0023 makes the drivers pluggable (the app's own,
Postgres, the app's own).

### 3. Authentication and authorization

Fyrqo provides hooks and guards, plus recipes for the providers. It doesn't become an identity provider.

- **Guards next to the route:** `export const guard = (ctx) => ctx.session.get('role') === 'admin'`
  in a page, layout or endpoint. `throw redirect('/login')` sends the visitor elsewhere.
  - A layout's guard covers everything below it.
  - Guards run before loaders and actions, in both runtimes.
  - Server-only, so the export is stripped from the client.
- **`ctx.locals.user`,** typed through declaration merging, set in `handle` or a guard.
- **Recipes in the docs**, each with an example app tested in CI:
  - OpenID Connect (Entra ID, Okta, Auth0, Keycloak) with PKCE;
  - SAML through a gateway or proxy;
  - passkeys (WebAuthn);
  - TOTP and step-up MFA for sensitive actions;
  - API keys and bearer tokens for API mode;
  - mutual TLS behind a proxy.
- **Step-up:** `guard` can require a recent re-authentication (`ctx.session.authAge()`), as banks do before a
  transfer.

### 4. Abuse and double-submit protection

- **Rate limiting:**
  - **Config:** `rateLimit: { '/login': { limit: 5, window: '1m', key: 'ip' }, '/api/**': { … } }`, or
    `export const rateLimit` in a route.
  - **Stores:** memory (one instance), `ctx.kv` (any `KvStore` driver), or Cloudflare's rate-limiting binding.
  - **Response:** `429` with `RateLimit` and `Retry-After` headers (the IETF RateLimit header fields).
  - **Both runtimes.**
- **Idempotency keys** for actions and endpoints: `export const idempotent = { ttl: '24h' }`.
  - A request with the same `Idempotency-Key` returns the first response instead of running again.
  - Enhanced forms send a key per submission automatically, so a double-click or a retry over a bad network can't
    pay twice.
  - Stored through `ctx.kv` or a custom store.
- **Slow requests:** documented header and body read timeouts (they exist in `serve` and `fyrqo-server`), with
  defaults suited to a public site.

### 5. Observability

- **Structured logs:** one JSON line per request (method, route id, status, duration, request id, runtime), plus
  errors with their stack, on both runtimes. `logging: { level, format: 'json' | 'pretty', redact: ['authorization', 'cookie', …] }`.
  Sensitive headers and fields are redacted by default.
- **Request ids:**
  - taken from `traceparent` or `X-Request-Id`, or created;
  - available as `ctx.requestId`;
  - returned in a response header;
  - included in error pages, so support can find a failed request from what the user sees.
- **OpenTelemetry:**
  - **Spans:** request, loader, action, render and fetch, with the route id. W3C trace context is propagated in
    and out.
  - **Export:** the OTLP exporter is an optional peer dependency, loaded only when `telemetry.otlp` is set. No
    cost when it's off.
  - **Rust:** the `tracing` crate with an OpenTelemetry layer.
- **Metrics:** request count, duration histogram, in-flight requests, ISR hits and misses. Exposed through OTLP,
  or a Prometheus endpoint on a separate port.
- **Error reporting hook:** `handleError(error, ctx)` in `src/hooks.ts`, for Sentry or the bank's own system. It
  covers every server path: loaders, actions, endpoints, rendering, realtime. Today errors become error pages but
  can't be reported.
- **Source maps for error reports:** `build.sourcemap: 'hidden'` writes source maps next to the build without
  linking them from the served files, so an error reporter can read stacks and visitors can't fetch them.
- **Health:** the existing health path is documented as the liveness check. A `ready` check (after start-up and
  any `init` hook) is added for Kubernetes readiness.

### 6. Audit events

- `ctx.audit(event, details)` writes a structured audit event with:
  - who (from `ctx.locals.user`);
  - what and when;
  - the request id and the source IP.
- It goes to a separate sink from the normal logs (`audit: { sink }`), because audit logs often have different
  retention and access rules.
- Fyrqo emits its own events when sessions are used (session created, regenerated, destroyed), and when a guard
  denies access, a CSRF check fails or a rate limit is hit.

### 7. Supply chain and release integrity

- **SBOM:** CycloneDX for the npm package and the crates, attached to every GitHub release.
- **Signed artifacts:** the Rust binaries and the release tarballs get build provenance attestations
  (`actions/attest-build-provenance`), next to the npm provenance that already exists.
- **Reproducible builds:** documented, and checked in CI by building twice and comparing.
- **Dependencies:** RFC 0013's policy holds. The core, dom and server areas have no runtime dependencies, which
  CI enforces.
- **For apps:** `fyrqo build --sbom` writes the app's own SBOM, including what Fyrqo bundled into the client.
- **Scorecard:** keep a score of 8 or more, with the badge in the README.

### 8. Accessibility and privacy statements

- **Accessibility:** axe-core runs in the e2e suite on every example page, and a violation fails CI. The docs
  state the target, WCAG 2.2 AA, and what the framework guarantees: focus management on client navigation, route
  announcements, reduced motion respected, no layout shift from islands.
- **Privacy:** one docs page states the facts:
  - Fyrqo collects no telemetry;
  - nothing calls home at build or run time;
  - persistence is opt-in, with a consent switch;
  - before-paint scripts and preferences only read what the app declares.

  Suitable to cite in a DPIA.

### 9. Hosting in a locked-down environment

- **Container:** a reference `Dockerfile` (distroless, non-root, read-only root filesystem) for the TS server and
  the Rust binary.
- **Kubernetes:** the probes, graceful-shutdown timing, resource requests and horizontal scaling. Realtime rooms
  and `app` stores reach several instances through `drivers.pubsub` (the app brings the broker; RFC 0016).
- **Air-gapped installs:**
  - private npm registries and crate mirrors;
  - no network access at build time (fonts, icons and image codecs are all local);
  - proxies.
- **Node-only toolchains:** the Vite plugin (on the roadmap), for companies that can't adopt Bun for builds. The
  Node adapter already runs the server on Node.

### 10. Stability and support policy (published before 1.0)

- **Semver:** majors only for breaking changes. Each comes with migration notes and, where possible, a codemod in
  `fyrqo migrate` (which exists: `fyrqo migrate one-package`).
- **Deprecations:** a deprecated API warns in development for at least one minor version before it's removed.
- **Supported versions:** a table in the docs. Before 1.0, the latest minor gets fixes and security fixes. From
  1.0, each major gets 18 months of LTS with security fixes.
- **Security response:** `SECURITY.md` states the targets: acknowledgement in 2 business days, a fix or
  mitigation for critical issues in 7 days, and advisories through GitHub (CVE ids).
- **Runtimes:**
  - the supported versions of Bun, Node, Deno and Rust, and the browser baseline (Baseline Widely available);
  - each tested in CI;
  - dropping a runtime version counts as a breaking change.

## Cost

- **Client:** SRI and nonces change markup only; nothing else ships to the browser.
- **Server:**
  - every part is off until configured, except the cookie defaults and request ids;
  - request ids are about a microsecond per request;
  - the OpenTelemetry exporter is loaded only when configured.
- **Rust:** the same features behind the same config, built from the spec.

## Not in scope

**Money, decimals and rounding.** How an app stores, rounds and computes amounts is the business's own
responsibility, and its auditors'. A framework that ships money arithmetic takes on risk it can't own. Fyrqo
carries `bigint` and exact values between server and browser without loss (RFC 0016's serializer), and stops there.
Precise numbers belong in the data layer.

## Alternatives

- **"Use a gateway for all of it":** many companies do put rate limits and auth at the gateway. Fyrqo still needs
  sessions, guards, idempotency and audit events in the app. The docs show both setups.
- **Bundling a full auth system:** it ties apps to one model of identity. Hooks plus tested recipes fit
  enterprises, which already have an identity provider.

## Adoption

All additive. New apps start with the strict preset; existing apps opt in.

## Implementation plan

In order of what reviews ask first:
1. RFC 0015 (server-only code and environment variables).
2. Cookies and sessions, then guards and `ctx.locals`.
3. The strict preset, nonces, SRI and Trusted Types.
4. Request ids, structured logs and `handleError` everywhere.
5. Rate limits and idempotency.
6. OpenTelemetry, metrics and readiness.
7. Audit events.
8. SBOM, attestations and reproducible builds.
9. axe in CI, the accessibility and privacy pages.
10. The container and Kubernetes guide, and the air-gapped guide.
11. Script inventory and change reporting (PCI).
12. Support policy and `SECURITY.md` targets.
13. The authentication recipes with tested examples.

Each part lands in TS and Rust, with docs, tests and changesets, and within RFC 0017's performance contract.

## Decided

- **Sessions** default to the encrypted cookie. A store is opt-in.
- **Security checks** run throughout development. See the [security guide](../guide/security.md) for the checks and release evidence.
- The independent security audit is on hold until the maintainer resumes it.
