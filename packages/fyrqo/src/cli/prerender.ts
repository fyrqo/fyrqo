import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkOutputFiles } from '#adapters/utils'
import { type EndpointHeaders, fileAnswer, noteEndpoints } from '#adapters/utils/endpoints'
import { buildAddress, holdsLocalhost, sayLocalhost, siteOrigin } from '#adapters/utils/origin'
import { renderPath } from '#adapters/utils/paths'
import { indexingReport, type RenderReport, renderNativeFiles } from '#adapters/utils/report'
import type { HeaderRule } from '#config/headers'
import type { TrailingSlash } from '#config/paths'
import { type PrefixRoot, prefixRoot, type StaticPage, sitemap, staticPages } from '#i18n/static'
import { buildPath, fileFor, prerenderEntries, type RouteDef } from '#router'
import { buildRules } from '#router/rules'
import type { CacheEntry } from '#server'
import { textual } from '#server/cache'
import { utf8Text } from '#server/kept-body'
import type { I18nOptions, RulesByPath } from '#spec'
import { freshModule } from './fresh.ts'

interface ServerEntry {
  handler: (request: Request, platform: { prerender: true }) => Promise<Response>
  routes: RouteDef[]
  options?: {
    trailingSlash?: TrailingSlash
    i18n?: I18nOptions
    rules?: RulesByPath[]
    headers?: HeaderRule[]
  }
}

/** The files of a prerendered page: one per locale with `i18n`. */
export function pageFiles(i18n: I18nOptions | undefined, path: string): StaticPage[] {
  return i18n ? staticPages(i18n, path) : [{ url: path, file: fileFor(path) }]
}

/** A page or GET endpoint to prerender: its URL path, and the route it comes from. */
export interface PrerenderPage {
  path: string
  route: string
  /** A GET endpoint's answer, written as it is (no `.html`). */
  endpoint?: boolean
  /** It has `revalidate`: the build's copy starts the server's cache instead of being a file of its own. */
  seed?: boolean
}

/**
 * The pages and GET endpoints of the routes whose rules say `prerender` (`export const prerender = true` or
 * `{ entries }`, a layout's or the config's `rules`): a static pattern as it is, a dynamic one once per `entries()`
 * item. Both runtimes prerender this list. Pages with an `action` are left to the server; with `revalidate`, the copy
 * built here is where the cache starts.
 */
export async function prerenderList(
  routes: readonly RouteDef[],
  log: (message: string) => void,
  paths?: readonly RulesByPath[],
): Promise<PrerenderPage[]> {
  const pages: PrerenderPage[] = []
  for (const { pattern, value, endpoint, seed, action } of prerenderRoutes(routes, paths)) {
    if (action) {
      log(
        `prerender: ${pattern} has an \`action\` (form posts need the server), so it isn't prerendered`,
      )
      continue
    }
    const at = (path: string): PrerenderPage => ({
      path,
      route: pattern,
      ...(endpoint ? { endpoint } : {}),
      ...(seed ? { seed } : {}),
    })
    const entries = prerenderEntries(value)
    if (!pattern.includes('[')) pages.push(at(pattern))
    else if (entries) for (const p of await entries()) pages.push(at(buildPath(pattern, p)))
    else
      log(
        `prerender: ${pattern} is dynamic and names no params (\`prerender = { entries }\`): it renders on its first request`,
      )
  }
  return pages
}

/** A page or GET endpoint whose rules say `prerender`. */
interface PrerenderRoute {
  pattern: string
  /** What the module exports as `prerender`. */
  value: Parameters<typeof prerenderEntries>[0]
  endpoint: boolean
  /** It has `revalidate`. */
  seed: boolean
  /** A page that takes form posts, which only the server can answer. */
  action: boolean
}

function* prerenderRoutes(
  routes: readonly RouteDef[],
  paths?: readonly RulesByPath[],
): Generator<PrerenderRoute> {
  for (const route of routes) {
    const leaves = [
      { mod: route.page, endpoint: false, target: 'page' },
      { mod: route.endpoint?.GET ? route.endpoint : undefined, endpoint: true, target: 'GET' },
    ]
    for (const { mod, endpoint, target } of leaves) {
      const rules = mod ? buildRules(route, target, paths) : undefined
      if (!mod || !rules?.prerender) continue
      yield {
        pattern: route.pattern,
        value: mod.prerender,
        endpoint,
        seed: rules.revalidate !== undefined,
        action: !endpoint && !!route.page?.action,
      }
    }
  }
}

/**
 * For a Rust server that can't be started here: the routes with `prerender`, which it renders at each request instead.
 * What is made of the finished pages, the sitemap and the preview images, no server makes: an app with them stops here.
 */
