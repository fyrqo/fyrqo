/** Static apps under one address (RFC 0056): the build of one app is put into the build of another. */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { endpointRules } from '#adapters/utils/endpoints'
import { eachPathOnce, headerBlocks } from '#adapters/utils/header-blocks'
import { sayHeaderLimit } from '#adapters/utils/rules'
import { type FileRule, resolveHeaders } from '#config/headers'
import type { ServeOptions } from '#spec'

/** A finished static build. */
export interface BuiltSite {
  name: string
  /** Its folder of files to deploy. */
  dir: string
  /** The files of its `public/`, as they were before the build added to them. */
  client: string
  /** The `serve.json` of the build. */
  serve: string
  /** Files cached for good. */
  immutable: { prefix: string; cacheControl: string }
}

/** What the join wrote into a build, to take it out again before the next one. */
interface Joined {
  /** Files that the build did not have. */
  added: string[]
  /** Files that it changed, as they were. */
  before: Record<string, string>
  /** `serve.json`, as it was. */
  serve: string
}

const HEADERS = '_headers'
const REDIRECTS = '_redirects'
const SITEMAP = 'sitemap.xml'
const NOT_FOUND = '404.html'
const RECORD = 'joined.json'
/** Files that say something of the whole address: the site's own is the one that counts. */
const OF_THE_SITE = new Set(['robots.txt', '.nojekyll'])

const textAt = (file: string): string | undefined =>
  existsSync(file) ? readFileSync(file, 'utf8') : undefined

const filesIn = (dir: string): string[] =>
  [...new Bun.Glob('**/*').scanSync({ cwd: dir, dot: true, onlyFiles: true })]
    .map((file) => file.replaceAll('\\', '/'))
    .sort()

const readServe = (site: BuiltSite): ServeOptions => JSON.parse(readFileSync(site.serve, 'utf8'))

/** The folder that holds every page of an app, as a path (`/admin`): `''` when that is the root. */
export function pagesFolder(files: readonly string[]): string {
  const pages = files.filter((file) => file.endsWith('.html') && file !== NOT_FOUND)
  // `admin.html` and `admin/index.html` are both the page of the folder `admin`.
  const paths = pages.map((file) => file.replace(/(?:^|\/)index\.html$|\.html$/, '').split('/'))
  const [first = []] = paths
  const end = first.findIndex((part, i) => paths.some((path) => path[i] !== part))
  const shared = first.slice(0, end < 0 ? undefined : end).filter(Boolean)
  // One page alone does not say that it is a folder: `/a/b` is the page `b` in `/a`, unless it is that folder's index.
  const [only] = pages
  const alone = pages.length === 1 && !only?.endsWith('index.html') && shared.length > 1
  return (alone ? shared.slice(0, -1) : shared).map((part) => `/${part}`).join('')
}

