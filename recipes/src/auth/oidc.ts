import type { RequestContext } from 'fyrqo/server'
import * as oidc from 'openid-client'
import { consume, signIn } from './session.ts'

/** Use a trusted issuer configuration and the registered HTTPS callback. */
export function login(config: oidc.Configuration, redirect: string) {
  const target = new URL(redirect)
  if (
    target.protocol !== 'https:' ||
    target.hash ||
    target.search ||
    target.username ||
    target.password
  )
    throw new Error('Use a fixed HTTPS callback without parameters or credentials')
  oidc.enableNonRepudiationChecks(config)
  return {
    async start(ctx: RequestContext) {
      const state = oidc.randomState()
      const nonce = oidc.randomNonce()
      const verifier = oidc.randomPKCECodeVerifier()
      ctx.session.set('login', { state, nonce, verifier, expires: Date.now() + 300_000 })
      return oidc.buildAuthorizationUrl(config, {
        redirect_uri: target.href,
        response_type: 'code',
        scope: 'openid',
        state,
        nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
      })
    },
    async finish(ctx: RequestContext) {
      const flow = ctx.session.get('login')
      const url = ctx.url
      if (
        !flow ||
        flow.expires <= Date.now() ||
        url.origin !== target.origin ||
        url.pathname !== target.pathname ||
        url.searchParams.get('state') !== flow.state
      )
        return false
      ctx.session.delete('login')
      if (!(await consume(ctx, 'oidc', flow.state, flow.expires))) return false
      const tokens = await oidc
        .authorizationCodeGrant(config, url, {
          expectedState: flow.state,
          expectedNonce: flow.nonce,
          pkceCodeVerifier: flow.verifier,
          idTokenExpected: true,
        })
        .catch(() => undefined)
      const claims = tokens?.claims()
      if (!claims?.sub) return false
      await signIn(ctx, JSON.stringify([claims.iss, claims.sub]))
      return true
    },
  }
}
