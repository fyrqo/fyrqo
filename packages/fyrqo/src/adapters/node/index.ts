import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { type AdapterContext, bundle } from '#adapters/utils'
import { startOptions } from '#adapters/utils/endpoints'

export interface NodeAdapterOptions {
  /** Output directory relative to `outDir`. Default `node`. */
  dir?: string
}

const SERVER = `import { fileURLToPath } from 'node:url'
import { serveNode } from __SERVE_NODE__
import { handler, serveOptions } from __SERVER_ENTRY__

const dir = fileURLToPath(new URL('./client', import.meta.url))
const server = await serveNode(handler, __OPTIONS__, process.argv.slice(2))
console.log(server.port ? 'fyrqo listening on ' + server.url : 'fyrqo: running jobs, no HTTP (--jobs only)')
`

/** Builds `dist/node/index.js` + `dist/node/client`. Run with `node dist/node/index.js` (Node 20+). */
export function nodeAdapter(options: NodeAdapterOptions = {}): {
  name: string
  serverTarget: 'node'
  build: (ctx: AdapterContext) => Promise<void>
} {
  return {
    name: 'fyrqo/adapters/node',
    serverTarget: 'node',
    async build(ctx) {
      const out = join(ctx.outDir, options.dir ?? 'node')
      await bundle(
        ctx,
        SERVER.replace(
          '__SERVE_NODE__',
          JSON.stringify(Bun.resolveSync('#serve/node', import.meta.dir)),
        ).replace('__OPTIONS__', () => startOptions(ctx.serverEntry, 'dir')),
        out,
        'index.js',
        'node',
        [],
        true,
      )
      cpSync(ctx.clientDir, join(out, 'client'), { recursive: true })
      ctx.log(`node server: ${join(out, 'index.js')}  (run: node ${join(out, 'index.js')})`)
    },
  }
}
