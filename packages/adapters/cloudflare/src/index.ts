import { cpSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type AdapterContext,
  bundle,
  type HeaderOptions,
  headersFile,
  staticPathRules,
  withNoTransform,
} from '@fyrqo/adapter-utils'

export interface CloudflareAdapterOptions extends HeaderOptions {
  /** Output directory relative to `outDir`. Default `cloudflare`. */
  dir?: string
}

/** What `fyrqo build --runtime rust` adds to the adapter context. */
interface RustContext {
  backend?: { runtime: 'ts' | 'rust' }
  rust?: { worker?: (out: string) => Promise<{ bytes: number }> }
}

const WORKER = `import { handler } from __SERVER_ENTRY__

export default {
  fetch(request, env, ctx) {
    return handler(request, { env, ctx, cf: request.cf })
  },
}
`

/** The worker with `noTransform`: what it renders is marked `no-transform` too. */
const WORKER_NO_TRANSFORM = `import { handler } from __SERVER_ENTRY__

const withNoTransform = ${withNoTransform.toString()}

export default {
  async fetch(request, env, ctx) {
    return withNoTransform(await handler(request, { env, ctx, cf: request.cf }))
  },
}
`

/**
 * Builds one directory that deploys to both (the TS runtime as JS; `--runtime rust` as a Rust
 * Worker: `_worker.js` loading `index.wasm`, no JS rendering):
 *   - Cloudflare Workers with static assets: main = "<dir>/_worker.js", [assets] directory = "<dir>"
 *   - Cloudflare Pages: deploy "<dir>" (advanced mode `_worker.js`)
 * Static files are served by the platform before the worker runs; bindings reach loaders as
 * `platform.env`.
 */
export function cloudflareAdapter(options: CloudflareAdapterOptions = {}): {
  name: string
  serverTarget: 'browser'
  runtimes: ['ts', 'rust']
  build: (ctx: AdapterContext & RustContext) => Promise<void>
} {
  return {
    name: '@fyrqo/adapter-cloudflare',
    serverTarget: 'browser',
    runtimes: ['ts', 'rust'],
    async build(ctx) {
      const out = join(ctx.outDir, options.dir ?? 'cloudflare')
      cpSync(ctx.clientDir, out, { recursive: true })
      const exclude = staticPathRules(ctx.clientDir, 90, ctx.prerendered)
      const rust = ctx.backend?.runtime === 'rust'
      if (rust) {
        if (!ctx.rust?.worker)
          throw new Error(
            '@fyrqo/adapter-cloudflare: the Rust Worker needs `fyrqo build --runtime rust`.',
          )
        await ctx.rust.worker(out)
        if (options.noTransform)
          ctx.log(
            '  noTransform: set for files; the Rust Worker sends its own Cache-Control (set no-transform in your hooks)',
          )
      } else
        await bundle(
          ctx,
          options.noTransform ? WORKER_NO_TRANSFORM : WORKER,
          out,
          '_worker.js',
          'browser',
        )
      writeFileSync(join(out, '_headers'), headersFile(options))
      writeFileSync(
        join(out, '.assetsignore'),
        '_worker.js\n_routes.json\n_headers\nfyrqo-addon.wasm\n',
      )
      writeFileSync(
        join(out, '_routes.json'),
        JSON.stringify({ version: 1, include: ['/*'], exclude }),
      )
      ctx.log(`cloudflare: ${out}`)
      ctx.log(
        `  workers: wrangler deploy (main = "<dir>/_worker.js${rust ? '/index.js' : ''}", [assets] directory = "<dir>")`,
      )
      ctx.log(`  pages:   wrangler pages deploy ${out}`)
    },
  }
}
