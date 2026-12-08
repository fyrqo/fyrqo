import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { type AdapterContext, bundle, IMMUTABLE_HEADERS } from '@fyrqo/adapter-utils'

const FUNCTION = `import { handler } from __SERVER_ENTRY__

export default (request, context) => handler(request, context)

export const config = { path: '/*', preferStatic: true }
`

/**
 * Netlify Functions v2 (web-standard Request/Response). Publishes `dist/client` and writes the
 * function to `.netlify/functions-internal`, where Netlify picks up framework functions.
 */
export function netlifyAdapter(): {
  name: string
  serverTarget: 'node'
  build: (ctx: AdapterContext) => Promise<void>
} {
  return {
    name: '@fyrqo/adapter-netlify',
    serverTarget: 'node',
    async build(ctx) {
      const fnDir = join(ctx.root, '.netlify', 'functions-internal')
      mkdirSync(fnDir, { recursive: true })
      await bundle(ctx, FUNCTION, fnDir, 'fyrqo-server.mjs', 'node')
      writeFileSync(join(ctx.clientDir, '_headers'), IMMUTABLE_HEADERS)
      ctx.log(`netlify: function ${join(fnDir, 'fyrqo-server.mjs')}`)
      ctx.log(`  netlify.toml → [build] publish = "${relative(ctx.root, ctx.clientDir)}"`)
    },
  }
}
