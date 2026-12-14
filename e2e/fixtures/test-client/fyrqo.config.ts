import { defineConfig } from 'fyrqo/config'

/** The app `e2e/test-client.test.ts` tests with `fyrqo/test` on both runtimes: sessions, a guard, a public file, a job. */
export default defineConfig({
  app: { lang: 'en', session: {} },
})
