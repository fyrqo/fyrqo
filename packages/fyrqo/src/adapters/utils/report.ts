import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { localePage, resolveLocale } from '#i18n/resolve'
import { indexKey } from '#i18n/static'
import type { I18nOptions } from '#spec'
import { type NativeRenderJob, renderNative } from './index.ts'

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

/** Report only the files the native renderer actually wrote, once the batch succeeds. */
export async function renderNativeFiles(
  binary: string,
  outDir: string,
  out: string,
  jobs: readonly (NativeRenderJob & { pattern?: string })[],
  report?: RenderReport,
): Promise<void> {
  await renderNative(binary, outDir, out, jobs)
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
}

/** Record robots exclusions while rendering. No second file pass or extra parsing on ordinary sites. */
export function indexingReport(
  i: I18nOptions | undefined,
  base?: RenderReport,
  warn?: (message: string) => void,
) {
  const excluded = new Set<string>()
  if (!i?.site || i.routing === 'none') return { report: base, excluded }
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
      const loc = resolveLocale(i, { url: new URL(path, i.site).href })
      // A page can have a second address (`/en`, where `/` opens in the reader's language): it names the first one.
      const own = localePage(i, loc.path).languages.find((l) => l.code === loc.locale)
      const expected = new URL(own?.href ?? path, i.site)
      const check = (kind: string, text: string | null) => {
        if (!warn || !text) return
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
            excluded.add(indexKey(loc.locale, loc.path))
          },
        })
        .transform(head)
    },
  }
  return { report, excluded }
}
