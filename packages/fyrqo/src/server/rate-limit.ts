/**
 * Rate limits (RFC 0018): fixed windows counted in `ctx.kv`, answered with the IETF `RateLimit` header fields
 * (draft-ietf-httpapi-ratelimit-headers). The Rust runtime counts and answers the same (crates/fyrqo/src/rate_limit.rs).
 */
import { RATE_LIMIT_IPV6_PREFIX, RATE_LIMIT_KEY } from '#config/defaults'
import { networkOf } from '#config/ip'
import { pathCovers } from '#config/paths'
import { Expiring, type KvStore, tooSoon } from '#data'

let warnedNoIp = false

/** What this server counted itself, for each store that has no counter of its own, or fails. */
const counted = new WeakMap<KvStore, Expiring<number>>()
/** The stores whose failure is told. */
const told = new WeakSet<KvStore>()

/**
 * Counts one more under `id`. Between the `get` and the `set` of a store without `increment` others count too, and
 * Workers KV takes one write per second to a key. So this server goes by what it counted itself, and such a store only
 * brings what others counted. A store that fails does not fail the request: this server's own count decides.
 */
async function count(kv: KvStore, id: string, ttl: number): Promise<number> {
  const tried = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await work()
    } catch (e) {
      // Workers KV refuses the quick ones as a matter of course.
      if (tooSoon(e)) return undefined
      if (!told.has(kv))
        console.error(
          '[fyrqo] rate limits: ctx.kv failed to count, so this server goes by its own:',
          e,
        )
      told.add(kv)
      return undefined
    }
  }
  const found = await tried<unknown>(() => (kv.increment ? kv.increment(id, { ttl }) : kv.get(id)))
  if (kv.increment && typeof found === 'number') return found
  let own = counted.get(kv)
  if (!own) {
    own = new Expiring()
    counted.set(kv, own)
  }
  // Nothing waits in this step, so each of the requests that come at once gets a count of its own.
  const n = Math.max(Number(found) || 0, own.get(id) ?? 0) + 1
  own.set(id, n, ttl)
  if (!kv.increment) await tried(() => kv.set(id, n, { ttl }))
  return n
}

/** A limit: `limit` requests per `window` seconds, counted per `key`. */
export interface RateLimitRule {
  limit: number
  window: number
  key?: 'ip' | 'session' | 'global'
  /** How many bits of an IPv6 address are one client. */
  ipv6Prefix?: number
}

/** What the limits say about a request: headers for its answer, and whether it is refused. */
export interface RateLimited {
  headers: [string, string][]
  /** Seconds until the window that refused it ends. */
  retryAfter?: number
}

/** A structured-field string: `"…"`, with `"` and `\` escaped. */
const sfString = (s: string): string => `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`

/**
 * The config rules whose path matches `path`, or `versioned`, the path of the version that answers it. Named by their
 * path, so both ways to ask for an endpoint share a count.
 */
export function matchingRules(
  rules: Record<string, RateLimitRule> | undefined,
  path: string,
  versioned?: string,
): [string, RateLimitRule][] {
  return Object.entries(rules ?? {}).filter(([pattern]) => pathCovers(pattern, path, versioned))
}

/**
 * Counts this request against each rule. `who(key)` names the client for a key (an address, a session id), or
 * `undefined` when it isn't known: all such requests share one count.
 */
export async function checkRateLimits(
  rules: readonly [string, RateLimitRule][],
  kv: KvStore,
  who: (key: 'ip' | 'session') => string | undefined,
  nowMs: number,
): Promise<RateLimited> {
  const out: RateLimited = { headers: [] }
  const now = Math.floor(nowMs / 1000)
  for (const [name, rule] of rules) {
    const window = Math.max(1, Math.floor(rule.window))
    const key = rule.key ?? RATE_LIMIT_KEY
    const client = key === 'global' ? '*' : (who(key) ?? '?')
    if (key === 'ip' && client === '?' && !warnedNoIp) {
      warnedNoIp = true
      console.warn(
        '[fyrqo] IP rate limit has no trusted clientAddress. Requests without an address share a counter.',
      )
    }
    const slot = Math.floor(now / window)
    const id = `fyrqo:rate:${name}:${networkOf(client, rule.ipv6Prefix ?? RATE_LIMIT_IPV6_PREFIX)}:${slot}`
    const requests = await count(kv, id, window)
    const reset = (slot + 1) * window - now
    const remaining = Math.max(0, rule.limit - requests)
    out.headers.push(
      ['RateLimit-Policy', `${sfString(name)};q=${rule.limit};w=${window}`],
      ['RateLimit', `${sfString(name)};r=${remaining};t=${reset}`],
    )
    if (requests > rule.limit) out.retryAfter = Math.max(out.retryAfter ?? 0, reset)
  }
  return out
}

/** The 429 for a refused request. */
export function tooManyRequests(limited: RateLimited): Response {
  const headers = new Headers({
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'retry-after': String(limited.retryAfter ?? 1),
  })
  for (const [k, v] of limited.headers) headers.append(k, v)
  return new Response('Too Many Requests', { status: 429, headers })
}

/** The `rateLimit()` plugin's code on the server (RFC 0031 §1): only an app with rate limits bundles it. */
export const rateLimitCode = {
  matching: matchingRules,
  check: checkRateLimits,
  refuse: tooManyRequests,
}
