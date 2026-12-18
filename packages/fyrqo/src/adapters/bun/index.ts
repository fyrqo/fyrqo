import { join } from 'node:path'
import { bundleServer } from '#adapters/utils/bundle'

/** Matches `Adapter` from `fyrqo/config`, kept structural so adapters don't depend on the CLI. */
export interface BunAdapterOptions {
  /** Output file name inside `outDir`. Default `index.js`. */
  out?: string
}

export interface AdapterContextLike {
  outDir: string
  clientDir: string
  serverEntry: string
  log: (message: string) => void
}

/** Builds `dist/index.js`, a self-contained Bun server. Run it with `bun dist/index.js`. */
export function bunAdapter(options: BunAdapterOptions = {}): {
  name: string
  serverTarget: 'bun'
  build: (ctx: AdapterContextLike) => Promise<void>
} {
  return {
    name: 'fyrqo/adapters/bun',
    serverTarget: 'bun',
    async build(ctx) {
      const out = options.out ?? 'index.js'
      await bundleServer(
        ctx,
        `import { handler, serveOptions } from __SERVER_ENTRY__
import { serveBun } from ${JSON.stringify(Bun.resolveSync('#serve/bun', import.meta.dir))}
const server = await serveBun(
  handler,
  { ...serveOptions, static: { ...serveOptions.static, dir: import.meta.dir + '/client' } },
  process.argv.slice(2),
)
console.log(server.port ? 'fyrqo listening on ' + server.url : 'fyrqo: running jobs, no HTTP (--jobs only)')
`,
        ctx.outDir,
        out,
        'bun',
      )
      ctx.log(`bun server: ${join(ctx.outDir, out)}  (run: bun ${join(ctx.outDir, out)})`)
    },
  }
}
