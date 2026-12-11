import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ASSETS_PREFIX, CACHE_IMMUTABLE } from '#config/defaults'
import { type HeaderRule, pathMatches, securityRule } from '#config/headers'

export interface AdapterContext extends HeadersContext {
  root: string
  outDir: string
  clientDir: string
  serverEntry: string
  /** URL paths prerendered to HTML files in `clientDir` (`/about` → `about.html`). */
  prerendered?: string[]
  /** The app's sources (`src` by default). */
  srcDir?: string
  /** Fyrqo's work folder (`workDir` in the config), absolute. Default `<root>/.fyrqo`. */
  workDir?: string
  /** URL prefix of the files the build wrote (`assetsPrefix` in the config). Default `/_fyrqo/`. */
  assetsPrefix?: string
  /** `images`: the runtime loader and what it may ask for. */
  images?: { loader: string; widths: number[]; quality: number; remote: string[] }
  log: (message: string) => void
}

/** A remote image pattern (`https://cms.example.com/uploads/**`) split into its parts. */
export function remotePattern(pattern: string): {
  protocol: string
  hostname: string
  pathname: string
} {
  const m = /^(https?):\/\/([^/]+)(\/.*)?$/.exec(pattern)
  if (!m) throw new Error(`[fyrqo] images.remote: "${pattern}" is not an http(s) URL pattern`)
  return { protocol: m[1] as string, hostname: m[2] as string, pathname: m[3] ?? '/**' }
}

/** A remote image pattern as a regular expression (`*`: within a segment, `**`: anything). */
export function remoteRegex(pattern: string): string {
  const literal = (part: string): string => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  const segment = (part: string): string => part.split('*').map(literal).join('[^/]*')
  return `^${pattern.split('**').map(segment).join('.*')}$`
}

/** Writes a wrapper entry and bundles it with the server build into one file. */
/** Files `rust:` imports load next to the server bundle (see `fyrqo/src/crates.ts`). */
const RUST_FILES = ['fyrqo-addon.wasm', 'fyrqo-addon.node']

/** Bundles an adapter's entry (`code`, where `__SERVER_ENTRY__` is the server bundle) into `outdir` for a platform. */
export async function bundle(
  ctx: AdapterContext,
  code: string,
  outdir: string,
  naming: string,
  target: 'node' | 'browser' | 'bun',
  /** More imports to leave to the platform (`cloudflare:*` on Workers). */
  external: string[] = [],
): Promise<void> {
  const entry = join(ctx.outDir, `.adapter-entry-${naming.replace(/\W/g, '_')}.js`)
  await Bun.write(entry, code.replaceAll('__SERVER_ENTRY__', JSON.stringify(ctx.serverEntry)))
  try {
    // Throws (with the build logs) when bundling fails.
    await Bun.build({
      entrypoints: [entry],
      outdir,
      naming,
      target,
      format: 'esm',
      minify: true,
      // `rust:` imports: the Wasm module / Node-API addon stays a file next to the bundle.
      external: ['*.wasm', '*.node', ...external],
    })
    for (const f of RUST_FILES) {
      const from = join(dirname(ctx.serverEntry), f)
      if (existsSync(from)) copyFileSync(from, join(outdir, f))
    }
  } finally {
    await Bun.file(entry).delete()
  }
}

/** What the `_headers` file is made of. */
export interface HeadersContext {
  /** The build's rules: `security` (with the CSP hashes) and `headers` from the config. Default: the default security headers. */
  headers?: readonly HeaderRule[]
  /** Files cached for good: their URL prefix (`assetsPrefix`, unless `server.static` names another) and `Cache-Control`. */
  immutable?: { prefix: string; cacheControl: string }
}

/** Could one path match both rules? */
function overlap(a: string, b: string): boolean {
  if (!a.endsWith('*')) return pathMatches(b, a)
  if (!b.endsWith('*')) return pathMatches(a, b)
  const x = a.slice(0, -1)
  const y = b.slice(0, -1)
  return x.startsWith(y) || y.startsWith(x)
}

/** The rules for files a host serves itself: long-lived caching for hashed build files, then the build's. */
function staticRules(ctx: HeadersContext): HeaderRule[] {
  return [
    {
      path: `${ctx.immutable?.prefix ?? ASSETS_PREFIX}*`,
      set: { 'Cache-Control': ctx.immutable?.cacheControl ?? CACHE_IMMUTABLE },
    },
    ...(ctx.headers ?? [securityRule(undefined, 'production', [])]),
  ]
}

/**
 * The same rules as Vercel routes (Build Output API): one `{ src, headers, continue }` per rule
 * that sets something, in order, so a later rule wins. Vercel routes can't take a header away, so
 * `remove` has no equivalent here.
 */
export function headerRoutes(
  ctx: HeadersContext = {},
): { src: string; headers: Record<string, string>; continue: true }[] {
  const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return staticRules(ctx)
    .filter((rule) => Object.keys(rule.set ?? {}).length > 0)
    .map((rule) => ({
      src: rule.path.endsWith('*')
        ? `^${literal(rule.path.slice(0, -1))}.*$`
        : `^${literal(rule.path)}$`,
      headers: { ...rule.set },
      continue: true,
    }))
}

