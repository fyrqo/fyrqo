import { defineConfig } from 'fyrqo/config'

export default defineConfig({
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
  },
  // `ctx.db` for /api/notes: SQLite in memory (a file path keeps the data).
  data: { db: { driver: 'sqlite' } },
  // Memory readings, and `Server-Timing` for requests with FYRQO_PROFILE_TOKEN: scripts/rust-parity.ts compares the
  // phase names of both runtimes with it.
  // `fetch` in server code (/api/upstream): a smaller body cap than the default, which the parity script reaches.
  server: { profile: true, fetch: { responseBytes: 100_000 } },
  budgets: { clientJs: 6 },
})
