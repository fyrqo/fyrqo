import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { type AdapterContext, headerRoutes, remotePattern } from '#adapters/utils'
import { bundleServer } from '#adapters/utils/bundle'
import { appName, serviceName } from '#adapters/utils/names'
import { hostRoot } from '#adapters/utils/paths'
import { unremovable } from '#adapters/utils/rules'
import { CHANNEL_PREFIX } from '#config/defaults'
import { VERCEL_STATIC_HEADERS } from '#config/defaults-hosts'
import { JOBS_CRON_PATH } from '#config/defaults-jobs'
import { firstOf } from '#config/text'
import { builtJobs, hostCrons, jobsManifest } from '#jobs'
import { fileFor } from '#router'
import { checkPrerenders, writePrerenders } from './prerenders.ts'

export interface VercelAdapterOptions {
  /** Edge regions, e.g. `['iad1']`. Default: Vercel's default. */
  regions?: string[]
  /** Vercel ISR for explicitly public, fixed paths. Seconds per page. */
  isr?: { origin: string; pages: Record<string, number>; runtime?: `nodejs${number}.x` }
}

const FUNCTION = `import { handler } from __SERVER_ENTRY__

export default function (request, context) {
  const ip = request.headers.get('x-vercel-forwarded-for')?.split(',').at(-1)?.trim()
  return handler(request, ip ? Object.assign(Object.create(context ?? null), { clientAddress: ip }) : context)
}
`

/** The path the CDN finds a page's file by: the decoded address, but for an escaped slash, which is no folder's. */
function cdnPath(page: string): string {
  try {
    return decodeURIComponent(page.slice(1).replace(/%2f/gi, '%252F'))
  } catch {
    return page.slice(1)
  }
}

/** The files of prerendered endpoints whose name doesn't tell the CDN their type (`/api/plans`): the build has a rule. */
const endpointTypes = (ctx: AdapterContext): Record<string, { contentType: string }> =>
  Object.fromEntries(
    (ctx.headers ?? []).flatMap(({ path, exact, set }) => {
      const contentType = exact && set?.['content-type']
      return contentType ? [[fileFor(path, false), { contentType }]] : []
    }),
  )

/** The URLs the CDN serves from `dir`: every file by its path, a prerendered page by the page's (`/about`). */
function staticUrls(dir: string, prerendered: readonly string[]): string[] {
  const pages = new Map(prerendered.map((p) => [fileFor(p), p]))
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(dir.length + 1)
        .replaceAll('\\', '/'),
    )
    .sort()
    .map((file) => pages.get(file) ?? `/${file}`)
}

/**
 * Stops the build for a header rule the CDN cannot follow: a removal of a header Vercel adds to static files
 * itself, where a static file is. Left in, the file would keep Vercel's value while the function's own
 * responses lose the header.
 */
function checkRemovals(ctx: AdapterContext): void {
  const urls = staticUrls(ctx.clientDir, ctx.prerendered ?? [])
  const lines = unremovable(ctx, urls, VERCEL_STATIC_HEADERS).map(
    (r) =>
      `headers[${JSON.stringify(r.path)}] removes ${r.header}, which Vercel adds to the static files it serves and a route cannot take away: ${firstOf(r.urls)}`,
  )
  if (lines.length > 0)
    throw new Error(
      `fyrqo/adapters/vercel: ${lines.join('\n')}\nSet the header to the value you want there instead of removing it, or narrow the rule to URLs the function answers.`,
    )
}

