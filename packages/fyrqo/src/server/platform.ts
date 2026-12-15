/**
 * Reading what the host passed as the platform (`env`, `clientAddress`, `requestId`, `trace`…): its shape depends
 * on the host (Fyrqo's server, a Worker, a test), so every read goes through here, typed, without casts.
 */

import { isRecord } from '#config/guards'
import type { TlsInfo, TlsPeer } from '#router'

/** A field of an object the host passed, or `undefined`. */
export function field(o: unknown, key: string): unknown {
  return isRecord(o) ? o[key] : undefined
}

/** The host's `env` bindings on a platform, or `undefined` when it has none. */
export function platformEnv(platform: unknown): Record<string, unknown> | undefined {
  const env = field(platform, 'env')
  return isRecord(env) ? env : undefined
}

/** `ctx.tls` without a client certificate: one object for every such request. */
const NO_PEER: TlsInfo = Object.freeze({ peer: undefined })

/** Whether `v` is a `TlsPeer` as Fyrqo's server passes it. */
function isTlsPeer(v: unknown): v is TlsPeer {
  return (
    isRecord(v) &&
    typeof v.subject === 'string' &&
    Array.isArray(v.sans) &&
    v.sans.every((s) => typeof s === 'string') &&
    typeof v.fingerprint256 === 'string' &&
    typeof v.notAfter === 'string'
  )
}

/** `ctx.tls`: the verified client certificate Fyrqo's server passed (mutual TLS), else none. */
export function platformTls(platform: unknown): TlsInfo {
  const peer = field(field(platform, 'tls'), 'peer')
  return isTlsPeer(peer) ? { peer } : NO_PEER
}
