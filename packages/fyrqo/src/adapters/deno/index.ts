import { cpSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type AdapterContext, bundle } from '#adapters/utils'
import { startOptions } from '#adapters/utils/endpoints'

export interface DenoAdapterOptions {
  /** Output directory relative to `outDir`. Default `deno`. */
  dir?: string
}

const SERVER = `import { fileURLToPath } from 'node:url'
import { serveDeno } from __SERVE_DENO__
import { handler, serveOptions } from __SERVER_ENTRY__

const dir = fileURLToPath(new URL('./client', import.meta.url))
const server = await serveDeno(handler, __OPTIONS__, Deno.args)
console.log(server.port ? 'fyrqo listening on ' + server.url : 'fyrqo: running jobs, no HTTP (--jobs only)')
`

/** What Deno needs to serve on every core: without it a port can't be shared, and one thread serves. */
const CORES = '--unstable-net'

/**
 * Builds `dist/deno/server.js`. Run with `deno run --allow-net --allow-read --allow-env --allow-sys --unstable-net
 * dist/deno/server.js`. Without `--unstable-net`, one thread serves.
 */
export function denoAdapter(options: DenoAdapterOptions = {}): {
  name: string
  serverTarget: 'node'
  build: (ctx: AdapterContext) => Promise<void>
} {
  return {
    name: 'fyrqo/adapters/deno',
    serverTarget: 'node',
    async build(ctx) {
      const out = join(ctx.outDir, options.dir ?? 'deno')
      // Deno runs `node:` built-ins natively, so the server is bundled for the node target.
      await bundle(
        ctx,
        SERVER.replace(
          '__SERVE_DENO__',
          JSON.stringify(Bun.resolveSync('#serve/deno', import.meta.dir)),
        ).replace('__OPTIONS__', () => startOptions(ctx.serverEntry, 'dir')),
        out,
        'server.js',
        'node',
        [],
        true,
      )
      // Deno takes packages from `node_modules` only next to a package.json. It stays empty: Deno also asks it for the
      // kind of files in there that have none of their own.
      if (existsSync(join(out, 'node_modules'))) writeFileSync(join(out, 'package.json'), '{}\n')
      cpSync(ctx.clientDir, join(out, 'client'), { recursive: true })
      ctx.log(
        `deno server: ${join(out, 'server.js')}  (run: deno run -A ${CORES} ${join(out, 'server.js')})`,
      )
    },
  }
}
