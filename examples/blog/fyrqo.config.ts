import { staticAdapter } from '@fyrqo/adapter-static'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  adapter: staticAdapter(),
  app: { lang: 'en' },
  budgets: { clientJs: 0 },
})
