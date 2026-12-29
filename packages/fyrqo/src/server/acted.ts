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
  if (typeof error !== 'string') return { value: form }
  throw typeof status === 'number' ? new HttpError(status, error) : new Error(error)
}
