/** The languages of an app in a server in Duoryn: the settings of `server/locale.duo`, as the build knows them. */
import { ENDPOINT_NEEDS, LANGUAGES, listText, text } from '#compiler/duoryn'
import {
  I18N_CRAWLERS,
  I18N_NEUTRAL_PATHS,
  I18N_REDIRECT_STATUS,
  I18N_UNLOCALIZED,
} from '#config/defaults-i18n'
import { pathExpression, readable } from '#config/paths'
import { linkOptions } from '#i18n/resolve'
import type { I18nOptions, I18nPage } from '#spec'
import { partsOf } from './duo-parts.ts'

/** What `server/locale.duo` reads of the options. */
export type LanguageOptions = Omit<I18nOptions, 'catalogs' | 'script' | 'head' | 'texts'>

const list = (all: readonly string[], none: string): string =>
  all.length ? `[${all.join(', ')}]` : `emptyList<${none}>()`
const texts = (all: readonly string[]): string =>
  all.length ? listText([...all]) : 'emptyList<Text>()'
const map = (all: Readonly<Record<string, string>> = {}): string =>
  `textMap(${texts(Object.keys(all))}, ${texts(Object.values(all))})`
const patternOf = (source: string): string => `pattern(${text(source)})`

/** `/pricing/[id]` as it is written: "" stands where a parameter has its value. */
const written = (pattern: string): string => {
  const parts = pattern.split(/\/\[[^/]+?\]+(?=\/|$)/)
  return texts(
    parts.flatMap((part, i) => (i ? ['', part] : [part])).filter((part, i) => part || i % 2),
  )
}

/** The languages of `o` as a value of `Languages`. */
export function languagesCode(o: LanguageOptions): string {
  const codes = o.locales.map(({ code }) => code)
  const placeOf = (code: string): number => codes.indexOf(code)
  const { neutral } = linkOptions(o)
  const hosts = Object.entries(o.domains ?? {}).filter(([, code]) => codes.includes(code))
  const pageRule = ({ path, locales, index, alternates }: I18nPage): string => {
    const only = (locales ?? []).map(placeOf).filter((at) => at >= 0)
    const fields = [
      `at: ${patternOf(pathExpression(readable(path), true).source)}`,
      `limited: ${locales !== undefined}`,
      `only: ${list(only.sort((a, b) => a - b).map(String), 'Int')}`,
      `index: ${index !== false}`,
      `alternates: ${alternates !== false}`,
    ]
    return `PageRule { ${fields.join(', ')} }`
  }
  const spelled = codes.map((code) => {
    const pairs = o.pathTranslations?.[code]
    const all = pairs && typeof pairs === 'object' ? Object.entries(pairs) : []
    return list(
      all.map(
        ([from, to]) =>
          `Spelling { from: ${partsOf(escaped(from)).parts}, to: ${partsOf(escaped(to)).parts}, source: ${written(from)}, own: ${written(to)} }`,
      ),
      'Spelling',
    )
  })
  const fields = {
    source: String(placeOf(o.source)),
    codes: texts(codes),
    tags: texts(o.locales.map((l) => l.hreflang ?? l.code)),
    regions: texts(o.locales.map((l) => l.og ?? '')),
    routing: text(o.routing),
    hosts: texts(hosts.map(([host]) => host)),
    spoken: list(
      hosts.map(([, code]) => String(placeOf(code))),
      'Int',
    ),
    param: text(o.queryParam),
    apart: texts([...I18N_UNLOCALIZED, ...(o.unlocalized ?? [])]),
    neutral: list(neutral ? [patternOf(neutral)] : [], 'Pattern'),
    opens: list(
      (o.neutralPaths ?? I18N_NEUTRAL_PATHS).map((path) =>
        patternOf(pathExpression(readable(path), true).source),
      ),
      'Pattern',
    ),
    detect: texts(o.detect),
    cookie: text(o.cookie ? o.cookie.name : ''),
    crawlers: texts(o.crawlers ?? I18N_CRAWLERS),
    aliases: map(o.aliases),
    scripts: map(o.scripts),
    crosses: String(o.crossScript === true),
    pages: list((o.pages ?? []).map(pageRule), 'PageRule'),
    spelled: `[${spelled.join(', ')}]`,
    site: text(o.site ?? ''),
  }
  return `Languages { ${Object.entries(fields)
    .map(([name, code]) => `${name}: ${code}`)
    .join(', ')} }`
}

/** The route as the router compares it: letters outside of ASCII are escaped in a request. */
const escaped = (pattern: string): string => pattern.replace(/[^!-~]|[?#]/gu, encodeURIComponent)

/** The status of the redirect to the reader's language. */
export const redirectStatus = (o: LanguageOptions): number =>
  o.redirectStatus ?? I18N_REDIRECT_STATUS

/** The settings of the languages, and what they say of a request. */
export const languageCode = (
  o: LanguageOptions,
  /** Some address has a page and an endpoint. */
  shared: boolean,
): string => `private const ${LANGUAGES}: Languages = ${languagesCode(o)}

/// What the address of a request and its reader say of its language.
private fn spokenAt(path: Text) -> Spoken uses net {
    let search = askedSearch()
    let here = languageNamed(${LANGUAGES}, path, ${o.routing === 'domain' ? 'hostIn(askedSite())' : 'requestHeader("host")'}, search)
    if here.how != "" { return here }
    return languageAsked(${LANGUAGES}, here.path, search, askedCookie(${LANGUAGES}.cookie).getOr(""), requestHeader("accept-language"), requestHeader("user-agent"), ${redirectStatus(o)})
}

/// Whether a page is at this address, and not another one in the language of the reader, which the JavaScript tells.
private fn isHere(spoken: Spoken) -> Bool { return spoken.moved == "" && !spoken.missing${o.neutralPaths || o.persistCountry ? ' && spoken.vary.len == 0' : ''} }

/// The answer in the language of a request.
private fn told(place: Int, sent: Asked, spoken: Spoken, request: Request) -> Response uses ${ENDPOINT_NEEDS} {
    // An endpoint has one address, whatever the reader speaks.
    let leads = spoken.moved != ""${o.routing === 'prefix' ? ' && false' : ' && request.method != "GET" && request.method != "HEAD"'}
    if leads || (isPage(${shared ? 'halfOf(place, request.method)' : 'place'}) && !isHere(spoken)) { return inTurn(request, "") }
    var asked = sent
    asked.lang = spoken.lang
    asked.place = spoken.path
    asked.vary = spoken.vary
    return routed(place, asked, request)
}
`

/** The way from the `path` to a route, in an app with languages. `nowhere`: the program answers where there is none. */
export const spokenRoute = (nowhere: boolean): string => `    let spoken = spokenAt(path)
    let fixed = PLACES.getOr(spoken.path, -1)
    if fixed >= 0 { return told(fixed, askedFor(path, request.method, emptyList<Text>(), emptyList<Option<Text>>()), spoken, request) }
    match matchPath(ROUTES, spoken.path) {
        Err(_reason) { return inTurn(request, "") }
        Ok(found) {
            match found {
                None { return ${nowhere ? 'nowhere(request, path, spoken)' : 'inTurn(request, "")'} }
                Some(at) { return told(at.route, askedFor(path, request.method, NAMES[at.route], at.params), spoken, request) }
            }
        }
    }
`

/** An answer in the language of the request (`redirectTo()` of `server/i18n.ts`). */
export const inLanguage = (answer: string, ofHook = false): string =>
  `inLanguage(${LANGUAGES}, ${answer}, asked, ${ofHook})`
