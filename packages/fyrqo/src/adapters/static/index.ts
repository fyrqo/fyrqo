import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  checkOutputFiles,
  type HeadersContext,
  type NativeRenderJob,
  writeHeaders,
} from '#adapters/utils'
import {
  type EndpointHeaders,
  endpointRules,
  fileAnswer,
  noteEndpoints,
} from '#adapters/utils/endpoints'
import { buildAddress, holdsLocalhost, sayLocalhost, siteOrigin } from '#adapters/utils/origin'
import { renderPath, STATIC_OUTPUT, staticFolder } from '#adapters/utils/paths'
import { indexingReport, type RenderReport, renderNativeFiles } from '#adapters/utils/report'
import { sayHeaderLimit } from '#adapters/utils/rules'
import { siteMap, writeSitemap } from '#adapters/utils/sitemap'
import { ENV_ROUTES_EXCLUDE } from '#config/defaults'
import type { FileRule, HeaderRule } from '#config/headers'
import type { TrailingSlash } from '#config/paths'
import { localizedRules, prefixRoot, staticPages } from '#i18n/static'
import { builtJobs } from '#jobs'
import type { RouteDef } from '#router'
import { buildPath, fileFor, prerenderEntries } from '#router'
import { buildRules, routeTargets } from '#router/rules'
import type { I18nOptions, RateLimitRule, RulesByPath } from '#spec'
import { finishFiles, folderPages } from './folders.ts'
import { writeLocaleWorker } from './locale-worker.ts'
import { sayRedirects } from './redirects.ts'

export interface StaticAdapterOptions {
  /** Output directory, relative to `outDir`. Default `static`. */
  dir?: string
  /** Origin of the pages while they are rendered, which they read as their `url`. Default `app.site`, else `http://localhost`. */
  origin?: string
  /** Extra paths to render, e.g. pages only reachable by params without `prerender = { entries }`. */
  paths?: string[]
  /** Bundle the locale Worker and concrete page rules for Cloudflare Pages. Off by default. */
  localeWorker?: boolean
}

interface ContextLike extends HeadersContext {
  report?: RenderReport
  /** `og.site`: where the site runs, if nothing else says it. */
  ogSite?: string
  trailingSlash?: TrailingSlash
  outDir: string
  clientDir: string
  serverEntry: string
  /** `--runtime rust`: pages are rendered by the native binary. */
  rust?: { binary: string }
  /** `og` in the config: draws the link preview images of the pages written to `dir`. */
  previews?: (dir: string, paths: string[]) => Promise<void>
  log: (message: string) => void
}

interface Job extends NativeRenderJob {
  pattern?: string
  /** What the file comes from, for build errors: a route, an extra path, the 404 page. */
  owner: string
}

interface ServerEntry {
  handler: (
    request: Request,
    platform: { prerender: true; env?: Record<string, string | undefined> },
  ) => Promise<Response>
  routes: RouteDef[]
  /** The folders that have an error page of their own. */
  fallbacks?: readonly { pattern: string }[]
  options?: {
    i18n?: I18nOptions
    rules?: RulesByPath[]
    rateLimit?: Record<string, RateLimitRule>
    headers?: HeaderRule[]
    site?: string
  }
}

/**
 * The address that the 404 page is made for: in the deepest folder with a `+404` or `+error` that holds every page. An
 * app whose pages are all under `/admin` has its page in `routes/admin/+404.tsx`, and none at the root.
 */
function notFoundPath({ routes, fallbacks = [] }: ServerEntry): string {
  const pages = routes.filter((route) => route.page).map((route) => route.pattern)
  const holds = (folder: string) =>
    !folder.includes('[') && pages.every((page) => page === folder || page.startsWith(`${folder}/`))
  const folders = fallbacks.map(({ pattern }) => pattern).filter((p) => p !== '/' && holds(p))
  return `${folders.sort((a, b) => b.length - a.length)[0] ?? ''}/404`
}

/** Route rules a static host can't follow (it runs no code): `cors`, `bodyLimit` and `timeout` need a server. */
const SERVER_RULES = ['cors', 'bodyLimit', 'timeout'] as const

/**
 * The rules a static host can't follow, by where they are set. A rate limit is an error: the paths it guards would
 * be open (a security setting). The others are warnings naming the rule: the files are served without it.
 * (`revalidate` is warned of with the render options; `headers` and `cache` go into `_headers`.)
 */
