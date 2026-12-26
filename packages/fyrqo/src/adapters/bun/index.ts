import { bunEntry } from '#adapters/utils/bun'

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

/**
 * Builds `dist/index.js`, a self-contained Bun server. Run it with `NODE_ENV=production bun dist/index.js`: Bun picks
 * the `.env` files by `NODE_ENV`.
 */
export function bunAdapter(options: BunAdapterOptions = {}): {
  name: string
  serverTarget: 'bun'
  build: (ctx: AdapterContextLike) => Promise<void>
} {
  return {
    name: 'fyrqo/adapters/bun',
    serverTarget: 'bun',
    build: (ctx) =>
      bunEntry(ctx, options.out ?? 'index.js', {
        from: Bun.resolveSync('#serve/bun', import.meta.dir),
        serve: 'serveBun',
      }),
  }
}
