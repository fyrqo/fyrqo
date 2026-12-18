import { apiDocs, openapi } from 'fyrqo/plugins'
import { defineService } from 'fyrqo/server'
import { stamp } from '../../src/lib/stamp.ts'

/**
 * The billing API: its routes are `./routes`, its hooks `./hooks.ts` (both the defaults), and its own plugin after
 * the app's. Its port and host are in fyrqo.config.ts. It documents itself at /openapi.json and /docs/api.
 */
export default defineService({
  hooks: './hooks.ts',
  plugins: [
    stamp({ service: 'billing' }),
    openapi({ info: { title: 'Billing', version: '1.0.0' } }),
    apiDocs(),
  ],
})
