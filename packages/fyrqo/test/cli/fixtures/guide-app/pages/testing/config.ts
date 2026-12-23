/** The app's `fyrqo.config.ts`, on the pages that do not show one. */
import { defineConfig } from 'fyrqo/config'
import { sessions } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [sessions()],
  data: { db: { driver: 'sqlite', path: ':memory:' }, files: { driver: 'fs' } },
})
