/**
 * W3C Trace Context (https://www.w3.org/TR/trace-context/) for `server.telemetry` (RFC 0018): the request's trace
 * comes from its `traceparent` header, or starts here. The server (request ids, audit events) and `fyrqo/serve`
 * (spans) share it; `fyrqo-server` reads and writes the same header.
 */

/** A request's place in a trace: the server span's own id, and what it belongs to. */
export interface TraceContext {
  traceId: string
  spanId: string
  /** The caller's span, from `traceparent`. */
  parentId: string | undefined
  /** Whether the trace is recorded (the caller's choice, or `telemetry.sample` for a new trace). */
  sampled: boolean
  /** `traceparent` for calls this request makes to other services. */
  traceparent: string
}

const HEX = /^[0-9a-f]+$/

/** Lowercase hex of `n` random bytes. */
export function randomHex(n: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(n))
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

/** `traceparent`'s parts, or null when it is missing or not valid (an all-zero id is not valid). */
export function parseTraceparent(
  header: string | null,
): { traceId: string; parentId: string; sampled: boolean } | null {
  if (!header) return null
  const [version, traceId, parentId, flags, ...rest] = header.trim().split('-')
  // Version 00 has exactly four parts; a later version may add more, which are ignored.
  if (!version || !traceId || !parentId || !flags || version === 'ff' || version.length !== 2)
    return null
  if (version === '00' && rest.length > 0) return null
  if (traceId.length !== 32 || parentId.length !== 16 || flags.length !== 2) return null
  if (!HEX.test(version + traceId + parentId + flags)) return null
  if (/^0+$/.test(traceId) || /^0+$/.test(parentId)) return null
  return { traceId, parentId, sampled: (Number.parseInt(flags, 16) & 1) === 1 }
}

/** The trace for a request: continued from `traceparent`, or new and sampled at `sample` (0 to 1). */
export function traceFor(header: string | null, sample: number): TraceContext {
  const parent = parseTraceparent(header)
  const traceId = parent?.traceId ?? randomHex(16)
  const spanId = randomHex(8)
  const sampled = parent ? parent.sampled : sample >= 1 || Math.random() < sample
  return {
    traceId,
    spanId,
    parentId: parent?.parentId,
    sampled,
    traceparent: `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`,
  }
}
