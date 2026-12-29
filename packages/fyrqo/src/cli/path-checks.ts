/** A warning for hooks that compare the request's path in an app where one page or endpoint has several addresses. */
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { type Compared, type Comparison, type HasOthers, pathChecks } from '#compiler'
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

/** The same for each version of a `[version]` folder. */
interface AnyVersion {
  /** The endpoint in the folder of `version`. */
  at: (version: string) => Versioned
  /** The versions that its addresses in the hooks may name, from texts like `/v1/admin`. */
  named: (texts: readonly Compared[]) => string[]
}

/** The endpoints among `patterns` that answer at a second address, by the rule that `api.version` makes. */
export function versionedEndpoints(
  rule: VersionRule,
  patterns: readonly string[],
): (Versioned | AnyVersion)[] {
  const [before = '', after = ''] = rule.segment.split('{version}')
  const top = `${rule.prefix}/`
  return patterns.flatMap((own): (Versioned | AnyVersion)[] => {
    if (!own.startsWith(top)) return []
    const [segment = ''] = own.slice(top.length).split('/')
    if (/^\[\w+\]$/.test(segment)) {
      const rest = own.slice(top.length + segment.length)
      const at = (version: string): Versioned => ({
        own: `${top}${before}${version}${after}${rest}`,
        short: `${rule.prefix}${rest}` || '/',
        version,
      })
      const named = (texts: readonly Compared[]): string[] =>
        texts.flatMap(({ text, how }) => {
          const path = pathIn(text)
          const [name = '', next] = path.startsWith(top) ? path.slice(top.length).split('/') : []
          if (how === 'pattern' || !next) return []
          const version = name.slice(before.length, name.length - after.length)
          return isVersion(version) && name === `${before}${version}${after}` ? [version] : []
        })
      return [{ at, named }]
    }
    if (!segment.startsWith(before)) return []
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

/** Versions of a `[version]` folder when nothing names one. */
const USUAL = ['1', 'v1', '2026-01-01']

/** What a comparison with a constant may be. */
const NAMED = ['whole', 'start', 'part'] as const

/** The path of `GET /admin`: the method is alike for both addresses. */
const pathIn = (text: string): string =>
  text.includes(' /') ? text.slice(text.indexOf(' /') + 1) : text

/** Which of the two addresses pass a comparison. */
function passing(
  { own, short }: Versioned,
  given: string,
  how: Exclude<Comparison, 'constant'>,
): { own: boolean; short: boolean } {
  const text = pathIn(given)
  // One part of the path (`path.split('/')[1] === 'admin'`): it is at another place in the other address.
  if (how === 'whole' && !text.includes('/'))
    return { own: own.split('/').includes(text), short: false }
  const asked = how === 'part' || how === 'pattern' || text.startsWith('/') ? text : `/${text}`
  return { own: passes(own, asked, how), short: passes(short, asked, how) }
}

/**
 * Whether only one of the two addresses passes: `/admin` of `/v1/admin` and `/admin`, and `/v1` of them. Not when a
 * comparison `beside` it lets the other one pass.
 */
function differs(
  endpoint: Versioned,
  { text, how }: Compared,
  beside: readonly Compared[],
): boolean {
  if (how === 'constant')
    return NAMED.some((use) =>
      differs(
        endpoint,
        { text, how: use },
        beside.map((other) => (other.how === how ? { ...other, how: use } : other)),
      ),
    )
  const { own, short } = passing(endpoint, text, how)
  if (own === short) return false
  return !beside.some((other) => {
    const also = other.how === 'constant' ? undefined : passing(endpoint, other.text, other.how)
    return own ? also?.short : also?.own
  })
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
  if (!rule || !endpoints?.length) return news(config, 'versions', undefined)
  /** The addresses of an endpoint. A `[version]` folder has the versions that the hooks name, or else usual ones. */
  const addresses = (e: Versioned | AnyVersion, texts: readonly Compared[]): Versioned[] => {
    if ('own' in e) return [e]
    const versions = new Set([...(rule.default ? [rule.default] : []), ...e.named(texts)])
    if (versions.size) return [...versions].map(e.at)
    const usual = USUAL.map(e.at)
    // An expression for the versions of this app: `/^\/(v\d+\/)?admin/`.
    const [one] = texts
    const covers = (at: Versioned): boolean => {
      const { own, short } = passing(at, one?.text ?? '', 'pattern')
      return own && short
    }
    return one?.how === 'pattern' && usual.some(covers) ? [] : usual
  }
  let example: Versioned | undefined
  const where = comparisons(config, (text, how, beside) => {
    const one = { text, how }
    const found = endpoints
      .flatMap((e) => addresses(e, [one, ...beside]))
      .find((e) => differs(e, one, beside))
    example ??= found
    return found !== undefined
  })
  const first = example ?? endpoints.flatMap((e) => addresses(e, []))[0]
  if (!first) return news(config, 'versions', undefined)
  const { own, short, version } = first
  const none = rule.default === version ? ', or with none' : ''
  return news(
    config,
    'versions',
    where &&
      `${where} Here an endpoint has two addresses: \`${own}\` also answers at \`${short}\` to a request with the header \`${rule.header}: ${version}\`${none}, and such a check sees the one that was asked for. ${PROTECT} ${SEE}`,
  )
}