export async function leaveOut(
  serverEntry: string,
  clientDir: string,
  { system, og }: { system: string; og: boolean },
): Promise<string[]> {
  const { routes, options }: ServerEntry = await import(freshModule(serverEntry))
  const found = [...prerenderRoutes(routes, options?.rules)].filter(({ action }) => !action)
  const { i18n } = options ?? {}
  const lost = [
    ...(og ? ['the preview images of `og`'] : []),
    ...(i18n?.site && i18n.routing !== 'none' && !existsSync(join(clientDir, 'sitemap.xml'))
      ? ['the sitemap of `i18n.site`']
      : []),
  ]
  if (lost.length && found.some(({ endpoint }) => !endpoint))
    throw new Error(
      `The server is for ${system} and can't be started here, so its pages with \`prerender\` can't be made now, and ${lost.join(' and ')} would be missing. Build on ${system}, for example while its container image is made.`,
    )
  return [...new Set(found.map(({ pattern }) => pattern))]
}

/** The Rust build's binary: it renders the pages instead of the TS handler. */
export interface NativeRenderer {
  binary: string
  /** The build's `outDir` (`FYRQO_DIST`). */
  outDir: string
}

/** A file to prerender: its URL and file, what it comes from, and whether it seeds the cache. */
type Job = StaticPage & { pattern: string; owner: string; page: boolean; seed: boolean }

/** The jobs of the pages: once per locale for a translated page, an endpoint once. */
function jobsOf(pages: readonly PrerenderPage[], i18n: I18nOptions | undefined): Job[] {
  return pages.flatMap((p): Job[] =>
    p.endpoint
      ? [
          {
            url: p.path,
            file: fileFor(p.path, false),
            owner: p.route,
            pattern: p.route,
            page: false,
            seed: !!p.seed,
          },
        ]
      : pageFiles(i18n, p.path).map((f) => ({
          ...f,
          pattern: p.route,
          owner: f.url === p.route ? p.route : `${p.route} (${f.url})`,
          page: true,
          seed: !!p.seed,
        })),
  )
}

/**
 * Where a seeded copy is kept by path: `GET <path>` for an endpoint (as the server keys it), the path for a page.
 * A page of a locale told apart by a header or a host is not seeded: its path alone doesn't name it.
 */
const seedKey = (job: Job): string | undefined =>
  !job.url.startsWith('/') || job.headers ? undefined : job.page ? job.url : `GET ${job.url}`

/** Puts a rendered answer among the copies the server's cache starts with. */
type Keep = (job: Job, path: string, headers: Record<string, string>, bytes: ArrayBuffer) => void

