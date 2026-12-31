import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HeaderRule } from '#config/headers'
import { localePage, resolveLocale } from '#i18n/resolve'
import { indexKey } from '#i18n/static'
import { type EndpointHeaders, endpointHeaders } from './endpoints.ts'
import { type NativeRenderJob, renderNative } from './index.ts'
import { jobsAt } from './origin.ts'
import { plainSite, type SiteOptions } from './sitemap.ts'

export interface RenderReport {
  /** Only a detailed report needs the contents of an HTML file rendered by the native binary. */
  detail: boolean
  rendered: Rendered
}

export type Rendered = (
  path: string,
  page: boolean,
  body: string | Uint8Array | number,
  seed?: boolean,
  pattern?: string,
) => void

/** How a build renders with the app's binary. */
export interface NativeBuild {
  binary: string
  outDir: string
  /** The origin the site runs at, when the config names it. */
  site?: string | undefined
  /** The app's own header rules. */
  rules?: readonly HeaderRule[] | undefined
  report?: RenderReport | undefined
}

/**
 * Renders the files with the app's binary and gives the headers the endpoints among them answered with. Report only
 * the files the native renderer actually wrote, once the batch succeeds.
 */
export async function renderNativeFiles(
  { binary, outDir, site, rules, report }: NativeBuild,
  out: string,
  jobs: readonly (NativeRenderJob & { pattern?: string })[],
): Promise<EndpointHeaders> {
  const endpoints: EndpointHeaders = {}
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-render-'))
  try {
    // By file, what each endpoint's answer said: the binary writes it beside the files, for its app may print too.
    const answers = join(dir, 'answers.json')
    await renderNative(binary, outDir, out, jobsAt(jobs, site), answers)
    const said: Record<string, [string, string][]> = existsSync(answers)
      ? JSON.parse(readFileSync(answers, 'utf8'))
      : {}
    for (const { page, file, path } of jobs)
      if (!page) endpoints[`/${file}`] = endpointHeaders(new Headers(said[file]), path, rules)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  if (report)
    for (const job of jobs) {
      const file = join(out, job.file)
      report.rendered(
        job.anyStatus ? '404.html' : job.path,
        job.page,
        job.page && report.detail ? readFileSync(file) : statSync(file).size,
        false,
        job.pattern,
      )
    }
  return endpoints
}

/**
 * Record robots exclusions while rendering. No second file pass or extra parsing on ordinary sites. The pages of a site
 * with languages are noted by language and path, those of any other by their address.
 */
export function indexingReport(
  options: SiteOptions,
  base?: RenderReport,
  warn?: (message: string) => void,
) {
  const excluded = new Set<string>()
  const plain = plainSite(options)
  const i = plain ? undefined : options.i18n
  const site = plain ?? i?.site
  if (!site) return { report: base, excluded }
  const decoder = new TextDecoder()
  const report: RenderReport = {
    detail: true,
    rendered(path, page, body, seed, pattern) {
      base?.rendered(path, page, body, seed, pattern)
      if (!page || seed || typeof body === 'number') return
      const html = typeof body === 'string' ? body : decoder.decode(body)
      const end = html.indexOf('</head>')
      const head = end < 0 ? html : html.slice(0, end)
      if (path === '404.html' || !/\b(?:noindex|none|canonical|og:url)\b/i.test(head)) return
      const loc = i && resolveLocale(i, { url: new URL(path, site).href })
      // A page can have a second address (`/en`, where `/` opens in the reader's language): it names the first one.
      const own = loc && localePage(i, loc.path).languages.find((l) => l.code === loc.locale)
      const expected = new URL(own?.href ?? path, site)
      const check = (kind: string, text: string | null) => {
        if (!i || !warn || !text) return
        const actual = URL.parse(text, expected)
        if (
          actual &&
          actual.origin === expected.origin &&
          actual.pathname.replace(/\/+$/, '') === expected.pathname.replace(/\/+$/, '') &&
          (i.routing !== 'query' ||
            actual.searchParams.get(i.queryParam) === expected.searchParams.get(i.queryParam))
        )
          return
        warn(
          `[fyrqo] i18n: ${kind} differs from the published URL for ${expected.pathname}. Check shared page metadata.`,
        )
      }
      new HTMLRewriter()
        .on('link', {
          element(el) {
            if (el.getAttribute('rel')?.toLowerCase() === 'canonical')
              check('canonical', el.getAttribute('href'))
          },
        })
        .on('meta', {
          element(el) {
            if (el.getAttribute('property')?.toLowerCase() === 'og:url')
              check('og:url', el.getAttribute('content'))
            if (
              el.getAttribute('name')?.toLowerCase() !== 'robots' ||
              !/(?:^|[\s,])(?:noindex|none)(?:$|[\s,])/i.test(el.getAttribute('content') ?? '')
            )
              return
            excluded.add(loc ? indexKey(loc.locale, loc.path) : path)
          },
        })
        .transform(head)
    },
  }
  return { report, excluded }
}