function staticRuleProblems(
  routes: readonly RouteDef[],
  options: ServerEntry['options'],
): { errors: string[]; warnings: string[] } {
  const errors = new Set<string>()
  const warnings = new Set<string>()
  for (const path of Object.keys(options?.rateLimit ?? {}))
    errors.add(`rateLimit['${path}']: a static host can't limit requests`)
  for (const p of options?.rules ?? []) {
    if (p.rules.rateLimit)
      errors.add(`rules['${p.path}'].rateLimit: a static host can't limit requests`)
    for (const key of SERVER_RULES)
      if (p.rules[key] !== undefined) warnings.add(`rules['${p.path}'].${key} needs a server`)
  }
  for (const route of routes)
    for (const target of routeTargets(route)) {
      const rules = buildRules(route, target, [])
      const at = (key: string) =>
        `${route.pattern}: \`${key}\` (from ${rules.from[key] || 'the route'})`
      if (rules.rateLimit) errors.add(`${at('rateLimit')}: a static host can't limit requests`)
      for (const key of SERVER_RULES)
        if (rules[key] !== undefined) warnings.add(`${at(key)} needs a server`)
    }
  return { errors: [...errors], warnings: [...warnings] }
}

/** Stops the build on a rate limit (the paths would be open), and warns of the other server-only rules. */
function checkStaticRules(
  routes: readonly RouteDef[],
  options: ServerEntry['options'],
  log: (message: string) => void,
): void {
  const { errors, warnings } = staticRuleProblems(routes, options)
  if (errors.length > 0)
    throw new Error(
      `static: rate limits need a server (use a server adapter, or remove them):\n${errors.map((e) => `  ${e}`).join('\n')}`,
    )
  for (const w of warnings) log(`static: ${w}; a static host serves the files without it`)
}

/** File a URL path is written to (re-exported from `@fyrqo/router`). */
export { fileFor }

/** Methods a static host never runs: only `GET` is written to a file. */
const UNSERVED_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const

/**
 * What a static build leaves out, by route, and why: a static host serves files, so a dynamic route without
 * `prerender = { entries }`, an endpoint's other methods and a page's `action` answer 404 there.
 */
export function notWritten(routes: readonly RouteDef[]): { route: string; why: string }[] {
  const out: { route: string; why: string }[] = []
  for (const route of routes) {
    const dynamic = route.pattern.includes('[')
    const page = route.page
    const endpoint = route.endpoint
    const pageWritten =
      page !== undefined && (!dynamic || prerenderEntries(page.prerender) !== undefined)
    if (page && !pageWritten)
      out.push({ route: route.pattern, why: 'a dynamic page without `prerender = { entries }`' })
    if (page?.action !== undefined)
      out.push({ route: route.pattern, why: "the page's `action` (form POST)" })
    if (!endpoint) continue
    if (endpoint.GET && !page && dynamic && prerenderEntries(endpoint.prerender) === undefined)
      out.push({
        route: route.pattern,
        why: 'GET of a dynamic endpoint without `prerender = { entries }`',
      })
    const methods = UNSERVED_METHODS.filter((m) => endpoint[m] !== undefined)
    if (methods.length > 0) out.push({ route: route.pattern, why: methods.join(', ') })
  }
  return out
}

/** Says which addresses a static host won't find: a file name can't hold a character of theirs (`/a%3Ab`, `a:b`). */
function sayUnnamed(jobs: readonly Job[], log: (message: string) => void): void {
  const paths = jobs.filter((j) => /%[\dA-F]{2}/.test(j.file)).map((j) => j.path)
  if (paths.length > 0)
    log(
      `static: a file name can't hold a character of these addresses, so a static host answers 404 for them (choose other params, or use a server adapter):\n  ${paths.join(', ')}`,
    )
}

/** Says which endpoints a host only sends as what they are if it reads `_headers`: their names have no ending for it. */
function sayUntyped(rules: readonly FileRule[], log: (message: string) => void): void {
  const typed = rules.flatMap(({ path, set }) => {
    const type = set?.['content-type']
    return type ? [`${path} (${type})`] : []
  })
  if (typed.length > 0)
    log(
      `static: the type of these is in _headers alone, and a host that does not read it (GitHub Pages) sends them as downloads. An ending in the route's name (\`plans.json\`) tells every host:\n  ${typed.join(', ')}`,
    )
}

