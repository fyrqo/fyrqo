import { expect, test } from 'bun:test'
import { createContext } from 'fyrqo/test'
import { base64url, generateKeyPair, SignJWT } from 'jose'
import { apiKey, bearer } from '../src/auth/api.ts'
import { fromGateway } from '../src/auth/gateway.ts'

test('API keys are sent only in the header, looked up by digest and revocable', async () => {
  const value = base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  const records = new Map([[base64url.encode(new Uint8Array(digest)), 'user']])
  const lookup = async (key: string) => records.get(key)
  const ok = createContext({ headers: { 'x-api-key': value } })
  expect(await apiKey(createContext({ url: `/?key=${value}` }), lookup)).toBeUndefined()
  expect(await apiKey(ok, lookup)).toBe('user')
  records.clear()
  expect(await apiKey(ok, lookup)).toBeUndefined()
})

test('bearer verification binds the issuer, key, token type, audience, expiry and exact scope', async () => {
  const { publicKey, privateKey } = await generateKeyPair('ES256')
  const policy = { key: publicKey, issuer: 'https://id.example', audience: 'api', scope: 'read' }
  async function signed(typ: string, expiry: string) {
    const token = await new SignJWT({ scope: 'list read', client_id: 'demo' })
      .setProtectedHeader({ alg: 'ES256', typ })
      .setIssuer(policy.issuer)
      .setSubject('user')
      .setAudience('api')
      .setIssuedAt()
      .setExpirationTime(expiry)
      .setJti(crypto.randomUUID())
      .sign(privateKey)
    return createContext({ headers: { authorization: `Bearer ${token}` } })
  }
  const ok = await signed('at+jwt', '5m')
  expect(await bearer(ok, policy)).toBe('user')
  for (const mismatch of [
    { key: (await generateKeyPair('ES256')).publicKey },
    { issuer: 'https://other.example' },
    { audience: 'other' },
    { scope: 'rea' },
  ])
    expect(await bearer(ok, { ...policy, ...mismatch })).toBeUndefined()
  expect(await bearer(await signed('JWT', '5m'), policy)).toBeUndefined()
  expect(await bearer(await signed('at+jwt', '-1s'), policy)).toBeUndefined()
})

test('SAML and mutual TLS gateway identities require the verified gateway connection', () => {
  const peer = {
    fingerprint256: '12:34',
    notAfter: new Date(Date.now() + 60_000).toISOString(),
    sans: [],
    subject: 'CN=edge',
  }
  const pins = new Set([peer.fingerprint256])
  for (const method of ['saml', 'mtls'] as const) {
    const headers = { [`x-verified-${method}`]: 'acct_a' }
    const platform = { tls: { peer } }
    expect(fromGateway(createContext({ headers }), pins, method)).toBeUndefined()
    const ctx = createContext({ headers, platform })
    expect(fromGateway(ctx, pins, method)).toBe('acct_a')
    expect(fromGateway(ctx, new Set(), method)).toBeUndefined()
    expect(
      fromGateway(
        createContext({
          platform,
          headers: {
            'x-verified-saml': 'acct_a',
            'x-verified-mtls': 'acct_b',
          },
        }),
        pins,
        method,
      ),
    ).toBeUndefined()
  }
  peer.notAfter = new Date(0).toISOString()
  expect(
    fromGateway(
      createContext({
        headers: { 'x-verified-mtls': 'acct_a' },
        platform: { tls: { peer } },
      }),
      pins,
      'mtls',
    ),
  ).toBeUndefined()
})
