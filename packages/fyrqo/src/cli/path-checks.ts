/** A warning for hooks that compare the request's path in an app where one page or endpoint has several addresses. */
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { type Comparison, type HasOthers, pathChecks } from '#compiler'
import { isVersion, versionedPath } from '#config/api'
import type { VersionRule } from '#spec'
import { hooksModule } from './app-types.ts'
import { referencePages } from './builtins.ts'
import type { ResolvedConfig, ResolvedI18n } from './config.ts'
import { importClosure } from './fresh.ts'

const PROTECT =
  'Protect a section with a `guard` in its +layout, or compare `ctx.route.id` in a `before` hook.'
const SEE = 'See https://www.fyrqo.com/docs/middleware#protect-a-section'

/** Whether one page answers at more than one path: with a locale prefix, or translated. */
const severalPaths = (i18n: ResolvedI18n): boolean =>
  i18n.routing === 'prefix' ||
  (i18n.locales.length > 1 && (i18n.translatePaths || i18n.routing === 'prefix-except-source'))

/** What stands for each app, by its project: a dev server builds after every edit, and says a thing once. */
const said = new Map<string, Map<string, string | undefined>>()

/** `warning`, when it is news for the project of `config`. `about`: what it is about. */
function news(config: ResolvedConfig, about: string, warning: string | undefined) {
  // The services of a project build in one process, each with hooks of its own or with the project's.
  const apps = said.get(config.root) ?? new Map<string, string | undefined>()
  const isNews = ![...apps.values()].includes(warning)
  said.set(config.root, apps.set(`${about} ${config.workDir}`, warning))
  return isNews ? warning : undefined
}

/** What to say about `src/hooks.ts` and the app's files it imports in an app with languages, when it is news. */
export const pathCheckWarning = (config: ResolvedConfig, i18n: ResolvedI18n): string | undefined =>
  news(config, 'pages', severalPaths(i18n) ? aboutPages(config) : undefined)

/** Where the hooks compare the path, as the start of a sentence. */
function comparisons({ hooksFile, root }: ResolvedConfig, hasOthers: HasOthers) {
  const hooks = hooksModule(hooksFile)
  if (!hooks) return undefined
  const files = importClosure(hooks, root).filter((file) => /\.[cm]?[jt]sx?$/.test(file))
  const sources = files.map((file) => ({ file, source: readFileSync(file, 'utf8') }))
  const places = pathChecks(sources, hasOthers).map(
    ({ file, line }) => `${relative(root, file)}:${line}`,
  )
  if (!places.length) return undefined
  return `${places.join(', ')} ${places.length > 1 ? 'compare' : 'compares'} \`url.pathname\`.`
}

function aboutPages(config: ResolvedConfig): string | undefined {
  const reference = referencePages(config.api)
  const where = comparisons(config, onlyAddresses(reference))
  if (!where) return undefined
  const exception = reference.length
    ? ' No guard and no `before` hook runs for the OpenAPI document and the reference page: compare their address in `handle`.'
    : ''
  return `${where} Here one page has several addresses, and those with a locale prefix or a translated path pass such a check. ${PROTECT}${exception} ${SEE}`
}

/** A page has more addresses than the one compared, unless that is one of `alone` (the API reference). */
export const onlyAddresses =
  (alone: readonly string[]): HasOthers =>
  (text, how) =>
    how === 'pattern' || !alone.includes(text.replace(/(?<=.)\/+$/, ''))

/** An endpoint in a version's folder: its own address, and the one that a request with the version's header may use. */
interface Versioned {
  own: string
  short: string
  version: string
}

/** The endpoints among `patterns` that answer at a second address, by the rule that `api.version` makes. */
function versionedEndpoints(rule: VersionRule, patterns: readonly string[]): Versioned[] {
  const [before = '', after = ''] = rule.segment.split('{version}')
  const start = `${rule.prefix}/${before}`
  return patterns.flatMap((own) => {
    if (!own.startsWith(start)) return []
    const [segment = ''] = own.slice(rule.prefix.length + 1).split('/')
    const version = segment.slice(before.length, segment.length - after.length)
    if (!segment.endsWith(after) || !isVersion(version)) return []
    const short = `${rule.prefix}${own.slice(rule.prefix.length + 1 + segment.length)}` || '/'
    return versionedPath(rule, short === '/' ? '' : short, version) === own
      ? [{ own, short, version }]
      : []
  })
}

/** Whether the endpoint at `pattern` can have a path that passes the comparison. */
function passes(pattern: string, text: string, how: Exclude<Comparison, 'constant'>) {
  const [fixed = ''] = pattern.split('[')
  const open = fixed !== pattern
  switch (how) {
    case 'whole':
      return pattern === text || (open && text.startsWith(fixed))
    case 'start':
      return fixed.startsWith(text) || (open && text.startsWith(fixed))
    case 'part':
      return fixed.includes(text)
    case 'pattern':
      return expression(text).test(fixed)
  }
}

/** The expression with this source, in any case: its flags are not known here, and some sources are valid with one only. */
function expression(source: string): RegExp {
  for (const flags of ['iu', 'iv'])
    try {
      return new RegExp(source, flags)
    } catch {
      // It has other flags.
    }
  return new RegExp(source, 'i')
}

/** What a comparison with a constant may be. */
const NAMED = ['whole', 'start', 'part'] as const

/** Whether only one of the two addresses passes: `/admin` of `/v1/admin` and `/admin`, and `/v1` of them. */
function differs(endpoint: Versioned, given: string, how: Comparison): boolean {
  if (how === 'constant') return NAMED.some((use) => differs(endpoint, given, use))
  const { own, short } = endpoint
  // `GET /admin`: the method is alike for both.
  const text = given.includes(' /') ? given.slice(given.indexOf(' /') + 1) : given
  // One part of the path (`path.split('/')[1] === 'admin'`): it is at another place in the other address.
  if (how === 'whole' && !text.includes('/')) return own.split('/').includes(text)
  const asked = how === 'part' || how === 'pattern' || text.startsWith('/') ? text : `/${text}`
  return passes(own, asked, how) !== passes(short, asked, how)
}

/** The same warning where `api.version` gives the endpoints at `patterns` a second address, when it is news. */
export function versionCheckWarning(
  config: ResolvedConfig,
  patterns: readonly string[],
): string | undefined {
  const { i18n } = config
  const rule = config.api.enforced?.version
  // In an app with languages the other warning names every comparison already.
  const endpoints =
    rule && !(i18n && severalPaths(i18n)) ? versionedEndpoints(rule, patterns) : undefined
  const first = endpoints?.[0]
  if (!rule || !endpoints || !first) return news(config, 'versions', undefined)
  let example: Versioned | undefined
  const where = comparisons(config, (text, how) => {
    const found = endpoints.find((e) => differs(e, text, how))
    example ??= found
    return found !== undefined
  })
  const { own, short, version } = example ?? first
  const none = rule.default === version ? ', or with none' : ''
  return news(
    config,
    'versions',
    where &&
      `${where} Here an endpoint has two addresses: \`${own}\` also answers at \`${short}\` to a request with the header \`${rule.header}: ${version}\`${none}, and such a check sees the one that was asked for. ${PROTECT} ${SEE}`,
  )
}
