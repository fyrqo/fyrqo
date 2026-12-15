import { defineConfig } from 'fyrqo/config'
import { securityHeaders } from 'fyrqo/plugins'

export default defineConfig({
  app: {
    lang: 'en',
    head: '<link rel="icon" href="/favicon.svg" type="image/svg+xml"><meta name="theme-color" content="#FF6A00">',
  },
  // The strictest headers: a CSP with Trusted Types, Subresource Integrity, no framing. See /docs/security.
  plugins: [securityHeaders({ preset: 'strict' })],
})
