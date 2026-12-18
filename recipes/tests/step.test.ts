import { expect, test } from 'bun:test'
import { clock, createContext } from 'fyrqo/test'
import { Secret, TOTP } from 'otpauth'
import { migration, signIn } from '../src/auth/session.ts'
import { recentFactor, stepUp } from '../src/auth/step.ts'

test('only a fresh second factor opens the route and another request cannot reuse it', async () => {
  const ctx = createContext()
  await ctx.db.run(migration)
  const factor = new TOTP({ secret: new Secret({ size: 32 }) })
  const lookup = async (user: string) => (user === 'a' ? factor : undefined)
  clock.set('2030-01-01T01:00:00Z')
  try {
    const token = factor.generate()
    expect(await stepUp(ctx, token, lookup)).toBe(false)
    await signIn(ctx, 'a')
    const initial = ctx.session.id
    expect(recentFactor(ctx)).toBe(false)
    expect(await stepUp(ctx, 'invalid', lookup)).toBe(false)
    const results = await Promise.all([stepUp(ctx, token, lookup), stepUp(ctx, token, lookup)])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(ctx.session.id).not.toBe(initial)
    expect(recentFactor(ctx)).toBe(true)
    clock.advance('5m')
    expect(recentFactor(ctx)).toBe(false)
    await ctx.session.regenerate()
    expect(recentFactor(ctx)).toBe(false)
    expect(await stepUp(ctx, factor.generate(), lookup)).toBe(true)
    await signIn(ctx, 'b')
    expect(recentFactor(ctx)).toBe(false)
    expect(await stepUp(ctx, factor.generate(), lookup)).toBe(false)
  } finally {
    clock.restore()
  }
})