/** Hands `keep` what the Rust server's binary `render`s of `seeds` into a folder of their own. */
async function nativeSeeds(
  seeds: Job[],
  render: (dir: string) => Promise<EndpointHeaders>,
  keep: Keep,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-seed-'))
  try {
    const said = await render(dir)
    for (const job of seeds) {
      const headers = job.page
        ? { 'content-type': 'text/html; charset=utf-8' }
        : said[`/${job.file}`]
      const bytes = new Uint8Array(readFileSync(join(dir, job.file)))
      keep(job, job.url, headers ?? {}, bytes.buffer)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Renders pages and GET endpoints that `export const prerender` to files in `clientDir`, next to the other static
 * files: `/about` → `about.html`. Hosts serve them without running the server; the server still renders them if a
 * host doesn't. A route with `revalidate` is rendered too, into `seed.js` / `seed.json` next to the server entry:
 * the server's cache starts with that copy and refreshes it on its schedule. `native`: the Rust build renders the
 * same pages with its binary. `ogSite`: `og.site`, where the site runs if `i18n.site` doesn't say. Returns the URL paths
 * of the pages written as files.
 */
export async function prerenderPages(
  serverEntry: string,
  clientDir: string,
  log: (message: string) => void,
  native?: NativeRenderer,
  output?: RenderReport,
  ogSite?: string,
): Promise<string[]> {
  const { handler, routes, options } = (await import(freshModule(serverEntry))) as ServerEntry
  const { i18n, trailingSlash: slashes } = options ?? {}
  const site = siteOrigin(i18n?.site, ogSite)
  const { report, excluded } = indexingReport(i18n, output)
  const pages = await prerenderList(routes, log, options?.rules)
  const all = jobsOf(pages, i18n)
  const files = all.filter((j) => !j.seed)
  const seeds = all.filter((j) => j.seed && seedKey(j) !== undefined)
  const paths = pages.filter((p) => !p.seed && !p.endpoint).map((p) => p.path)
  const written = files
    .filter(
      (p) => p.page && p.url.startsWith('/') && p.file === fileFor(p.url.split('?')[0] as string),
    )
    .map((p) => p.url)
  // A file of the build's own, planned with the pages: nothing of the app's is replaced by it unseen.
  const root = i18n && prefixRoot(i18n, written, slashes)
  // Before writing anything: a file two routes (or a route and `public/`) would both write.
  checkOutputFiles(root ? [...files, root] : files, clientDir)
  const seed: Record<string, CacheEntry> = {}
  const endpoints: EndpointHeaders = {}
  /** The cache keeps text: a binary answer is rendered when it is asked for. */
  const keep: Keep = (job, path, headers, bytes) => {
    const body = textual(headers['content-type'] ?? null) ? utf8Text(bytes) : undefined
    if (body === undefined) return
    seed[seedKey(job) ?? ''] = seedEntry(headers, body)
    report?.rendered(path, job.page, body, true, job.pattern)
  }
  if (native) {
    const jobs = (list: Job[]) =>
      list.map((f) => ({
        path: renderPath(f.url, slashes),
        pattern: f.pattern,
        file: f.file,
        page: f.page,
        ...(f.headers ? { headers: f.headers } : {}),
      }))
    const how = { ...native, site, rules: options?.headers, report }
    Object.assign(endpoints, await renderNativeFiles(how, clientDir, jobs(files)))
    const render = (dir: string) =>
      renderNativeFiles({ ...how, report: undefined }, dir, jobs(seeds))
    if (seeds.length > 0) await nativeSeeds(seeds, render, keep)
  } else
    for (const job of [...files, ...seeds]) {
      const path = renderPath(job.url, slashes)
      const res = await handler(
        new Request(buildAddress(path, site), {
          headers: {
            accept: job.page ? 'text/html' : '*/*',
            ...job.headers,
          },
        }),
        { prerender: true },
      )
      if (res.status !== 200) throw new Error(`Prerendering ${job.url} returned ${res.status}`)
      const { blob, headers } = await fileAnswer(res, job.page, job.url, options?.headers)
      if (job.seed) {
        keep(job, path, headers, await blob.arrayBuffer())
        continue
      }
      if (!job.page) endpoints[`/${job.file}`] = headers
      const file = join(clientDir, job.file)
      mkdirSync(dirname(file), { recursive: true })
      const body = new Uint8Array(await blob.arrayBuffer())
      writeFileSync(file, body)
      report?.rendered(path, job.page, body, false, job.pattern)
    }
  if (!site) {
    const html = (job: Job): string =>
      job.seed
        ? (seed[seedKey(job) ?? '']?.body ?? '')
        : readFileSync(join(clientDir, job.file), 'utf8')
    const local = all.filter((job) => job.page && holdsLocalhost(html(job)))
    const setting = i18n ? '`i18n.site`' : '`og.site`'
    sayLocalhost(
      local.map((job) => job.url),
      setting,
      log,
    )
  }
  writeSeed(dirname(serverEntry), seed)
  noteEndpoints(dirname(serverEntry), endpoints)
  const n = paths.length
  if (n > 0)
    log(
      `prerendered ${n} page${n === 1 ? '' : 's'}${i18n ? ` in ${i18n.locales.length} locales` : ''}${native ? ' (Rust)' : ''}`,
    )
  const s = Object.keys(seed).length
  if (s > 0)
    log(`prerendered ${s} cached cop${s === 1 ? 'y' : 'ies'} (\`revalidate\` refreshes them)`)
  if (i18n) {
    // The sitemap lists route paths: domain pages have absolute URLs and host folders instead.
    if (root) report?.rendered('/', true, root.html)
    if (writeLocaleFiles(clientDir, i18n, root, paths, excluded, slashes).sitemap)
      log('sitemap.xml for published, indexable pages')
    else if (!i18n.site && n > 0)
      log('i18n: no `site`, so prerendered pages have root-relative alternate links and no sitemap')
  }
  return written
}

/**
 * A copy the build rendered, as the cache keeps it. What the server adds to an answer (security headers, `ETag`) it
 * adds to this one when it serves it.
 */
function seedEntry(headers: Record<string, string>, body: string): CacheEntry {
  return { body, status: 200, headers: Object.entries(headers), time: Date.now() }
}

/**
 * The copies the server's cache starts with: `seed.js` for the TS server entry (which imports it, so a bundler
 * takes it along) and `seed.json` for the Rust server. Always written, empty when there are none.
 */
export function writeSeed(serverDir: string, seed: Record<string, CacheEntry>): void {
  const json = JSON.stringify(seed)
  writeFileSync(join(serverDir, 'seed.js'), `export const seed = ${json}\n`)
  writeFileSync(join(serverDir, 'seed.json'), json)
}

/**
 * The `prefix` root page and the sitemap of a translated site, next to its pages. `root`: the root page the
 * build planned, if any; `paths`: the route paths prerendered, before localizing.
 */
export function writeLocaleFiles(
  dir: string,
  i18n: I18nOptions,
  root: PrefixRoot | undefined,
  paths: readonly string[],
  excluded?: ReadonlySet<string>,
  slashes?: TrailingSlash,
): { sitemap: boolean } {
  if (root) writeFileSync(join(dir, root.file), root.html)
  // An app's own `public/sitemap.xml` wins.
  const own = existsSync(join(dir, 'sitemap.xml'))
  const map = own ? undefined : sitemap(i18n, paths, excluded, slashes)
  if (map) writeFileSync(join(dir, 'sitemap.xml'), map)
  return { sitemap: map !== undefined }
}