/**
 * The `_headers` file Cloudflare (Pages, Workers assets) and Netlify read: long-lived caching for hashed build files,
 * then the build's rules. Hosts join the values of a header two rules set, so a rule takes a header back (`! Name`)
 * before setting it when an earlier rule could have set it too: the last rule wins, as on the servers.
 */
export function headersFile(ctx: HeadersContext = {}): string {
  const rules = staticRules(ctx)
  const lines: string[] = []
  rules.forEach((rule, i) => {
    const before = rules.slice(0, i).filter((r) => overlap(r.path, rule.path))
    const setBefore = (name: string): boolean =>
      before.some((r) =>
        Object.keys(r.set ?? {}).some((n) => n.toLowerCase() === name.toLowerCase()),
      )
    const body: string[] = []
    for (const [name, value] of Object.entries(rule.set ?? {})) {
      if (setBefore(name)) body.push(`  ! ${name}`)
      body.push(`  ${name}: ${value}`)
    }
    for (const name of rule.remove ?? []) body.push(`  ! ${name}`)
    if (body.length > 0) lines.push(rule.path, ...body)
  })
  return `${lines.join('\n')}\n`
}

/**
 * Writes `_headers` to `out`, keeping the rules of an app's own `_headers` (copied there from its
 * public dir): ours first, theirs after, so theirs can take back (`!`) and set what ours set.
 */
export function writeHeaders(out: string, ctx: HeadersContext = {}): void {
  const file = join(out, '_headers')
  const own = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const ours = headersFile(ctx)
  // Built again into the same folder: the file already starts with our rules.
  const kept = own.startsWith(ours) ? own.slice(ours.length) : own && `\n${own}`
  writeFileSync(file, ours + kept)
}

/**
 * Path rules for static files in `dir`, e.g. `/favicon.svg`, `/images/*`, plus prerendered
 * pages by their URL (`/about`, not `/about.html`).
 */
export function staticPathRules(
  dir: string,
  limit = 90,
  prerendered: string[] = [],
  assetsPrefix = ASSETS_PREFIX,
): string[] {
  const pages = new Set(prerendered)
  const rules = [`${assetsPrefix}*`, ...prerendered]
  const walk = (folder: string, prefix: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue
      const url = `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        // A folder holding prerendered pages also holds URLs the server renders: list its
        // files one by one instead of handing the whole folder to the CDN.
        if (prerendered.some((p) => p.startsWith(`${url}/`))) walk(join(folder, entry.name), url)
        else rules.push(`${url}/*`)
      } else if (
        !(entry.name.endsWith('.html') && pages.has(url === '/index.html' ? '/' : url.slice(0, -5)))
      ) {
        rules.push(url)
      }
    }
  }
  walk(dir, '')
  return [...new Set(rules)].slice(0, limit)
}

/** A page or file for a native render: the URL, and the file it is written to (under `out`). */
export interface NativeRenderJob {
  /** Root-relative, or absolute (`i18n` with `domain` routing: the locale's host). */
  path: string
  file: string
  page: boolean
  /** Any status is fine (the 404 page). */
  anyStatus?: boolean
  /** Request headers (`i18n` with `none` routing: the locale's cookie or `Accept-Language`). */
  headers?: Record<string, string>
}

/** Renders jobs with the app's native binary (`app render <dir>`, the jobs as JSON on stdin). */
export async function renderNative(
  binary: string,
  outDir: string,
  out: string,
  jobs: readonly NativeRenderJob[],
): Promise<void> {
  const proc = Bun.spawn([binary, 'render', out], {
    env: { ...process.env, FYRQO_DIST: outDir },
    // Bytes, not a `Blob`: a DOM shim in the same process (tests) may have replaced `Blob`.
    stdin: new TextEncoder().encode(
      JSON.stringify(jobs.map(({ anyStatus, ...j }) => ({ ...j, any_status: !!anyStatus }))),
    ),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`Rust render failed (exit ${code}):\n${err}`)
}

/** A file a build writes, and the input it comes from: a route, an extra path, the 404 page. */
export interface OutputFile {
  file: string
  owner: string
}

/**
 * Fails when two inputs would write the same file (`/` and `/index` both write `index.html`), or
 * one would overwrite a file already in `dir` (from `public/`), naming every clash in one message
 * before anything is written.
 */
export function checkOutputFiles(files: readonly OutputFile[], dir?: string): void {
  const owners = new Map<string, Set<string>>()
  for (const { file, owner } of files) {
    let set = owners.get(file)
    if (!set) {
      set = new Set(dir && existsSync(join(dir, file)) ? [`public/${file}`] : [])
      owners.set(file, set)
    }
    set.add(owner)
  }
  const clashes = [...owners].filter(([, o]) => o.size > 1)
  if (clashes.length === 0) return
  throw new Error(
    `These would write the same file, so all but one would be lost:\n${clashes
      .map(([file, o]) => `  ${file}: ${[...o].join(', ')}`)
      .join('\n')}\nRename a route (or the file in public/) so each URL has a file of its own.`,
  )
}
