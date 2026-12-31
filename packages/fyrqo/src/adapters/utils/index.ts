import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import type { FileRule } from '#config/headers'
import {
  hostPaths,
  normalizedPath,
  otherSpelling,
  overlap,
  pathRegex,
  type TrailingSlash,
} from '#config/paths'
import { bundleServer } from './bundle.ts'
import { ownBun } from './own-bun.ts'
import { fileRules, staticRules } from './rules.ts'

export interface AdapterContext extends HeadersContext {
  root: string
  outDir: string
  /** Where a file of `outDir` is after the build: for a path that is written down. */
  finalPath?: (path: string) => string
  clientDir: string
  serverEntry: string
  /** Fixed pages without actions or endpoints, before static output is removed from consideration. */
  pagePaths?: readonly string[]
  /** The query parameters that make a cached copy of their own (`revalidate.query`), by the path of a fixed page. */
  pageQueries?: Readonly<Record<string, readonly string[]>>
  /** URL paths prerendered to HTML files in `clientDir` (`/about` → `about.html`). */
  prerendered?: string[]
  /** The app's sources (`src` by default). */
  srcDir?: string
  /** Fyrqo's work folder (`workDir` in the config), absolute. Default `<root>/.fyrqo`. */
  workDir?: string
  /** URL prefix of the files the build wrote (`assetsPrefix` in the config). Default `/_fyrqo/`. */
  assetsPrefix?: string
  /** `app.trailingSlash`, for hosts that serve the static files themselves. Default `never`. */
  trailingSlash?: TrailingSlash
  /** `images`: the runtime loader and what it may ask for. */
  images?: { loader: string; widths: number[]; quality: number; remote: string[] }
  /** With `services`: the one this build is for, and whether the adapter is its own or the project's. */
  service?: { name: string; ownAdapter: boolean }
  /** With `services`: takes a name or folder of the host; stops the build when another service of the run has it. */
  claim?: (what: string, hint: string) => void
  log: (message: string) => void
}

/**
 * The parts of a remote image pattern (`https://cms.example.com/uploads/**`) as regular expressions. `*` stays within a
 * segment of the path, `**` does not. Neither leaves its part of the address.
 *
 * The hosts compare them with a parsed address: small letters in the host, no port that is the protocol's own, and a
 * path with its letters escaped.
 */
function remoteParts(pattern: string) {
  const m = /^(https?):\/\/([^/:]+)(?::(\d+))?(\/.*)?$/.exec(pattern)
  if (!m) throw new Error(`[fyrqo] images.remote: "${pattern}" is not an http(s) URL pattern`)
  const [, protocol = '', host = '', port = '', path = '/**'] = m
  const literal = (text: string): string => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  const expression = (text: string, one: string, all: string): string =>
    text
      .split('**')
      .map((part) => part.split('*').map(literal).join(one))
      .join(all)
  const address = normalizedPath(path.replace(/[^!-~]+/g, encodeURIComponent))
  return {
    protocol,
    hostname: expression(host.toLowerCase(), '[\\w.-]*', '[\\w.-]*'),
    port: port === (protocol === 'https' ? '443' : '80') ? '' : port,
    pathname: expression(address, '[^/?#]*', '[^?#]*'),
  }
}

/**
 * A remote image pattern as Vercel reads it: an anchored expression for the host, and one for the path. The port is
 * always there: Vercel takes every port of a pattern without one.
 */
export function remotePattern(pattern: string): {
  protocol: string
  hostname: string
  port: string
  pathname: string
} {
  const { protocol, hostname, port, pathname } = remoteParts(pattern)
  return { protocol, hostname: `^${hostname}$`, port, pathname: `^${pathname}$` }
}

/** A remote image pattern as Netlify reads it: one anchored expression for the address, with any query. */
export function remoteRegex(pattern: string): string {
  const { protocol, hostname, port, pathname } = remoteParts(pattern)
  return `^${protocol}://${hostname}${port && `:${port}`}${pathname}(?:\\?.*)?$`
}

/**
 * Bundles an adapter's entry (`code`, where `__SERVER_ENTRY__` is the server bundle) into `outdir` for a platform. The
 * packages the build copied next to the server, because a bundle cannot hold them, are put into `outdir` as well.
 */
export async function bundle(
  ctx: AdapterContext,
  code: string,
  outdir: string,
  naming: string,
  target: 'node' | 'browser' | 'bun',
  /** More imports to leave to the platform (`cloudflare:*` on Workers). */
  external: string[] = [],
  /**
   * With `sourcemap` in the config, the source map stays next to the file, linked: for a server that is started from
   * its folder. Default: it goes to `dist/sourcemaps/server/`, since a host gets the whole folder of a function.
   */
  mapBeside = false,
): Promise<void> {
  return bundleServer(ctx, code, outdir, naming, target, external, mapBeside)
}

