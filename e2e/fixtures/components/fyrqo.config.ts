import { defineConfig } from 'fyrqo/config'

/** The app `e2e/components.test.ts` drives: control flow and `<Image>` in islands, changed after they are live. */
export default defineConfig({
  app: { lang: 'en' },
})
