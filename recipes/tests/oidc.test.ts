import { expect, test } from 'bun:test'
import { createContext } from 'fyrqo/test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import * as oidc from 'openid-client'
import { login } from '../src/auth/oidc.ts'
import { migration } from '../src/auth/session.ts'

const issuer = 'https://id.example'
const app = 'demo'
const redirect = 'https://app.example/callback'

test('code and PKCE, signed ID token, callback identity, nonce, expiry and single use', async () => {
  const ctx = createContext({
    url: redirect,
    session: { step: { user: 'b', timestamp: Date.now() } },
  })
  await ctx.db.run(migration)
  const config = new oidc.Configuration(
    {
      issuer,
      authorization_endpoint: `${issuer}/start`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/keys`,
    },
    app,
    { id_token_signed_response_alg: 'ES256' },
    oidc.None(),
  )
  const pair = await generateKeyPair('ES256')
  const keys = [{ ...(await exportJWK(pair.publicKey)), kid: 'first' }]
  let nonce = ''
  let challenge = ''
  let exchanges = 0
  config[oidc.customFetch] = async (url, options) => {
    if (url === `${issuer}/keys`) return Response.json({ keys })
    if (url !== `${issuer}/token`) throw new Error('Unexpected request')
    exchanges++
    const data = new URLSearchParams(String(options.body))
    const verifier = data.get('code_verifier') ?? ''
    if (
      (await oidc.calculatePKCECodeChallenge(verifier)) !== challenge ||
      data.get('code') !== 'granted' ||
      data.get('redirect_uri') !== redirect
    )
      return Response.json({ error: 'invalid_grant' }, { status: 400 })
    const token = await new SignJWT({ nonce })
      .setProtectedHeader({ alg: 'ES256', kid: 'first' })
      .setSubject('a')
      .setIssuer(issuer)
      .setAudience(app)
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(pair.privateKey)
    return Response.json({ access_token: 'opaque', token_type: 'Bearer', id_token: token })
  }
  const provider = login(config, redirect)
  const begin = async () => {
    const { searchParams: params } = await provider.start(ctx)
    expect(params.get('code_challenge_method')).toBe('S256')
    challenge = params.get('code_challenge') ?? ''
    nonce = params.get('nonce') ?? ''
    ctx.url.searchParams.set('code', 'granted')
    ctx.url.searchParams.set('state', params.get('state') ?? '')
    return ctx.session.get('login')
  }
  const session = ctx.session.id
  await begin()
  ctx.url.searchParams.set('state', 'other')
  expect(await provider.finish(ctx)).toBe(false)
  await begin()
  ctx.url.hostname = 'other.example'
  expect(await provider.finish(ctx)).toBe(false)
  ctx.url.hostname = 'app.example'
  const stale = await begin()
  if (!stale) throw new Error('Flow missing')
  ctx.session.set('login', { ...stale, expires: Date.now() - 1 })
  expect(await provider.finish(ctx)).toBe(false)
  expect(exchanges).toBe(0)
  await begin()
  nonce = 'wrong'
  expect(await provider.finish(ctx)).toBe(false)
  expect(ctx.session.has('user')).toBe(false)
  const used = await begin()
  if (!used) throw new Error('Flow missing')
  expect(await provider.finish(ctx)).toBe(true)
  expect(ctx.session.id).not.toBe(session)
  expect(ctx.session.get('user')).toBe(JSON.stringify([issuer, 'a']))
  expect(ctx.session.has('step')).toBe(false)
  ctx.session.set('login', used)
  expect(await provider.finish(ctx)).toBe(false)
  expect(exchanges).toBe(2)
})
