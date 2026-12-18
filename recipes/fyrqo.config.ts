import { defineConfig } from 'fyrqo/config'
import { openapi, sessions } from 'fyrqo/plugins'
import { convert } from './src/drizzle.ts'

export default defineConfig({
  portable: false,
  plugins: [openapi(), sessions({ store: 'kv' })],
  data: { db: { driver: 'sqlite' } },
  types: {
    inputs: ['schema.prisma', 'note.schema.json', 'generate.ts'],
    generate: [
      ['bun', 'run', 'models'],
      ['bun', 'generate.ts'],
    ],
  },
  api: { toJsonSchema: convert },
})
