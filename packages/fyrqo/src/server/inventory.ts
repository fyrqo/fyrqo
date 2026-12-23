/**
 * Change reporting (RFC 0018, PCI DSS 11.6.1): a page whose scripts or security headers differ from the build's
 * inventory (`security/scripts.json`) is reported, once per route and difference per process. It runs after the
 * response is made and never changes it. The Rust runtime does the same (crates/fyrqo/src/inventory.rs), with the
 * same report.
 */
import { CSP_NONCE_SOURCE, SECURITY_REPORT_MAX_ENTRIES } from '#config/defaults'
import { resolveHeaders, scriptHash } from '#config/headers'
import { logLine } from '#config/log'
import type {
  ReportedHeader,
  ReportedScript,
  ScriptInventory,
  SecurityReport,
  SecurityReportOptions,
} from '#spec'
import { inBackground } from './background.ts'
import { waitUntil } from './cache.ts'

/** `securityReport` in `src/hooks.ts`: where change reports go (your monitoring, a ticket). */
export type SecurityReporter = (report: SecurityReport) => unknown

/** A script a page holds: an inline one's text, or a file's URL (a `<script src>`, an island's module). */
export interface PageScript {
  text?: string
  src?: string
  integrity?: string
}

/** The route id of pages no route matched, and of routes the inventory doesn't list. */
export const ANY_ROUTE = '*'

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>',
}
const unescapeHtml = (v: string): string =>
  v.replace(/&(amp|quot|#39|lt|gt);/g, (e) => ENTITIES[e] ?? e)

// The patterns are the Rust runtime's too (crates/fyrqo/src/inventory.rs): whitespace is HTML's (ASCII), not Unicode's.

/** A tag's attributes by lower-case name; the first of a name wins, as in the HTML parser. */
function attributes(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of text.matchAll(
    /([^\t\n\f\r "'>/=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r "'=<>`]+)))?/g,
  )) {
    const name = (m[1] ?? '').toLowerCase()
    if (!out.has(name)) out.set(name, unescapeHtml(m[2] ?? m[3] ?? m[4] ?? ''))
  }
  return out
}

/** `type` values a browser runs: JavaScript, modules, import maps, speculation rules. Anything else is data. */
const RUNS =
  /^(|module|importmap|speculationrules|(text|application)\/(x-)?(java|ecma)script|text\/javascript1\.[0-5]|text\/(jscript|livescript))$/

/**
 * The scripts in a page: each `<script>` a browser runs (data blocks such as the state handoff are left out) and each
 * island's module and catalog (`<fyrqo-island data-c data-l>`), which the loader imports.
 */
export function pageScripts(html: string): PageScript[] {
  const out: PageScript[] = []
  // A forward scan, not one regex over the page: a tag without its `>` or a script without its end would make a
  // regex retry from every later `<script`, quadratic in the page. Here each position is read once, and an
  // unclosed tag ends the scan, as the HTML parser would read the rest as part of it.
  const open = /<(script|fyrqo-island)(?=[\t\n\f\r />])/gi
  const close = /<\/script[\t\n\f\r />]/gi
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const gt = html.indexOf('>', open.lastIndex)
    if (gt < 0) break
    const a = attributes(html.slice(open.lastIndex, gt))
    if ((m[1] ?? '').toLowerCase() === 'fyrqo-island') {
      for (const name of ['data-c', 'data-l']) {
        const src = a.get(name)
        if (src) out.push({ src })
      }
      open.lastIndex = gt + 1
      continue
    }
    close.lastIndex = gt + 1
    const end = close.exec(html)
    if (!end) break
    open.lastIndex = close.lastIndex
    const type = (a.get('type') ?? '').replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '')
    if (!RUNS.test(type.toLowerCase())) continue
    const src = a.get('src')
    const integrity = a.get('integrity')
    if (src === undefined) out.push({ text: html.slice(gt + 1, end.index) })
    else out.push(integrity === undefined ? { src } : { src, integrity })
  }
  return out
}

/** A policy's nonces as `security.cspNonce`'s source: pages match by content, never by nonce. */
const withoutNonces = (v: string): string => v.replace(/'nonce-[^']*'/g, CSP_NONCE_SOURCE)

/** What one response has that the inventory doesn't list. */
export interface Differences {
  scripts: ReportedScript[]
  headers: ReportedHeader[]
}

/** What a route's pages may run, for quick lookups: inline scripts by hash, files by URL (→ their hash). */
interface Allowed {
  hashes: Set<string>
  files: Map<string, string | undefined>
}

/** An inventory made ready once: each route's allowed scripts (as asked for), and the headers its rules name. */
interface Prepared {
  byRoute: Map<string, Allowed>
  headers: string[]
}

const prepared = new WeakMap<ScriptInventory, Prepared>()

function prepare(inventory: ScriptInventory): Prepared {
  let p = prepared.get(inventory)
  if (!p) {
    const names = new Set<string>()
    for (const r of inventory.headers ?? [])
      for (const n of [...Object.keys(r.set ?? {}), ...(r.remove ?? [])]) names.add(n.toLowerCase())
    p = { byRoute: new Map(), headers: [...names] }
    prepared.set(inventory, p)
  }
  return p
}

function allowed(inventory: ScriptInventory, route: string): Allowed {
  const { byRoute } = prepare(inventory)
  const routes = inventory.routes ?? {}
  const id = Object.hasOwn(routes, route) ? route : ANY_ROUTE
  let set = byRoute.get(id)
  if (!set) {
    set = { hashes: new Set(), files: new Map() }
    for (const s of routes[id] ?? []) {
      if (s.src !== undefined) set.files.set(s.src, s.hash)
      else if (s.hash !== undefined) set.hashes.add(s.hash)
    }
    byRoute.set(id, set)
  }
  return set
}

/**
 * The scripts of a page its route doesn't list: an inline one by the hash of its text, a file by its URL or by an
 * `integrity` other than the file's. A script the route lists but the page lacks is no difference: a page runs what
 * it needs.
 */
export async function scriptDifferences(
  inventory: ScriptInventory,
  route: string,
  scripts: readonly PageScript[],
): Promise<ReportedScript[]> {
  const ok = allowed(inventory, route)
  const found: ReportedScript[] = []
  const seen = new Set<string>()
  for (const s of scripts) {
    let r: ReportedScript | undefined
    if (s.src === undefined) {
      const hash = (await scriptHash(s.text ?? '')).slice(1, -1)
      if (!ok.hashes.has(hash)) r = { hash }
    } else {
      const listed = ok.files.get(s.src)
      const other = s.integrity !== undefined && listed !== undefined && s.integrity !== listed
      if (!ok.files.has(s.src) || other)
        r = s.integrity === undefined ? { src: s.src } : { src: s.src, integrity: s.integrity }
    }
    const key = r && scriptKey(r)
    if (r && key && !seen.has(key)) {
      seen.add(key)
      found.push(r)
    }
  }
  return found
}

/**
 * The headers of a response that differ from what the inventory's rules give its path (nonces aside): each header the
 * rules name, in the order they first name it. One they set elsewhere but not for this path is expected absent.
 */
export function headerDifferences(
  inventory: ScriptInventory,
  path: string,
  headers: Headers,
): ReportedHeader[] {
  const expected = resolveHeaders(inventory.headers ?? [], path)
  const changed: ReportedHeader[] = []
  for (const name of prepare(inventory).headers) {
    const want = expected.get(name) ?? undefined
    const raw = headers.get(name)
    const has = raw === null ? undefined : withoutNonces(raw)
    if (want === has) continue
    changed.push({
      name,
      ...(want === undefined ? {} : { expected: want }),
      ...(has === undefined ? {} : { actual: has }),
    })
  }
  return changed
}

const scriptKey = (r: ReportedScript): string =>
  r.hash ? `s ${r.hash}` : `f ${r.src ?? ''} ${r.integrity ?? ''}`

/** Differences already reported, per process: `build route difference`. */
const reported = new Set<string>()
let warnedFull = false

/**
 * The differences not reported yet, now remembered as reported. Past `max` remembered (`security.reportMaxEntries`),
 * none (said once).
 */
export function unreported(
  build: string,
  route: string,
  found: Differences,
  max = SECURITY_REPORT_MAX_ENTRIES,
): Differences {
  const fresh = <T>(items: T[], key: (item: T) => string): T[] =>
    items.filter((item) => {
      const k = `${build}\n${route}\n${key(item)}`
      if (reported.has(k)) return false
      if (reported.size >= max) {
        if (!warnedFull)
          console.warn(
            `[fyrqo] security.report: ${max} differences reported; this process reports no new ones (security.reportMaxEntries).`,
          )
        warnedFull = true
        return false
      }
      reported.add(k)
      return true
    })
  return {
    scripts: fresh(found.scripts, scriptKey),
    headers: fresh(found.headers, (h) => `h ${h.name} ${h.actual ?? ''}`),
  }
}

/** Where a report goes, and the host that keeps the work alive after the response (`waitUntil`). */
export interface ReportTarget {
  options: SecurityReportOptions
  hook: SecurityReporter | undefined
  platform: unknown
}

/** Sends a report to the hook and the URL, or else to the log, where one that either did not take goes too. */
export function deliver(report: SecurityReport, target: ReportTarget): void {
  const { hook, options, platform } = target
  const line = (): string => JSON.stringify({ securityReport: report })
  const failed = (e: unknown): void => {
    console.error('[fyrqo] security.report failed:', e)
    logLine(platform, line(), 'error')
  }
  const { url } = options
  if (hook) inBackground(platform, () => hook(report), failed)
  if (url) inBackground(platform, () => post(url, report), failed)
  if (!hook && !url) logLine(platform, line(), 'warn')
}

/** Posts a report. An answer that is no success is a failure: the report did not arrive. */
async function post(url: string, report: SecurityReport): Promise<void> {
  const answer = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(report),
  })
  await answer.body?.cancel()
  if (!answer.ok) throw new Error(`the URL answered ${answer.status}`)
}

/**
 * Compares a page with the inventory and reports what is new. The headers are read now; `html` (the page's text, or a
 * promise of it from a copy of a streamed body) after the response, kept alive by the host.
 */
export function checkPage(
  target: ReportTarget,
  route: string,
  path: string,
  html: string | Promise<string> | undefined,
  headers: Headers,
): void {
  const { inventory } = target.options
  const changed = headerDifferences(inventory, path, headers)
  const report = async (): Promise<void> => {
    const text = await html
    const scripts =
      text === undefined ? [] : await scriptDifferences(inventory, route, pageScripts(text))
    const found = unreported(
      inventory.build,
      route,
      { scripts, headers: changed },
      target.options.maxEntries,
    )
    if (found.scripts.length === 0 && found.headers.length === 0) return
    deliver(
      {
        build: inventory.build,
        route,
        path,
        at: new Date().toISOString(),
        scripts: found.scripts,
        headers: found.headers,
      },
      target,
    )
  }
  waitUntil(
    target.platform,
    report().catch((e) => console.error('[fyrqo] security.report failed:', e)),
  )
}
