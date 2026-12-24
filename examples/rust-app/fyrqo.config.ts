import { rustAdapter } from 'fyrqo/adapters/rust'
import { defineConfig } from 'fyrqo/config'
import { cache, cors, health, metrics, rateLimit, securityHeaders, sessions } from 'fyrqo/plugins'
import { tenant } from './src/plugins/tenant.ts'

export default defineConfig({
  app: {
    lang: 'en',
    islands: { lifecycle: true },
    head: '<link rel="icon" href="/favicon.svg" type="image/svg+xml"><meta name="theme-color" content="#FF6A00">',
    beforePaint: ['./src/before-paint.ts'],
  },
  adapter: rustAdapter(),
  data: { kvs: { scratch: { driver: { rust: 'rust_app_server::scratch' } } } },
  // /greet and /greet/[name] reuse layout CSS. The latter also links a sheet with an image.
  // scripts/rust-parity.ts compares the HTML and serves the linked assets on each runtime.
  css: { split: 'layout' },
  // Dev runs the TS; `fyrqo build` compiles pages, loaders and endpoints to Rust.
  backend: { runtime: 'rust' },
  // `security` in the document and the typed client only (the default `api.securityCheck`): /api/documented lets a
  // request without the token in.
  api: { security: { bearer: { type: 'http', scheme: 'bearer' } } },
  plugins: [
    // A plugin with a TS and a Rust half (RFC 0031): `ctx.tenant`, a `tenant` rule, an `x-tenant` header.
    tenant({ header: 'x-tenant-id' }),
    // Built-in plugins (RFC 0031 §1): their code is in the server and the binary because they are listed.
    // scripts/rust-parity.ts compares what each one answers on both runtimes.
    cors({ origins: ['https://app.example.com'], credentials: true, exposeHeaders: ['x-tenant'] }),
    rateLimit({ '/api/documented': { limit: 3, window: 3600, key: 'global' } }),
    cache({ cdn: { host: 'cloudflare' } }),
    // Kept in ctx.kv: /api/session ends all sessions of a person.
    sessions({ store: 'kv' }),
    // `/_fyrqo/ready` asks `ready` in src/hooks.ts, and `/_fyrqo/metrics` has the job of src/jobs.
    health(),
    metrics(),
    securityHeaders({
      csp: { 'style-src': ["'self'"], 'style-src-attr': ["'unsafe-inline'"] },
      frameOptions: 'DENY',
      contentTypeOptions: 'nosniff',
      referrerPolicy: 'no-referrer',
    }),
  ],
})
