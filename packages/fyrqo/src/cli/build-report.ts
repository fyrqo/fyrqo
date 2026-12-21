import type { Rendered } from '#adapters/utils/report'
import { BUILD_REPORT } from '#config/defaults'
import { prerenderEntries, type RouteDef } from '#router'
import { buildRules, routeTargets } from '#router/rules'
import type { RulesByPath } from '#spec'
import type { BuildResult } from './build.ts'

import type { Alternatives, DocumentScripts, LoadingReport } from './loading-report.ts'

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
/** Candidate URLs may contain commas, including a whole data URL. Descriptors end at a comma. */
function* candidates(srcset: string | null) {
  if (!srcset) return
  const url = /[^\t\n\f\r ,][^\t\n\f\r ]*/g
  for (let token = url.exec(srcset); token; token = url.exec(srcset)) {
    const value = token[0]
    yield value.replace(/,+$/, '')
    if (value.endsWith(',')) continue
    const end = srcset.indexOf(',', url.lastIndex)
    if (end === -1) break
    url.lastIndex = end + 1
  }
}

/** Count local references in one HTML pass. Preserve alternatives without predicting a viewport. */
function links(html: string, path: string, shared: Set<string>, details: boolean) {
  const local = new Set<string>()
  const page = URL.parse(path, base)
  if (!page) return
  let root = page
  const scripts: DocumentScripts = {
    immediate: new Set(),
    load: new Set(),
    idle: new Set(),
    visible: new Set(),
    interaction: new Set(),
  }
  const preload = new Set<string>()
  const images: Alternatives[] = []
  let picture: Set<string> | undefined
  const add = (value: string | null, group?: Set<string>) => {
    if (!value?.trim() || value.trimStart().startsWith('#')) return
    const url = URL.parse(value, root)
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.origin !== page.origin) return
    shared.add(url.pathname)
    local.add(url.pathname)
    group?.add(url.pathname)
  }
  const image = (
    kind: Alternatives['kind'],
    src: string | null,
    srcset: string | null,
    group = new Set<string>(),
  ) => {
    add(src, group)
    for (const value of candidates(srcset)) add(value, group)
    if (details && group.size) images.push({ kind, candidates: [...group] })
  }
  new HTMLRewriter()
    .on('base[href]', {
      element(el) {
        root = URL.parse(el.getAttribute('href') ?? '', page) ?? page
      },
    })
    .on('audio[src],video[src],source[src],track[src]', {
      element(el) {
        add(el.getAttribute('src'))
      },
    })
    .on('video[poster]', {
      element(el) {
        add(el.getAttribute('poster'))
      },
    })
    .on('picture', {
      element(el) {
        picture = new Set()
        el.onEndTag(() => {
          picture = undefined
        })
      },
    })
    .on('picture source[srcset]', {
      element(el) {
        for (const value of candidates(el.getAttribute('srcset'))) add(value, picture)
      },
    })
    .on('img', {
      element(el) {
        const srcset = el.getAttribute('srcset')
        if (picture || srcset)
          image(picture ? 'picture' : 'image', el.getAttribute('src'), srcset, picture)
        else add(el.getAttribute('src'))
      },
    })
    .on('script[src]', {
      element(el) {
        const type = el.getAttribute('type')?.trim().toLowerCase()
        if (
          !type ||
          type === 'module' ||
          /^(?:application|text)\/(?:x-)?(?:java|ecma)script$|^text\/(?:javascript1\.[0-5]|jscript|livescript)$/.test(
            type,
          )
        )
          add(el.getAttribute('src'), scripts.immediate)
      },
    })
    .on('fyrqo-island[data-c]', {
      element(el) {
        const value = el.getAttribute('data-s')
        const group =
          value === 'load' || value === 'idle' || value === 'interaction'
            ? scripts[value]
            : scripts.visible
        add(el.getAttribute('data-c'), group)
        add(el.getAttribute('data-l'), group)
      },
    })
    .on('link', {
      element(el) {
        const rel = (el.getAttribute('rel') ?? '').toLowerCase().split(/\s+/)
        const href = el.getAttribute('href')
        if (rel.includes('preload') && el.getAttribute('imagesrcset'))
          image('preload', href, el.getAttribute('imagesrcset'))
        else if (
          rel.includes('modulepreload') ||
          (rel.includes('preload') && el.getAttribute('as') === 'script')
        )
          add(href, preload)
        else if (rel.some((key) => ['stylesheet', 'preload', 'icon', 'manifest'].includes(key)))
          add(href)
      },
    })
    .transform(html)
  return { count: local.size, scripts, images, preload }
}

function routeRows(log: (message: string) => void, sizes: BuildResult['routeSizes']) {
  let header = false
  return function row(
    mode: string,
    kind: string,
    path: string,
    size?: number,
    refs?: number,
    pattern?: string,
  ) {
    if (!header) {
      log('  Mode          Bytes Assets    JS  Lazy Static KiB   All KiB  Response   Route')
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
}

/** Each service has its own report. Pages built as files are reported when the renderer finishes them. */
export function buildReport(
  mode: ReportMode,
  log: (message: string) => void,
  sizes?: BuildResult['routeSizes'],
  loading?: LoadingReport,
) {
  const shared = new Set<string>()
  const detailed = mode !== 'summary'
  let files = 0
  let seeds = 0
  let bytes = 0
  const row = routeRows(log, sizes)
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
    if (!detailed && !loading) return
    const kind = page ? 'HTML' : 'API GET'
    const refs =
      page && typeof body !== 'number'
        ? links(
            typeof body === 'string' ? body : new TextDecoder().decode(body),
            path,
            shared,
            !!loading,
          )
        : undefined
    if (detailed)
      row(seed ? 'cache' : 'static', kind, path, size, refs?.count, page ? pattern : undefined)
    if (loading && refs) {
      const line = loading.document(
        label(path),
        pattern,
        refs.scripts,
        pattern ? (sizes?.[pattern]?.files ?? []) : [],
        refs.images,
        refs.preload,
      )
      if (mode === 'files') log(`    ${line}`)
    }
  }
  return {
    rendered,
    detail: detailed || !!loading,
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
