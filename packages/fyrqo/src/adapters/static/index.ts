import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { type HeadersContext, writeHeaders } from '#adapters/utils'
import { prefixRootPage, sitemap, staticPages } from '#i18n/static'
import type { RouteDef } from '#router'
import { buildPath, fileFor } from '#router'

export interface StaticAdapterOptions {
  /** Output directory, relative to `outDir`. Default `static`. */
  dir?: string
  /** Origin used for prerender requests. Default `http://localhost`. */
  origin?: string
  /** Extra paths to render, e.g. pages only reachable by params without `entries()`. */
  paths?: string[]
}

interface ContextLike extends HeadersContext {
  outDir: string
  clientDir: string
  serverEntry: string
  /** `--runtime rust`: pages are rendered by the native binary. */
  rust?: { binary: string }
  /** `og` in the config: draws the link preview images of the pages written to `dir`. */
  previews?: (dir: string, paths: string[]) => Promise<void>
  log: (message: string) => void
}

interface Job {
  /** Root-relative, or absolute (`i18n` with `domain` routing: the locale's host). */
  path: string
  file: string
  page: boolean
  anyStatus?: boolean
  /** Request headers (`i18n` with `none` routing: the locale's cookie or `Accept-Language`). */
  headers?: Record<string, string>
}

/** Renders jobs with the Rust binary (`app render <dir>`, jobs as JSON on stdin). */
async function renderRust(binary: string, outDir: string, out: string, jobs: Job[]): Promise<void> {
  const proc = Bun.spawn([binary, 'render', out], {
    env: { ...process.env, FYRQO_DIST: outDir },
    stdin: new Blob([
      JSON.stringify(jobs.map(({ anyStatus, ...j }) => ({ ...j, any_status: !!anyStatus }))),
    ]),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`Rust render failed (exit ${code}):\n${err}`)
}

interface ServerEntry {
  handler: (request: Request) => Promise<Response>
  routes: RouteDef[]
  options?: { i18n?: Parameters<typeof sitemap>[0] }
}

/** File a URL path is written to (re-exported from `@fyrqo/router`). */
export { fileFor }

/** Prerenders every page (and static GET endpoints) to files that any static host can serve. */
export function staticAdapter(options: StaticAdapterOptions = {}): {
  name: string
  serverTarget: 'node'
  runtimes: ['ts', 'rust']
  build: (ctx: ContextLike) => Promise<void>
} {
  return {
    name: 'fyrqo/adapters/static',
    serverTarget: 'node',
    runtimes: ['ts', 'rust'],
    async build(ctx) {
      const out = join(ctx.outDir, options.dir ?? 'static')
      // Emptied first: it must be a folder of its own inside outDir.
      const rel = relative(ctx.outDir, out)
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel))
        throw new Error(
          `[fyrqo] static adapter: dir "${options.dir}" must be a folder inside outDir`,
        )
      rmSync(out, { recursive: true, force: true })
      cpSync(ctx.clientDir, out, { recursive: true })
      const { handler, routes, options: app } = (await import(ctx.serverEntry)) as ServerEntry
      const i18n = app?.i18n
      const origin = options.origin ?? 'http://localhost'

      const jobs: { path: string; isPage: boolean }[] = []
      for (const route of routes) {
        const dynamic = route.pattern.includes('[')
        if (route.page) {
          if (!dynamic) jobs.push({ path: route.pattern, isPage: true })
          else if (route.page.entries) {
            for (const params of await route.page.entries())
              jobs.push({ path: buildPath(route.pattern, params), isPage: true })
          } else ctx.log(`skipped ${route.pattern}: dynamic page without entries()`)
        } else if (route.endpoint?.GET && !dynamic) {
          jobs.push({ path: route.pattern, isPage: false })
        }
      }
      for (const path of options.paths ?? []) jobs.push({ path, isPage: true })

      // Translated: every page once per locale (RFC 0007 §6).
      const all: Job[] = jobs.flatMap((j) =>
        i18n && j.isPage
          ? staticPages(i18n, j.path).map((p) => ({
              path: p.url,
              file: p.file,
              page: true,
              ...(p.headers ? { headers: p.headers } : {}),
            }))
          : [{ path: j.path, file: fileFor(j.path, j.isPage), page: j.isPage }],
      )
      all.push({ path: '/__fyrqo_404__', file: '404.html', page: true, anyStatus: true })
      if (ctx.rust) await renderRust(ctx.rust.binary, ctx.outDir, out, all)
      else
        for (const job of all) {
          const res = await handler(
            new Request(job.path.startsWith('http') ? job.path : origin + job.path, {
              // Files must be complete: wait for streamed (Suspense) content too.
              headers: {
                accept: job.page ? 'text/html' : '*/*',
                'x-fyrqo-prerender': '1',
                ...job.headers,
              },
            }),
          )
          if (res.status !== 200 && !job.anyStatus)
            throw new Error(`Prerender ${job.path} returned ${res.status}`)
          const file = join(out, job.file)
          mkdirSync(dirname(file), { recursive: true })
          writeFileSync(file, new Uint8Array(await res.arrayBuffer()))
        }
      // Pages written as files: link preview images (`og`) are drawn from them; with i18n, the
      // prefix root page and the sitemap list them.
      const written = all
        .filter((j) => j.page && j.path.startsWith('/') && !j.anyStatus)
        .filter((j) => j.file === fileFor(j.path.split('?')[0] as string, true))
        .map((j) => j.path)
      if (ctx.previews) await ctx.previews(out, written)
      if (i18n) {
        const root = prefixRootPage(i18n, written)
        if (root) writeFileSync(join(out, 'index.html'), root)
        const map = existsSync(join(out, 'sitemap.xml')) ? undefined : sitemap(i18n, written)
        if (map) writeFileSync(join(out, 'sitemap.xml'), map)
      }
      const count = all.length - 1
      // Cloudflare Pages and Netlify: caching for hashed assets, then `security` and `headers` from the config.
      writeHeaders(out, ctx)
      ctx.log(`static: prerendered ${count} files to ${out}${ctx.rust ? ' (Rust)' : ''}`)
    },
  }
}
