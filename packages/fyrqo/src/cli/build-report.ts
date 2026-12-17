import type { Rendered } from '#adapters/utils/report'
import { BUILD_REPORT } from '#config/defaults'
import { prerenderEntries, type RouteDef } from '#router'
import { buildRules, routeTargets } from '#router/rules'
import type { RulesByPath } from '#spec'
import type { BuildResult } from './build.ts'

export type ReportMode = 'summary' | 'routes' | 'files'

/** Reject a missing, misspelled or repeated report mode before loading any app code. */
export function reportMode(args: readonly string[]): ReportMode {
  const flags = args.filter((s) => s === '--report' || s.startsWith('--report='))
  const flag = flags[0]
  if (flag === undefined) return BUILD_REPORT
  const mode = flag === '--report' ? args[args.indexOf(flag) + 1] : flag.slice('--report='.length)
  if (flags.length === 1 && (mode === 'summary' || mode === 'routes' || mode === 'files'))
    return mode
  throw new Error('Choose one --report mode: summary, routes or files.')
}

// A prerender path may include credentials, query parameters or terminal escape sequences.
function label(path: string): string {
  const url = URL.parse(path)
  const text = url ? url.host + url.pathname : (path.split(/[?#]/, 1)[0] ?? '')
  return JSON.stringify(text).slice(1, -1)
}

const base = 'https://build.invalid'
const media = 'img[src],script[src],audio[src],video[src],source[src],track[src]'

/** Count direct local references only. Resolving them never fetches a URL or reads an asset. */
function links(html: string, path: string, shared: Set<string>): number {
  const local = new Set<string>()
  const page = URL.parse(path, base)
  if (!page) return 0
  let root = page
  const add = (value: string | null) => {
    if (!value?.trim() || value.trimStart().startsWith('#')) return
    const url = URL.parse(value, root)
    if (
      !url ||
      !['https:', 'http:'].includes(url.protocol) ||
      url.origin !== page.origin ||
      !url.pathname.startsWith('/')
    )
      return
    shared.add(url.pathname)
    local.add(url.pathname)
  }
  new HTMLRewriter()
    .on('base[href]', {
      element(el) {
        root = URL.parse(el.getAttribute('href') ?? '', page) ?? page
      },
    })
    .on(media, {
      element(el) {
        add(el.getAttribute('src'))
      },
    })
    .on('video[poster]', {
      element(el) {
        add(el.getAttribute('poster'))
      },
    })
    .on('fyrqo-island[data-c]', {
      element(el) {
        add(el.getAttribute('data-c'))
      },
    })
    .on('link[href]', {
      element(el) {
        if (
          /(?:^|\s)(stylesheet|preload|modulepreload|icon|manifest)(?:$|\s)/i.test(
            el.getAttribute('rel') ?? '',
          )
        )
          add(el.getAttribute('href'))
      },
    })
    .transform(html)
  return local.size
}

/** Each service has its own report. Pages built as files are reported when the renderer finishes them. */
export function buildReport(
  mode: ReportMode,
  log: (message: string) => void,
  sizes?: BuildResult['routeSizes'],
) {
  const shared = new Set<string>()
  const detailed = mode !== 'summary'
  let files = 0
  let seeds = 0
  let bytes = 0
  let header = false
  function row(
    mode: string,
    kind: string,
    path: string,
    size?: number,
    refs?: number,
    pattern?: string,
  ) {
    if (!header) {
      log('  Mode          Bytes Assets    JS  Lazy Eager KiB   All KiB  Response   Route')
      header = true
    }
    const js = pattern && sizes ? sizes[pattern] : undefined
    const scripts = js
      ? [
          js.files.length,
          js.lazyFiles,
          ((js.brotli - js.lazyBrotli) / 1024).toFixed(2),
          (js.brotli / 1024).toFixed(2),
        ]
      : ['—', '—', '—', '—']
    const bytes = size === undefined ? '—' : String(size)
    log(
      `  ${mode.padEnd(8)} ${bytes.padStart(10)} ${String(refs ?? '—').padStart(6)} ${String(scripts[0]).padStart(5)} ${String(scripts[1]).padStart(5)} ${String(scripts[2]).padStart(9)} ${String(scripts[3]).padStart(9)}  ${kind.padEnd(10)} ${label(path)}`,
    )
  }
  const rendered: Rendered = (path, page, body, seed, pattern) => {
    const size =
      typeof body === 'number'
        ? body
        : typeof body === 'string'
          ? Buffer.byteLength(body)
          : body.byteLength
    if (seed) seeds++
    else files++
    bytes += size
    if (!detailed) return
    const kind = page ? 'HTML' : 'API GET'
    const refs =
      page && typeof body !== 'number'
        ? links(typeof body === 'string' ? body : new TextDecoder().decode(body), path, shared)
        : undefined
    row(seed ? 'cache' : 'static', kind, path, size, refs, page ? pattern : undefined)
  }
  return {
    rendered,
    detail: detailed,
    routes(
      routes: readonly RouteDef[],
      rules: readonly RulesByPath[] | undefined,
      isStatic: boolean,
    ) {
      log(`route patterns ${routes.length} · ${isStatic ? 'static export' : 'server'}`)
      if (!detailed) return
      if (isStatic) return
      for (const route of routes) {
        const kinds: string[] = []
        const methods: string[] = []
        for (const target of routeTargets(route)) {
          if (target === 'action') {
            kinds.push('action POST')
            continue
          }
          const page = target === 'page'
          const mod = page ? route.page : route.endpoint
          const effective = buildRules(route, target, rules)
          if (
            (page || target === 'GET') &&
            effective.prerender &&
            !(page && route.page?.action) &&
            (!route.pattern.includes('[') || prerenderEntries(mod?.prerender))
          )
            continue
          if (page)
            kinds.push(
              route.page?.ssr === false
                ? 'client'
                : effective.revalidate !== undefined
                  ? 'SSR + revalidate'
                  : 'SSR',
            )
          else methods.push(target)
        }
        if (methods.length) kinds.push(`API ${methods.join(', ')}`)
        if (kinds.length)
          row(
            'request',
            kinds.join(' + '),
            route.pattern,
            undefined,
            undefined,
            route.page ? route.pattern : undefined,
          )
      }
    },
    finish() {
      if (files || seeds)
        log(
          `rendered: files ${files} · cache seeds ${seeds} · ${bytes} B${detailed ? ` · distinct local assets ${shared.size}` : ''}`,
        )
    },
  }
}
