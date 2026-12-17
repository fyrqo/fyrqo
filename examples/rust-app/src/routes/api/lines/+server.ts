import { route, s } from 'fyrqo/openapi'

const Lines = s.array(s.object({ n: s.number().int() }))

/** `bodyLimit` counts the bytes received, before a codec decodes them: a longer body is a 413 (RFC 0031 §6). */
export const rules = { bodyLimit: 256 }

/** Doubles each `n`. The body is JSON or NDJSON (`codecs` in src/hooks.ts); the answer is what `Accept` asks for. */
export const POST = route({ body: Lines }, async (_ctx, { body }) => {
  return body.map((line) => ({ n: line.n * 2 }))
})

/**
 * Cached a minute, one copy per type `Accept` picks: JSON's and NDJSON's never mix (RFC 0031 §6). Tagged `lines`,
 * which `cache({ cdn })` puts in the CDN's tag header.
 */
export const revalidate = { after: 60, tags: ['lines'] }

/** Two lines, as JSON or NDJSON. */
export const GET = route({}, async () => {
  return [{ n: 1 }, { n: 2 }]
})
