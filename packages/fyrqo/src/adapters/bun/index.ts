import { join } from 'node:path'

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
      const entry = join(ctx.outDir, '.bun-entry.js')
      const out = options.out ?? 'index.js'
      await Bun.write(
        entry,
        `import { handler, serveOptions } from ${JSON.stringify(ctx.serverEntry)}
import { serveBun } from ${JSON.stringify(Bun.resolveSync('#serve/bun', import.meta.dir))}
const server = await serveBun(
  handler,
  { ...serveOptions, static: { ...serveOptions.static, dir: import.meta.dir + '/client' } },
  process.argv.slice(2),
)
console.log(server.port ? 'fyrqo listening on ' + server.url : 'fyrqo: running jobs, no HTTP (--jobs only)')
`,
      )
      const result = await Bun.build({
        entrypoints: [entry],
        outdir: ctx.outDir,
        naming: out,
        target: 'bun',
        minify: true,
      })
      await Bun.file(entry).delete()
      if (!result.success) throw new Error(result.logs.map((l) => l.message).join('\n'))
      ctx.log(`bun server: ${join(ctx.outDir, out)}  (run: bun ${join(ctx.outDir, out)})`)
    },
  }
}
