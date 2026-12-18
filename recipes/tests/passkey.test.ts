import { expect, test } from 'bun:test'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import type { AuthenticationResponseJSON } from '@simplewebauthn/server'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import { createContext } from 'fyrqo/test'
import { passkeys } from '../src/auth/passkey.ts'
import { migration } from '../src/auth/session.ts'

const hash = (data: string | Buffer) => createHash('sha256').update(data).digest()
const origin = 'https://login.example'

test('a signed assertion binds the challenge, origin, account, verification flag and counter', async () => {
  const ctx = createContext()
  await ctx.db.run(migration)
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const { x, y } = publicKey.export({ format: 'jwk' })
  if (!x || !y) throw new Error('Missing coordinates')
  const stored = {
    handle: 'YWxpY2U',
    user: 'a',
    credential: {
      id: 'Y3JlZA',
      counter: 3,
      publicKey: isoCBOR.encode(
        new Map<number, number | Uint8Array>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, Buffer.from(x, 'base64url')],
          [-3, Buffer.from(y, 'base64url')],
        ]),
      ),
    },
  }
  const provider = passkeys(origin, {
    find: async () => stored,
    async advance(saved, counter) {
      if (saved !== stored) return false
      stored.credential.counter = counter
      return true
    },
  })
  async function assertion(
    site = origin,
    flags = 5,
    handle = stored.handle,
  ): Promise<AuthenticationResponseJSON> {
    const { challenge } = await provider.start(ctx)
    const data = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: site }))
    const auth = Buffer.concat([hash('login.example'), Buffer.from([flags, 0, 0, 0, 4])])
    const signed = sign('sha256', Buffer.concat([auth, hash(data)]), privateKey)
    return {
      id: stored.credential.id,
      rawId: stored.credential.id,
      clientExtensionResults: {},
      type: 'public-key',
      response: {
        authenticatorData: auth.toString('base64url'),
        clientDataJSON: data.toString('base64url'),
        signature: signed.toString('base64url'),
        userHandle: handle,
      },
    }
  }
  expect(await provider.finish(ctx, await assertion('https://other.example'))).toBe(false)
  expect(await provider.finish(ctx, await assertion(origin, 1))).toBe(false)
  expect(await provider.finish(ctx, await assertion(origin, 5, 'Ym9i'))).toBe(false)
  const stale = await assertion()
  await provider.start(ctx)
  expect(await provider.finish(ctx, stale)).toBe(false)
  expect(ctx.session.has('user')).toBe(false)
  const ok = await assertion()
  expect(await provider.finish(ctx, ok)).toBe(true)
  expect(stored.credential.counter).toBe(4)
  expect(ctx.session.get('user')).toBe('a')
  expect(await provider.finish(ctx, ok)).toBe(false)
  expect(await provider.finish(ctx, await assertion())).toBe(false)
})