/** Writes the files, and gives the headers the endpoints among them answered with. */
async function renderFiles(
  ctx: ContextLike,
  out: string,
  all: Job[],
  { handler, options }: ServerEntry,
  { site, missing }: { site: string | undefined; missing: string },
): Promise<EndpointHeaders> {
  ctx.log(`rendering ${all.length} static files`)
  const { headers: rules } = options ?? {}
  const { outDir, report, rust } = ctx
  if (rust) return renderNativeFiles({ ...rust, outDir, site, rules, report }, out, all)
  const endpoints: EndpointHeaders = {}
  for (const job of all) {
    const res = await handler(
      new Request(buildAddress(job.path, site), {
        // Files must be complete: wait for streamed (Suspense) content too.
        headers: {
          accept: job.page ? 'text/html' : '*/*',
          ...job.headers,
        },
      }),
      // The 404 page is that of an address without a route, also in an app whose `/[year]` would answer there.
      job.anyStatus
        ? { prerender: true, env: { ...process.env, [ENV_ROUTES_EXCLUDE]: missing } }
        : { prerender: true },
    )
    if (res.status !== 200 && !job.anyStatus)
      throw new Error(`Prerender ${job.path} returned ${res.status}`)
    const { blob, headers } = await fileAnswer(res, job.page, job.path, rules)
    if (!job.page) endpoints[`/${job.file}`] = headers
    const file = join(out, job.file)
    mkdirSync(dirname(file), { recursive: true })
    const body = new Uint8Array(await blob.arrayBuffer())
    writeFileSync(file, body)
    ctx.report?.rendered(job.anyStatus ? '404.html' : job.path, job.page, body, false, job.pattern)
  }
  return endpoints
}

// Resolve dynamic entries before clearing the previous site's output.
async function staticJobs(routes: readonly RouteDef[], paths: readonly string[] = []) {
  const jobs: { path: string; isPage: boolean; owner: string; pattern: string }[] = []
  for (const route of routes) {
    const dynamic = route.pattern.includes('[')
    const owner = route.pattern
    const isPage = route.page !== undefined
    const mod = route.page ?? (route.endpoint?.GET ? route.endpoint : undefined)
    if (!mod) continue
    const entries = prerenderEntries(mod.prerender)
    if (!dynamic) jobs.push({ path: route.pattern, isPage, owner, pattern: owner })
    else if (entries)
      for (const params of await entries()) {
        const path = buildPath(route.pattern, params)
        jobs.push({ path, isPage, pattern: owner, owner: `${owner} (${path})` })
      }
  }
  for (const path of paths)
    jobs.push({ path, isPage: true, pattern: path, owner: `paths: ${path}` })
  return jobs
}

/** The files of the jobs, translated: every page once per locale (RFC 0007 §6). Then the 404 page. */
function staticFiles(
  jobs: Awaited<ReturnType<typeof staticJobs>>,
  i18n: I18nOptions | undefined,
  missing: string,
): Job[] {
  const files: Job[] = jobs.flatMap(({ path, isPage, owner, pattern }) =>
    i18n && isPage
      ? staticPages(i18n, path).map((p) => ({
          path: p.url,
          file: p.file,
          page: true,
          pattern,
          owner: p.url === path ? owner : `${owner} (${p.url})`,
          ...(p.headers ? { headers: p.headers } : {}),
        }))
      : [{ path, file: fileFor(path, isPage), page: isPage, owner, pattern }],
  )
  const notFound = { file: '404.html', page: true, anyStatus: true, owner: 'the 404 page' }
  // The `url` its head and components see: a name of ours would stand in the links they make of it.
  return [...files, { path: missing, ...notFound }]
}

