import type { RequestContext } from 'fyrqo/server'
import type { TOTP } from 'otpauth'
import { consume } from './session.ts'

/** Resolve the enrolled authenticator for this session's user in server storage. */
export async function stepUp(
  ctx: RequestContext,
  token: string,
  enrolled: (user: string) => Promise<TOTP | undefined>,
) {
  const user = ctx.session.get('user')
  if (!user) return false
  const factor = await enrolled(user)
  const timestamp = Date.now()
  if (factor?.validate({ token, timestamp, window: 0 }) !== 0) return false
  const counter = factor.counter({ timestamp })
  if (!(await consume(ctx, 'totp', user, counter))) return false
  await ctx.session.regenerate()
  ctx.session.set('step', { user, timestamp })
  return true
}

export function recentFactor(ctx: RequestContext) {
  const age = ctx.session.authAge()
  const step = ctx.session.get('step')
  if (!step || step.user !== ctx.session.get('user')) return false
  const elapsed = Date.now() - step.timestamp
  return elapsed >= 0 && elapsed < 300_000 && age !== undefined && age >= 0 && age < 300
}
