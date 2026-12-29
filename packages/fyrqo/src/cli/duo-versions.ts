/** `api.version` in a server in Duoryn: which endpoints also answer at the address without their version. */
import { text } from '#compiler/duoryn'
import { routeKept } from '#config/paths'
import type { VersionRule } from '#spec'
import { versionedEndpoints } from './path-checks.ts'

/** The rule, and the patterns of the endpoints that the program may answer by it. */
export interface Versions {
  readonly rule: VersionRule
  readonly own: ReadonlySet<string>
}

/**
 * What the config says by path (`paths`) holds for a request when it names either address. So an endpoint is the
 * program's here when nothing holds for the short one that does not hold for its own.
 */
export function versionsOf(
  rule: VersionRule,
  /** The patterns of the endpoints that the program has. */
  endpoints: readonly string[],
  paths: readonly string[],
): Versions {
  const own = versionedEndpoints(rule, endpoints).flatMap((one) => {
    if (!('own' in one)) return []
    const more = paths.some(
      (path) =>
        routeKept({ include: [path] }, one.short) && !routeKept({ include: [path] }, one.own),
    )
    return more ? [] : [one.own]
  })
  return { rule, own: new Set(own) }
}

/** What the program has of the rule. `sorted`: the patterns of all routes, by their numbers. */
export function versionsCode({ rule, own }: Versions, sorted: readonly string[]): string {
  const [before = '', after = ''] = rule.segment.split('{version}')
  const known = sorted.flatMap((pattern, i) => (own.has(pattern) ? [`${i} { true }`] : []))
  return `private const VERSIONS: Versions = Versions { header: ${text(rule.header)}, prefix: ${text(rule.prefix)}, before: ${text(before)}, after: ${text(after)}, other: ${text(rule.default ?? '')} }
/// Whether this program answers a request that names the version of the route in its header.
private fn isVersioned(route: Int) -> Bool { return match route { ${known.join(' ')} else { false } } }
`
}

/**
 * Looks for the endpoint of the version that the request names. `spoken`: the app has languages, which only the JavaScript knows of an address with a
 * version.
 */
export const versionRoute = (
  spoken: boolean,
): string => `    let version = versionedPath(VERSIONS, webPath(sent))
    if version != "" {
${spoken ? '        return inTurn(request, "")\n    }\n' : VERSIONED}`

const VERSIONED = `        if withoutSlash(version).isSome() { return inTurn(request, "") }
        match matchPath(ROUTES, version) {
            Err(_reason) { return inTurn(request, "") }
            Ok(found) {
                match found {
                    None { }
                    Some(at) { return if isVersioned(at.route) { routed(at.route, askedFor(webPath(sent), request.method, NAMES[at.route], at.params), request) } else { inTurn(request, "") } }
                }
            }
        }
    }
`