const inside = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`)

/** The address of a file: a page is asked for without its ending. */
const addressOf = (file: string): string => `/${file.replace(/\.html$/, '')}`

/** A rule's path as it counts for the pages in `folder`, or nothing when it is for other addresses. */
export function narrowed(path: string, folder: string): string | undefined {
  const base = path.replace(/(?:\/\*{0,2})+$/, '')
  if (inside(base, folder)) return path
  return base === '' || folder.startsWith(`${base}/`) ? folder : undefined
}

/**
 * The header rules of an app for its folder of the site. The site's own rules count there too, so the first takes away
 * what the site says and the app does not: two policies would both be in force.
 */
export function folderRules(
  site: readonly FileRule[],
  app: readonly FileRule[],
  folder: string,
): FileRule[] {
  const wide: FileRule[] = []
  const own: FileRule[] = []
  for (const rule of app) {
    const path = narrowed(rule.path, folder)
    if (path === undefined || (rule.exact && path !== rule.path)) continue
    ;(path === folder && !rule.exact ? wide : own).push({ ...rule, path })
  }
  const set = Object.fromEntries(wide.flatMap((rule) => Object.entries(rule.set ?? {})))
  const said = resolveHeaders(wide, folder)
  const there = site.filter((rule) => narrowed(rule.path, folder) !== undefined)
  const names = new Set(there.flatMap((rule) => Object.keys(rule.set ?? {})))
  const remove = [...names].filter((name) => !said.get(name.toLowerCase()))
  // What the site says of the whole folder already needs no second rule.
  const same = there.every((rule) => !rule.exact && narrowed(rule.path, folder) === folder)
  const already = resolveHeaders(there, folder)
  for (const [name, value] of Object.entries(set)) {
    const own = said.get(name.toLowerCase())
    if (!own || (same && already.get(name.toLowerCase()) === value)) delete set[name]
  }
  return [{ path: folder, set, remove }, ...own]
}

/** The rules of a `_headers` file that an app wrote itself, for its folder. */
function ownHeaders(text: string, folder: string): string {
  // A rule is its path and the lines after it.
  const [before = '', ...rules] = text.split(/^(?=\/)/m)
  const own = rules.flatMap((rule) => {
    const [line = '', ...said] = rule.trimEnd().split('\n')
    const path = line.trim()
    // In these files `/` is the home page alone.
    const at = path === '/' ? undefined : narrowed(path, folder)
    if (at === undefined) return []
    return (at === path ? [path] : [at, `${at}/*`]).map((to) => [to, ...said].join('\n'))
  })
  return own.length ? [before.trim(), ...own].filter(Boolean).join('\n') : ''
}

/** The redirects of a `_redirects` file that an app wrote itself, for its folder. */
function ownRedirects(text: string, folder: string): string {
  const own = text.split('\n').flatMap((line) => {
    const [path = '', ...rest] = line.trim().split(/(?=\s)/)
    if (!path.startsWith('/')) return line.startsWith('#') ? [line] : []
    const at = path === '/' ? undefined : narrowed(path, folder)
    return at === undefined ? [] : [(at === path ? path : `${at}/*`) + rest.join('')]
  })
  return own.join('\n')
}

/** The addresses of a second sitemap, in the first. */
function joinedSitemap(site: string, app: string): string {
  // One that the app wrote itself can be an index of others.
  if (!/<\/urlset>\s*$/.test(site) || !app.includes('<url>')) return site
  const urls = app.slice(app.indexOf('<url>'), app.lastIndexOf('</urlset>'))
  const languages = / xmlns:xhtml="[^"]*"/.exec(app)?.[0]
  const head =
    languages && !site.includes(languages) ? site.replace('<urlset', `<urlset${languages}`) : site
  return head.replace(/<\/urlset>\s*$/, () => `${urls}</urlset>\n`)
}

/** Takes the apps of the last join out of a build. A build that is new has none. */
function undo(site: BuiltSite, record: string): void {
  const text = textAt(record)
  if (text === undefined) return
  const { added, before, serve }: Joined = JSON.parse(text)
  for (const file of added) {
    rmSync(join(site.dir, file), { force: true })
    // The folders that are empty now.
    for (let dir = dirname(file); dir !== '.'; dir = dirname(dir))
      try {
        rmdirSync(join(site.dir, dir))
      } catch {
        break
      }
  }
  for (const [file, was] of Object.entries(before)) writeFileSync(join(site.dir, file), was)
  writeFileSync(site.serve, serve)
  rmSync(record)
}

/** Which file of the site each file of the app becomes, or the reason that it can't. */
function plan(site: BuiltSite, app: BuiltSite, folder: string): Map<string, string> {
  const files = new Map<string, string>()
  const taken: string[] = []
  const differs = (from: string, to: string): boolean =>
    existsSync(join(site.dir, to)) &&
    !readFileSync(join(site.dir, to)).equals(readFileSync(join(app.dir, from)))
  for (const file of filesIn(app.dir)) {
    if (file === HEADERS || file === REDIRECTS || OF_THE_SITE.has(file)) continue
    if (file === SITEMAP && existsSync(join(site.dir, SITEMAP))) continue
    // A host takes the 404 page of the nearest folder.
    const to = file === NOT_FOUND ? `${folder.slice(1)}/${NOT_FOUND}` : file
    if (differs(file, to)) taken.push(to)
    else files.set(file, to)
  }
  const pages = filesIn(site.dir).filter(
    (file) => file.endsWith('.html') && inside(addressOf(file), folder),
  )
  const both = [...new Set([...taken, ...pages])].sort()
  if (both.length)
    throw new Error(
      `[fyrqo] services.${app.name} goes into ${site.name} at ${folder}, and ${site.name} has files of its own there, or others by the same name:\n${both.map((file) => `  ${file}`).join('\n')}`,
    )
  return files
}

