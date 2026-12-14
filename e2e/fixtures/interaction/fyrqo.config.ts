import { defineConfig } from 'fyrqo/config'

/** The app `e2e/interaction.test.ts` times: a long keyed list, an input that filters, and client navigation. */
export default defineConfig({
  app: { lang: 'en', navigation: 'client' },
})