/** Prerenders every page (and static GET endpoints) to files that any static host can serve. */
export function staticAdapter(options: StaticAdapterOptions = {}): {
  name: string
  serverTarget: 'node'
  runtimes: ['ts', 'rust']
  build: (ctx: ContextLike) => Promise<void>
} {
  const output = { [STATIC_OUTPUT]: options.dir }
  return {
    ...output,
    name: 'fyrqo/adapters/static',
    serverTarget: 'node',
    runtimes: ['ts', 'rust'],
    async build(ctx) {
      // Emptied first: it must be a folder of its own inside outDir.
      const out = staticFolder(ctx.outDir, output)
      const entry = (await import(ctx.serverEntry)) as ServerEntry
      const { routes, options: app } = entry
      checkStaticRules(routes, app, ctx.log)
      const jobs = await staticJobs(routes, options.paths)
      const i18n = app?.i18n
      if (options.localeWorker && !i18n?.routing.startsWith('prefix'))
        throw new Error(
          'static: localeWorker needs i18n with prefix or prefix-except-source routing',
        )
      rmSync(out, { recursive: true, force: true })
      cpSync(ctx.clientDir, out, { recursive: true })
      const site = siteOrigin(options.origin, app?.i18n?.site, app?.site, ctx.ogSite)

      const missing = notFoundPath(entry)
      const all = staticFiles(jobs, i18n, missing)
      // Pages written as files: link preview images (`og`) are drawn from them; with i18n, the
      // prefix root page and the sitemap list them.
      const written = all
        .filter((j) => j.page && j.path.startsWith('/') && !j.anyStatus)
        .filter((j) => j.file === fileFor(j.path.split('?')[0] as string, true))
        .map((j) => j.path)
      // A file of the build's own, planned with the pages: nothing of the app's is replaced by it unseen.
      const root = i18n && prefixRoot(i18n, written, ctx.trailingSlash)
      // Before writing anything: a file two inputs (or an input and `public/`) would both write.
      checkOutputFiles(root ? [...all, root] : all, out)
      const folders = folderPages(all, ctx.trailingSlash)
      checkOutputFiles(folders, out)
      sayUnnamed(all, ctx.log)
      for (const job of all) job.path = renderPath(job.path, ctx.trailingSlash)
      const { report, excluded } = indexingReport(app ?? {}, ctx.report, ctx.log)
      const endpoints = await renderFiles(report ? { ...ctx, report } : ctx, out, all, entry, {
        site,
        missing,
      })
      if (!site) {
        const holds = ({ page, anyStatus, file }: Job): boolean =>
          page && !anyStatus && holdsLocalhost(readFileSync(join(out, file), 'utf8'))
        sayLocalhost(
          all.filter(holds).map((job) => job.path),
          '`app.site`',
          ctx.log,
        )
      }
      if (ctx.previews) await ctx.previews(out, written)
      let headers = ctx.headers ?? []
      // Route paths, not files: domain pages have absolute URLs and host folders.
      const paths = jobs.filter((j) => j.isPage).map((j) => j.path)
      writeSitemap(out, routes, siteMap(app ?? {}, paths, excluded, ctx.trailingSlash))
      if (i18n) {
        if (root) {
          writeFileSync(join(out, root.file), root.html)
          ctx.log(
            'i18n: / uses a fixed locale on a static host. Use the locale manifest at the edge for visitor detection.',
          )
          ctx.report?.rendered('/', true, root.html)
        }
        headers = localizedRules(headers, i18n, paths)
        if (options.localeWorker) await writeLocaleWorker(out, i18n, paths, ctx.trailingSlash)
      }
      // Cloudflare Pages and Netlify: caching for hashed assets, then `security` and `headers` from the config.
      const typed = endpointRules(endpoints, headers)
      writeHeaders(out, { ...ctx, headers: [...headers, ...typed] })
      sayUntyped(typed, ctx.log)
      // `fyrqo preview` sends the files as such a host does.
      noteEndpoints(dirname(ctx.serverEntry), endpoints)
      sayHeaderLimit(out, (m) => ctx.log(`static: ${m}`))
      const count = finishFiles(out, folders)
      const addresses = all.filter((job) => job.path.startsWith('/') && !job.anyStatus)
      sayRedirects(out, [...new Set(addresses.map((job) => job.path.split('?')[0] ?? ''))], ctx.log)
      ctx.log(`static: ${count} deployable files in ${out}${ctx.rust ? ' (Rust)' : ''}`)
      const jobNames = Object.keys(await builtJobs(ctx.serverEntry))
      if (jobNames.length > 0)
        ctx.log(
          `static: src/jobs (${jobNames.join(', ')}) run on a server adapter only: a static host runs no code`,
        )
      // Said once, together: a static host answers 404 for each of these; a server adapter serves them.
      const left = notWritten(routes)
      if (left.length > 0) {
        const width = Math.max(...left.map((l) => l.route.length))
        ctx.log(
          `static: not served by a static host (a server adapter serves them):\n${left.map((l) => `  ${l.route.padEnd(width)}  ${l.why}`).join('\n')}`,
        )
      }
    },
  }
}