/** Writes a file of the site anew, and keeps it as it was. */
function change(site: BuiltSite, joined: Joined, file: string, text: (was: string) => string) {
  const at = join(site.dir, file)
  const was = textAt(at)
  if (was === undefined) joined.added.push(file)
  else if (!joined.added.includes(file)) joined.before[file] ??= was
  writeFileSync(at, text(was ?? ''))
}

/** Gives the header rules and redirects of `app` in `site`, for the host and for `fyrqo preview`. */
function joinRules(site: BuiltSite, app: BuiltSite, folder: string, joined: Joined): void {
  const [ours, theirs] = [readServe(site), readServe(app)]
  const rules = ours.static?.headers ?? []
  const typed = theirs.static?.endpoints ?? {}
  const extra = folderRules(rules, theirs.static?.headers ?? [], folder)
  const { immutable } = site
  if (app.immutable.prefix !== immutable.prefix)
    extra.push({
      path: `${app.immutable.prefix}*`,
      set: { 'Cache-Control': app.immutable.cacheControl },
    })
  const made = (headers: readonly FileRule[]) => headerBlocks({ headers, immutable })
  const all = [...rules, ...extra]
  const more = made([...all, ...endpointRules(typed, all)]).slice(made(rules).length)
  const own = ownHeaders(textAt(join(app.client, HEADERS)) ?? '', folder)
  change(site, joined, HEADERS, (was) =>
    eachPathOnce(`${[was.trimEnd(), more.trimEnd(), own].filter(Boolean).join('\n')}\n`),
  )
  const redirects = ownRedirects(textAt(join(app.client, REDIRECTS)) ?? '', folder)
  // Before those of the site: the first that matches is the one that counts.
  if (redirects) change(site, joined, REDIRECTS, (was) => `${redirects}\n${was}`)
  const endpoints = { ...typed, ...ours.static?.endpoints }
  writeFileSync(
    site.serve,
    JSON.stringify({ ...ours, static: { ...ours.static, headers: all, endpoints } }),
  )
}

/** Puts the files of `app` into `site`. */
function add(site: BuiltSite, app: BuiltSite, joined: Joined, log: (m: string) => void): void {
  const folder = pagesFolder(filesIn(app.dir))
  if (!folder)
    throw new Error(
      `[fyrqo] services.${app.name}.into: the pages of ${app.name} need a folder of their own in ${site.name}, and some are at the root. Name the folder in its routes: \`routes: { include: ['/${app.name}'] }\`.`,
    )
  const files = plan(site, app, folder)
  const beside: string[] = []
  for (const [from, to] of files) {
    const target = join(site.dir, to)
    if (existsSync(target)) continue
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(join(app.dir, from), target)
    joined.added.push(to)
    if (!inside(addressOf(to), folder) && !`/${to}`.startsWith(app.immutable.prefix))
      beside.push(to)
  }
  joinRules(site, app, folder, joined)
  const map = textAt(join(app.dir, SITEMAP))
  if (map && !files.has(SITEMAP)) change(site, joined, SITEMAP, (was) => joinedSitemap(was, map))
  log(`${app.name} → ${folder} of ${site.name}: ${files.size} files`)
  if (beside.length) log(`also outside ${folder}: ${beside.join(', ')}`)
}

/** Puts static apps into the build of the site they belong to. What an earlier join put there goes first. */
export function joinSites(
  site: BuiltSite,
  apps: readonly BuiltSite[],
  log: (message: string) => void,
): void {
  const record = join(dirname(site.serve), RECORD)
  undo(site, record)
  if (!apps.length) return
  const joined: Joined = { added: [], before: {}, serve: readFileSync(site.serve, 'utf8') }
  try {
    for (const app of apps) add(site, app, joined, log)
  } finally {
    // Also of a join that stopped half way: the next one starts from the site alone.
    writeFileSync(record, JSON.stringify(joined))
  }
  sayHeaderLimit(site.dir, log)
}
