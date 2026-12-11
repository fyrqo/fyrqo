import { defineConfig } from 'fyrqo/config'

/** The app `e2e/workflow.test.ts` drives: everyday journeys (edit, save, go back) under client navigation. */
export default defineConfig({
  app: { lang: 'en' },
  navigation: 'client',
})
