import { defineConfig } from 'fyrqo/config'
import { tenant } from './src/tenant.ts'

export default defineConfig({
  plugins: [tenant({ header: 'x-tenant' })],
  // Typed by the plugins listed above, without the types `fyrqo sync` writes from this file.
  rules: { '/api/*': { tenant: { required: true }, bodyLimit: 1024 } },
})
