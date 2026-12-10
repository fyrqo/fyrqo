import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type AdapterContext, bundle, remotePattern } from '@fyrqo/adapter-utils'

export interface VercelAdapterOptions {
  /** Edge regions, e.g. `['iad1']`. Default: Vercel's default. */
  regions?: string[]
}

const FUNCTION = `import { handler } from __SERVER_ENTRY__

export default function (request, context) {
  return handler(request, context)
}
`

/** Writes `.vercel/output` (Build Output API v3): static files on the CDN, the app as an edge function. */
export function vercelAdapter(options: VercelAdapterOptions = {}): {
  name: string
  serverTarget: 'browser'
  build: (ctx: AdapterContext) => Promise<void>
} {
  return {
    name: '@fyrqo/adapter-vercel',
    serverTarget: 'browser',
    async build(ctx) {
      const output = join(ctx.root, '.vercel', 'output')
      rmSync(output, { recursive: true, force: true })
      cpSync(ctx.clientDir, join(output, 'static'), { recursive: true })
      const fn = join(output, 'functions', 'render.func')
      mkdirSync(fn, { recursive: true })
      await bundle(ctx, FUNCTION, fn, 'index.js', 'browser')
      writeFileSync(
        join(fn, '.vc-config.json'),
        JSON.stringify({
          runtime: 'edge',
          entrypoint: 'index.js',
          ...(options.regions ? { regions: options.regions } : {}),
        }),
      )
      writeFileSync(
        join(output, 'config.json'),
        JSON.stringify(
          {
            version: 3,
            // `<Image>` with `images.loader: 'vercel'`: the widths and quality it asks for.
            ...(ctx.images?.loader === 'vercel'
              ? {
                  images: {
                    sizes: [...new Set(ctx.images.widths)].sort((a, b) => a - b),
                    domains: [],
                    remotePatterns: ctx.images.remote.map(remotePattern),
                    qualities: [ctx.images.quality],
                    formats: ['image/avif', 'image/webp'],
                  },
                }
              : {}),
            // Prerendered pages: serve `about.html` at `/about`, straight from the CDN.
            overrides: Object.fromEntries(
              (ctx.prerendered ?? [])
                .filter((p) => p !== '/')
                .map((p) => [
                  `${p.slice(1)}.html`,
                  { path: p.slice(1), contentType: 'text/html; charset=utf-8' },
                ]),
            ),
            routes: [
              {
                src: '^/_fyrqo/(.*)$',
                headers: { 'cache-control': 'public, max-age=31536000, immutable' },
                continue: true,
              },
              { handle: 'filesystem' },
              { src: '^/(.*)$', dest: '/render' },
            ],
          },
          null,
          2,
        ),
      )
      ctx.log(`vercel: ${output}  (deploy: vercel deploy --prebuilt)`)
    },
  }
}