/** Whether Vercel converts images of this app: for all of them, for those of `images.remote`, or for a single one. */
function converts(images: NonNullable<AdapterContext['images']>, serverEntry: string): boolean {
  if (images.loader === 'vercel' || images.remote.length > 0) return true
  const app = join(dirname(serverEntry), 'app.js')
  return existsSync(app) && /\bloader:\s*["'`]vercel["'`]/.test(readFileSync(app, 'utf8'))
}

/** Writes `.vercel/output` (Build Output API v3): static files on the CDN, the app as an edge function. */
export function vercelAdapter(options: VercelAdapterOptions = {}): {
  name: string
  serverTarget: 'browser'
  build: (ctx: AdapterContext) => Promise<void>
} {
  return {
    name: 'fyrqo/adapters/vercel',
    serverTarget: 'browser',
    async build(ctx) {
      // Before anything is written: a configuration the CDN's rules cannot express is an error, not a difference
      // between a static file and the function found after the deploy.
      checkRemovals(ctx)
      const pages = await checkPrerenders(ctx, options.isr)
      const base = hostRoot(ctx, 'VERCEL', '.vercel/output')
      const output = join(base, '.vercel', 'output')
      // Also the root's for a service: `vercel deploy --prebuilt` would send what an earlier build left there.
      for (const dir of [ctx.root, base])
        rmSync(join(dir, '.vercel', 'output'), { recursive: true, force: true })
      cpSync(ctx.clientDir, join(output, 'static'), { recursive: true })
      const fn = join(output, 'functions', 'render.func')
      mkdirSync(fn, { recursive: true })
      await bundleServer(ctx, FUNCTION, fn, 'index.js', 'vercel')
      writeFileSync(
        join(fn, '.vc-config.json'),
        JSON.stringify({
          runtime: 'edge',
          entrypoint: 'index.js',
          ...(options.regions ? { regions: options.regions } : {}),
        }),
      )
      await writePrerenders(ctx, output, pages, options.isr?.runtime)
      // Schedules (`src/jobs`): Vercel's crons call the cron path, which ticks them (with CRON_SECRET set).
      const crons = hostCrons(
        jobsManifest(await builtJobs(ctx.serverEntry), Date.now(), () => {}),
        true,
      )
      writeFileSync(
        join(output, 'config.json'),
        JSON.stringify(
          {
            version: 3,
            ...(crons.length > 0
              ? { crons: crons.map((schedule) => ({ path: JOBS_CRON_PATH, schedule })) }
              : {}),
            // `<Image>` with the loader `vercel`: the widths and quality it asks for. Without this part, Vercel
            // answers each of its addresses with a 404.
            ...(ctx.images && converts(ctx.images, ctx.serverEntry)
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
            overrides: {
              ...endpointTypes(ctx),
              // Prerendered pages: serve `about.html` at `/about`, straight from the CDN.
              ...Object.fromEntries(
                (ctx.prerendered ?? [])
                  .filter((p) => p !== '/')
                  .map((p) => [
                    fileFor(p),
                    { path: cdnPath(p), contentType: 'text/html; charset=utf-8' },
                  ]),
              ),
            },
            routes: [
              // Hashed build files: cached for good, before anything else.
              ...headerRoutes(ctx).slice(0, 1),
              // `app.trailingSlash: 'always'`: prerendered pages are files the function never sees, so the CDN
              // sends `/about` to `/about/` itself (files with a dot and realtime channels aside, as the app does).
              // With a slash, every request reaches the function, which applies the app's rule.
              ...(ctx.trailingSlash === 'always'
                ? [
                    {
                      src: `^/((?!${CHANNEL_PREFIX.slice(1)})(?:[^/]+/)*[^/.]+)$`,
                      status: 308,
                      headers: { Location: '/$1/' },
                    },
                  ]
                : []),
              { handle: 'filesystem' },
              { src: '^/(.*)$', dest: '/render' },
              // Files served from the CDN (public files, prerendered pages) get the app's header
              // rules too, as the function's responses do: `security`, `headers`, `server.static`.
              { handle: 'hit' },
              ...headerRoutes(ctx).slice(1),
            ],
          },
          null,
          2,
        ),
      )
      const where =
        ctx.service && base !== ctx.root
          ? ` --cwd ${relative(ctx.root, base)} --project ${serviceName(appName(ctx.root), ctx.service.name)}`
          : ''
      ctx.log(`vercel: ${output}  (deploy: vercel deploy --prebuilt${where})`)
    },
  }
}
