import { route, s } from 'fyrqo/openapi'

const Lines = s.array(s.object({ n: s.number().int() }))

/** Doubles each `n`. The body is JSON or NDJSON (`codecs` in src/hooks.ts); the answer is what `Accept` asks for. */
export const POST = route({ body: Lines }, async (_ctx, { body }) => {
  return body.map((line) => ({ n: line.n * 2 }))
})
