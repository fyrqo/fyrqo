import type { RequestContext } from 'fyrqo/server'

/**
 * The edge verifies SAML or client certificates. It strips both incoming identity headers,
 * writes one opaque account ID and connects to the origin with its own client certificate.
 */
export function fromGateway(
  ctx: RequestContext,
  pins: ReadonlySet<string>,
  method: 'saml' | 'mtls',
) {
  const peer = ctx.tls.peer
  if (!peer || !pins.has(peer.fingerprint256) || !(Date.parse(peer.notAfter) > Date.now()))
    return undefined
  const headers = ctx.request.headers
  if (headers.has(method === 'saml' ? 'x-verified-mtls' : 'x-verified-saml')) return undefined
  const id = headers.get(`x-verified-${method}`)
  return id && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : undefined
}
