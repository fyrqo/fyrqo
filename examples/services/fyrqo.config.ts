import { defineConfig } from 'fyrqo/config'

/**
 * Three services from one repository (RFC 0031 §3). Each start file names its routes, hooks and plugins; here are
 * where each one listens and what it runs on. `fyrqo dev` serves them all on one port (`/web`, `/billing`,
 * `/search`), `fyrqo build` writes `dist/<name>/`, `fyrqo start billing` runs one.
 */
export default defineConfig({
  app: { lang: 'en' },
  services: {
    web: { entry: 'src/server.ts', port: 3100, hosts: ['web.localhost'] },
    billing: {
      entry: 'services/billing/server.ts',
      port: 3101,
      host: '127.0.0.1',
      hosts: ['billing.localhost'],
    },
    // Compiled to Rust by `fyrqo build`; `/internal` is left out of its deployment.
    search: {
      entry: 'services/search/server.ts',
      port: 3102,
      runtime: 'rust',
      routes: { exclude: ['/internal'] },
    },
  },
  // A service may import shared code (src/lib) and other services' types, never their runtime code.
  isolation: 'error',
})
