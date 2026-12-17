import { defineConfig } from 'fyrqo/config'
import { compression, etag } from 'fyrqo/plugins'

export default defineConfig({
  // Built-in plugins (RFC 0031): a weak `ETag` and 304s on pages and `json()` (e2e/basic.test.ts and the runtime
  // smoke test check them), and compression by the production server, as a deployment would turn them on.
  plugins: [etag(), compression()],
  app: {
    lang: 'en',
    head: '<link rel="icon" href="/favicon.svg" type="image/svg+xml"><meta name="theme-color" content="#FF6A00">',
    // `ctx.session` for /api/account: an encrypted cookie, keyed by SESSION_SECRET.
    session: {},
  },
  // OpenAPI 3.2 at /openapi.json and the reference page at /docs/api (both opt-in).
  api: {
    openapi: { enabled: true, info: { title: 'Fyrqo basic example', version: '1.0.0' } },
    docs: { enabled: true },
    // /api/v1/greeting needs one of these, checked (`enforce`: a 401 without one); `Api-Version: 2` picks
    // src/routes/api/v2 for /api/greeting.
    securityCheck: 'enforce',
    security: {
      bearer: { type: 'http', scheme: 'bearer' },
      apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
    },
    version: { header: 'Api-Version', path: '/api/v{version}' },
  },
  // `ctx.db` for /api/notes: SQLite in memory (a file path keeps the data).
  data: { db: { driver: 'sqlite' } },
  // Memory readings, and `Server-Timing` for requests with FYRQO_PROFILE_TOKEN: scripts/rust-parity.ts compares the
  // phase names of both runtimes with it.
  // `fetch` in server code (/api/upstream): a smaller body cap than the default, which the parity script reaches.
  // Static files' `ETag` (opt-in), as a production deployment would turn it on.
  server: {
    profile: true,
    fetch: { responseBytes: 100_000 },
    static: { etag: true },
  },
  budgets: { clientJs: 6 },
  // Route rules by path (RFC 0019 §7): /api/rules sets its own over these.
  rules: {
    '/api/rules/**': {
      cache: 'no-store',
      headers: { 'X-Rules': 'path', 'X-Path': 'yes', 'X-Robots-Tag': 'noindex' },
    },
  },
})
