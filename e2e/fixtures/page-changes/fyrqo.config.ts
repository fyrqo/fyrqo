import { defineConfig } from 'fyrqo/config'

/** The app `e2e/page-changes.test.ts` drives: what a page change keeps, and what it shows, on both servers. */
export default defineConfig({
  app: { lang: 'en' },
  navigation: { mode: 'client', viewTransition: false },
  elements: { 'x-app': { load: './src/elements/app.ts', when: 'load' } },
})
