import type { RequestContext } from 'fyrqo/server'

declare module 'fyrqo/router' {
  interface SessionData {
    user: string
    step: { user: string; timestamp: number }
    login: { state: string; nonce: string; verifier: string; expires: number }
    assertion: { challenge: string; expires: number }
  }
}

// Apply once as a migration. Store this table in a shared database across workers.
export const migration = `CREATE TABLE IF NOT EXISTS used_proofs (
  kind TEXT NOT NULL, subject TEXT NOT NULL, step INTEGER NOT NULL, PRIMARY KEY(kind, subject)
)`

/** A single conditional write also rejects concurrent requests carrying the same old session. */
export async function consume(
  ctx: RequestContext,
  kind: 'oidc' | 'passkey' | 'totp',
  subject: string,
  step: number,
) {
  const result = await ctx.db.run(
    `INSERT INTO used_proofs(kind, subject, step) VALUES (?, ?, ?)
     ON CONFLICT(kind, subject) DO UPDATE SET step = excluded.step
     WHERE excluded.kind = 'totp' AND used_proofs.step < excluded.step`,
    [kind, subject, step],
  )
  return result.changes === 1
}

/** Start clean so a new account never inherits another account's roles or step-up. */
export async function signIn(ctx: RequestContext, user: string) {
  ctx.session.destroy()
  await ctx.session.regenerate()
  ctx.session.set('user', user)
}
