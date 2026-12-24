import { defineConfig } from 'fyrqo/config'
import { sessions } from 'fyrqo/plugins'

/** The app of `e2e/offline.test.ts`: a shop with a sign-in, a download and a page for when there is no network. */
export default defineConfig({
  app: { lang: 'en', navigation: 'client' },
  plugins: [sessions()],
  pwa: {
    name: 'Shop',
    display: 'browser',
    offline: { fallback: '/offline', maxEntries: 5 },
  },
})
