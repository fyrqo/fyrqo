/**
 * Routes with `revalidate` in a server in Duoryn. The JavaScript beside the program makes their answers and keeps them. The
 * program gives out the fresh ones (`shelf.duo`), so nothing of such a route but the hooks in front of it is compiled.
 */
import { HALF, listText, text } from '#compiler/duoryn'
import { DUORYN_BEHIND, DUORYN_SHELF, DUORYN_SHELVED } from '#config/defaults-duoryn'
import { isRecord } from '#config/guards'
import type { RouteDef } from '#router'
import { buildRules, ENDPOINT_METHODS } from '#router/rules'
import type { AppOptions } from '#server'
import { STATE } from './duo-hooks.ts'

/** A route whose copies the program gives out. */
export interface Kept {
  readonly endpoint: boolean
  /** What of the query names a copy (`revalidate.query`): all of it without this. */
  readonly query: readonly string[] | undefined
  /** The route checks its query. A copy says nothing about what does not name it. */
  readonly checks: boolean
}

/** The file that stands for such a route in the program: its hooks are those around this one. */
export const KEPT_FILE = '+kept.ts'
export const KEPT_CODE = "export const GET = () => new Response('')\n"

/** The folder with the copies. */
const SHELF = 'SHELF'

/** What the app has that lets the program have no copies. */
interface KeptApp {
  readonly options?: AppOptions | undefined
  readonly serverHooks?: { readonly cdn?: unknown } | undefined
}

/** Whether, and how, the program gives out the answers of `route`. */
export function keptBy({ options = {}, serverHooks }: KeptApp, route: RouteDef): Kept | undefined {
  const { page, endpoint } = route
  const leaf = page ?? endpoint
  const { cache, cdn, dev, api, rules } = options
  // Which of the two answers is for the JavaScript to see. In development nothing is kept.
  if (!leaf || (page && endpoint) || dev || page?.ssr === false) return undefined
  // Another store is shared with other servers, or the app's own.
  const store: unknown = cache?.store
  if (store !== undefined && !(isRecord(store) && store.driver === 'memory')) return undefined
  const { revalidate } = buildRules(route, page ? 'page' : 'GET', rules)
  if (!revalidate || (endpoint && api?.version)) return undefined
  if ((cdn || serverHooks?.cdn) && revalidate.tags?.length) return undefined
  const spec: unknown = Reflect.get(Object(endpoint?.GET), 'openapi')
  if (isRecord(spec) && (spec.before || spec.after)) return undefined
  return {
    endpoint: endpoint !== undefined,
    query: revalidate.query,
    checks: leaf.search !== undefined,
  }
}

/** The other methods of a route whose copies the program gives out: the JavaScript has them. */
export const besideKept = ({ page, endpoint }: RouteDef): string[] =>
  page
    ? page.action
      ? ['POST']
      : []
    : ENDPOINT_METHODS.filter((method) => method !== 'GET' && endpoint?.[method] !== undefined)

/** What the functions that give out copies need of the app. */
export interface KeptWith {
  readonly uses: string
  /** Hooks run before the routes. */
  readonly hooks: boolean
  /** The code of the language of a request, in an app with several. */
  readonly language: string | undefined
  /** It counts its answers (`metrics()`). */
  readonly counts: boolean
}

/** The function `name` that gives out the copies of a route. */
export function keptCode(
  name: string,
  { endpoint, query, checks }: Kept,
  { uses, hooks, language, counts }: KeptWith,
): string {
  const half = `return Err(${text(HALF)})`
  const search = query
    ? `match countedQuery(${listText(query)}, ${checks}) { Some(counted) { counted } None { ${half} } }`
    : 'askedSearch()'
  const key = [
    ...(endpoint ? ['"GET "'] : []),
    'askedHost(asked)',
    'asked.path',
    'search',
    ...(language ? ['"#"', language] : []),
  ].join(' + ')
  return `private fn ${name}(asked: Asked, ${hooks ? `${STATE}: Passed, ` : ''}_request: Request) -> Result<Answer> uses ${uses} {
${hooks ? `    if isPersonal(${STATE}.given) { ${half} }\n` : ''}    let search = ${search}
    match keptCopy(${SHELF}, ${key}) {
        Some(copy) {
${counts ? '            if COUNTED[0] != "" { countHit() }\n' : ''}            return Ok(copy)
        }
        None { ${half} }
    }
}`
}

/** The constant with their folder. */
export const shelfCode = `private const ${SHELF}: Text uses env = environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_SHELF}"`
export const SHELF_SHARED = SHELF

/** Before its first request the program says of which routes, by their folders, it gives out copies. */
export const shelvesCode = (routes: readonly string[]): string =>
  `    writeFile(environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_SHELVED}", ${text(routes.join('\n'))}.asBytes())?\n`
