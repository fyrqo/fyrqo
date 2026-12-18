import type { RequestContext } from 'fyrqo/server'
import { base64url, jwtVerify } from 'jose'

/** Issue 32 random bytes as base64url once. Keep the digest with the owner, scope and revocation state. */
export async function apiKey(
  ctx: RequestContext,
  lookup: (digest: string) => Promise<string | undefined>,
) {
  const key = ctx.request.headers.get('x-api-key')
  if (!key || !/^[A-Za-z0-9_-]{43}$/.test(key)) return undefined
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return lookup(base64url.encode(new Uint8Array(digest)))
}

/** An ES256 access token for one resource server, from one preconfigured issuer. */
export async function bearer(
  ctx: RequestContext,
  policy: { key: CryptoKey; issuer: string; audience: string; scope: string },
) {
  const token = /^Bearer ([\w.-]+)$/i.exec(ctx.request.headers.get('authorization') ?? '')?.[1]
  if (!token) return undefined
  const verified = await jwtVerify(token, policy.key, {
    issuer: policy.issuer,
    audience: policy.audience,
    algorithms: ['ES256'],
    typ: 'at+jwt',
    requiredClaims: ['sub', 'iat', 'exp', 'jti', 'client_id'],
    maxTokenAge: '10m',
  }).catch(() => undefined)
  const claims = verified?.payload
  if (typeof claims?.scope !== 'string' || !claims.scope.split(' ').includes(policy.scope))
    return undefined
  return typeof claims.sub === 'string' && claims.sub.length ? claims.sub : undefined
}
