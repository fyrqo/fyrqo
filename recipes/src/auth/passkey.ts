import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type WebAuthnCredential,
} from '@simplewebauthn/server'
import type { RequestContext } from 'fyrqo/server'
import { consume, signIn } from './session.ts'

interface Stored {
  user: string
  handle: string
  credential: WebAuthnCredential
}

interface Passkeys {
  find(id: string): Promise<Stored | undefined>
  /** Check ownership, revocation and old counter atomically, even for a zero counter. */
  advance(key: Stored, next: number): Promise<boolean>
}

/** Discoverable credentials. Set the relying party from deployment config. */
export function passkeys(origin: string, keys: Passkeys) {
  const site = new URL(origin)
  if (site.protocol !== 'https:' || site.origin !== origin) throw new Error('Expected HTTPS origin')
  const rpID = site.hostname
  return {
    async start(ctx: RequestContext) {
      const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' })
      ctx.session.set('assertion', { challenge: options.challenge, expires: Date.now() + 60_000 })
      return options
    },
    async finish(ctx: RequestContext, response: AuthenticationResponseJSON) {
      const flow = ctx.session.get('assertion')
      ctx.session.delete('assertion')
      if (
        !flow ||
        flow.expires <= Date.now() ||
        !(await consume(ctx, 'passkey', flow.challenge, flow.expires))
      )
        return false
      const key = await keys.find(response.id)
      if (!key || key.credential.id !== response.id || response.response?.userHandle !== key.handle)
        return false
      const result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: flow.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        credential: key.credential,
        requireUserVerification: true,
      }).catch(() => undefined)
      if (!result?.verified || !(await keys.advance(key, result.authenticationInfo.newCounter)))
        return false
      await signIn(ctx, key.user)
      return true
    },
  }
}
