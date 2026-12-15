import { rustAdapter } from 'fyrqo/adapters/rust'
import { defineConfig } from 'fyrqo/config'
import { tenant } from './src/plugins/tenant.ts'

export default defineConfig({
  app: {
    lang: 'en',
    head: '<link rel="icon" href="/favicon.svg" type="image/svg+xml"><meta name="theme-color" content="#FF6A00">',
    beforePaint: ['./src/before-paint.ts'],
  },
  adapter: rustAdapter(),
  // Dev runs the TS; `fyrqo build` compiles pages, loaders and endpoints to Rust.
  backend: { runtime: 'rust' },
  // `security` in the document and the typed client only (the default `api.securityCheck`): /api/documented lets a
  // request without the token in.
  api: { security: { bearer: { type: 'http', scheme: 'bearer' } } },
  // A plugin with a TS and a Rust half (RFC 0031): `ctx.tenant`, a `tenant` rule, an `x-tenant` header.
  plugins: [tenant({ header: 'x-tenant-id' })],
})
