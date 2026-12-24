/** `export const rateLimit` and `connections` of a channel, from their literals to the Rust channel. */
import type { RateLimit } from '#router/rules'
import { unwrapTs } from '../ast.ts'
import type { Node } from './emit.ts'
import { PortableError } from './errors.ts'
import type { ModuleScan } from './module.ts'
import { literalOf } from './options.ts'

type Limits = Pick<ModuleScan['options'], 'rateLimit' | 'connections'>

const KEYS: Record<NonNullable<RateLimit['key']>, string> = {
  ip: 'Ip',
  session: 'Session',
  global: 'Global',
}
const isKey = (v: unknown): v is NonNullable<RateLimit['key']> =>
  typeof v === 'string' && Object.hasOwn(KEYS, v)

/** What the export `name` of a channel limits, if it is one of its limits. */
export function channelLimit(
  name: string,
  init: Node | null | undefined,
  file: string,
  source: string,
): Limits {
  const messages = name === 'rateLimit'
  if (!messages && name !== 'connections') return {}
  const e = init ? unwrapTs(init) : undefined
  const fail = (): never => {
    const shape = messages ? "{ limit: 30, window: 10, key: 'ip' }" : "{ limit: 5, key: 'ip' }"
    throw new PortableError(
      `Write \`${name}\` of a channel as a literal, in whole numbers: \`${shape}\`.`,
      file,
      source,
      e?.start ?? 0,
    )
  }
  if (e?.type !== 'ObjectExpression') return fail()
  const out = new Map<string, unknown>()
  const props: Node[] = e.properties
  for (const p of props) {
    if (p.type !== 'Property' || p.computed || p.key.type !== 'Identifier') return fail()
    out.set(p.key.name, literalOf(p.value))
  }
  const whole = (key: string, least: number): number => {
    const v = out.get(key)
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= least ? v : fail()
  }
  const key = out.get('key')
  if (out.has('key') && !isKey(key)) return fail()
  const of = isKey(key) ? { key } : {}
  return messages
    ? { rateLimit: { limit: whole('limit', 0), window: whole('window', 1), ...of } }
    : { connections: { limit: whole('limit', 1), ...of } }
}

/** `.rate_limit(…)` and `.connections(…)` of the `Channel` that the app registers. */
export function limitCalls({ rateLimit, connections }: Limits): string {
  const key = (of: RateLimit['key'] = 'ip'): string => `fyrqo::spec::RateLimitKey::${KEYS[of]}`
  return [
    rateLimit ? `.rate_limit(${rateLimit.limit}, ${rateLimit.window}, ${key(rateLimit.key)})` : '',
    connections ? `.connections(${connections.limit}, ${key(connections.key)})` : '',
  ].join('')
}
