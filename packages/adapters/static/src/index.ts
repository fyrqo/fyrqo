import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type HeadersContext, writeHeaders } from '@fyrqo/adapter-utils'
import type { RouteDef } from '@fyrqo/router'
import { buildPath, fileFor } from '@fyrqo/router'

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
  path: string
  file: string
  page: boolean
  anyStatus?: boolean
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
    name: '@fyrqo/adapter-static',
    serverTarget: 'node',
    runtimes: ['ts', 'rust'],
    async build(ctx) {
      const out = join(ctx.outDir, options.dir ?? 'static')
      rmSync(out, { recursive: true, force: true })
      cpSync(ctx.clientDir, out, { recursive: true })
      const { handler, routes } = (await import(ctx.serverEntry)) as ServerEntry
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

      const all: Job[] = jobs.map((j) => ({
        ...j,
        file: fileFor(j.path, j.isPage),
        page: j.isPage,
      }))
      all.push({ path: '/__fyrqo_404__', file: '404.html', page: true, anyStatus: true })
      if (ctx.rust) await renderRust(ctx.rust.binary, ctx.outDir, out, all)
      else
        for (const job of all) {
          const res = await handler(
            new Request(origin + job.path, {
              // Files must be complete: wait for streamed (Suspense) content too.
              headers: { accept: job.page ? 'text/html' : '*/*', 'x-fyrqo-prerender': '1' },
            }),
          )
          if (res.status !== 200 && !job.anyStatus)
            throw new Error(`Prerender ${job.path} returned ${res.status}`)
          const file = join(out, job.file)
          mkdirSync(dirname(file), { recursive: true })
          writeFileSync(file, new Uint8Array(await res.arrayBuffer()))
        }
      // Link preview images (`og`): drawn from the pages just written.
      if (ctx.previews)
        await ctx.previews(
          out,
          jobs.filter((j) => j.isPage).map((j) => j.path),
        )
      const count = jobs.length
      // Cloudflare Pages and Netlify: caching for hashed assets, then `security` and `headers` from the config.
      writeHeaders(out, ctx)
      ctx.log(`static: prerendered ${count} files to ${out}${ctx.rust ? ' (Rust)' : ''}`)
    },
  }
}