/** What the `_headers` file is made of. */
export interface HeadersContext {
  /**
   * The build's rules: `security` (with the CSP hashes) and `headers` from the config, also at the addresses of the
   * other languages. With `exact`, a rule names its path alone. Default: the default security headers.
   */
  headers?: readonly FileRule[]
  /** Files cached for good: their URL prefix (`assetsPrefix`, unless `server.static` names another) and `Cache-Control`. */
  immutable?: { prefix: string; cacheControl: string }
}

/**
 * The same rules as Vercel routes (Build Output API): `{ src, headers, continue }` for what each rule sets, in
 * order, so a later rule wins. A Vercel route can't take a header away, so a removal is written into the rules
 * before it: one that sets the header steps aside (a negative lookahead in its `src`) for the paths of a later
 * rule that removes it, and the header is never set there. The first route is always the hashed build files'.
 */
export function headerRoutes(
  ctx: HeadersContext = {},
): { src: string; headers: Record<string, string>; continue: true }[] {
  // A rule's paths as a regex body, without the anchors.
  const pattern = (rule: FileRule): string => pathRegex(rule).slice(1, -1)
  const rules = staticRules(ctx)
  const removes = (rule: FileRule, name: string): boolean =>
    (rule.remove ?? []).some((n) => n.toLowerCase() === name.toLowerCase())
  return rules.flatMap((rule, i) => {
    // What the rule sets, by the later rules that remove it where both match.
    const groups = new Map<string, Record<string, string>>()
    for (const [name, value] of Object.entries(rule.set ?? {})) {
      const removed = rules
        .slice(i + 1)
        .filter((later) => overlap(later, rule) && removes(later, name))
      // A rule's own removal comes after what it sets: nothing to write.
      if (removes(rule, name)) continue
      const except = [...new Set(removed.map((later) => pattern(later)))].join('|')
      groups.set(except, { ...groups.get(except), [name]: value })
    }
    return [...groups].map(([except, headers]) => ({
      src: `^${except && `(?!(?:${except})$)`}${pattern(rule)}$`,
      headers,
      continue: true as const,
    }))
  })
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
    const before = rules.slice(0, i).filter((r) => overlap(r, rule))
    const setBefore = (name: string): boolean =>
      before.some((r) =>
        Object.keys(r.set ?? {}).some((n) => n.toLowerCase() === name.toLowerCase()),
      )
    /** `again`: for the other spelling of the path before, which some hosts take for the same path. */
    const add = (path: string, again: boolean): void => {
      const body: string[] = []
      for (const [name, value] of Object.entries(rule.set ?? {})) {
        if (again || setBefore(name)) body.push(`  ! ${name}`)
        body.push(`  ${name}: ${value}`)
      }
      for (const name of rule.remove ?? []) body.push(`  ! ${name}`)
      if (body.length > 0) lines.push(path, ...body)
    }
    for (const path of hostPaths(rule)) {
      add(path, false)
      const other = otherSpelling(path)
      if (other) add(other, true)
    }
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
 * pages by their URL (`/about`, not `/about.html`). It knows the prerendered pages, not the app's
 * routes: a folder without one is a rule as a whole, also when a route matches a URL inside it.
 */
export function staticPathRules(
  dir: string,
  limit = 90,
  prerendered: string[] = [],
  assetsPrefix = ASSETS_PREFIX,
): string[] {
  const { files } = fileRules(dir, prerendered, assetsPrefix)
  return [...new Set([`${assetsPrefix}*`, ...prerendered, ...files])].slice(0, limit)
}

/** A page or file for a native render: the URL, and the file it is written to (under `out`). */
export interface NativeRenderJob {
  /** Root-relative, or absolute (`i18n` with `domain` routing: the locale's host). */
  path: string
  file: string
  page: boolean
  /** The 404 page: any status is fine, and no route answers. */
  anyStatus?: boolean
  /** Request headers (`i18n` with `none` routing: the locale's cookie or `Accept-Language`). */
  headers?: Record<string, string>
}

/**
 * Renders jobs with the app's native binary (`app render <dir>`, the jobs as JSON on stdin). `answers`: a file for the
 * headers of the endpoints' answers, as JSON by the job's file.
 */
export async function renderNative(
  binary: string,
  outDir: string,
  out: string,
  jobs: readonly NativeRenderJob[],
  answers?: string,
): Promise<void> {
  const proc = Bun.spawn([binary, 'render', out, ...(answers ? [answers] : [])], {
    env: { ...process.env, ...ownBun(), FYRQO_DIST: outDir },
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
