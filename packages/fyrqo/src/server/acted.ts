/**
 * What the action of a page came to when a server of ours in front has run it (`outcomeOf` in `server.duo`). The page
 * behind it is drawn here, as if the action had run in this process.
 */
import { isRecord } from '#config/guards'
import type { RequestContext } from '#router'
import { platformOf } from './context-parts.ts'
import { cookieLine } from './cookies.ts'
import { field } from './platform.ts'
import { HttpError } from './responses.ts'

/** What stands for `NaN` in the JSON of the program (`js_kept` of `helpers.ts`). */
const NOT_A_NUMBER = '\u0006NaN'

/** The data with each `NaN` in it, for which JSON has nothing. */
function asGiven(value: unknown): unknown {
  if (value === NOT_A_NUMBER) return Number.NaN
  if (Array.isArray(value)) return value.map(asGiven)
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([name, of]) => [name, asGiven(of)]))
}

/** The data of the action, or none where it is still to run. What it threw is thrown. */
export async function outcomeBefore(ctx: RequestContext): Promise<{ value: unknown } | undefined> {
  const read = field(platformOf(ctx), 'acted')
  if (typeof read !== 'function') return undefined
  const outcome: unknown = await read()
  if (!isRecord(outcome)) throw new Error('The server in front sent no outcome of the action.')
  for (const line of Array.isArray(outcome.set) ? outcome.set : []) {
    const [name, value]: unknown[] = Array.isArray(line) ? line : []
    if (typeof name !== 'string' || typeof value !== 'string') continue
    ctx.setHeader(name, value)
    if (name === 'set-cookie') cookieLine(ctx.cookies, value)
  }
  const { status, error, form } = outcome
  if (typeof error !== 'string') return { value: asGiven(form) }
  throw typeof status === 'number' ? new HttpError(status, error) : new Error(error)
}
