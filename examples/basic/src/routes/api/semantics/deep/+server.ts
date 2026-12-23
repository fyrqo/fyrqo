import { json, type RequestContext } from 'fyrqo/server'

interface Link {
  next: Link | null
}

/** A list of `n` links, made without a function that calls itself. */
const chain = (n: number): Link | null =>
  'x'
    .repeat(n)
    .split('x')
    .slice(1)
    .reduce((next: Link | null) => ({ next }), null)
const size = (link: Link | null): number => (link === null ? 0 : 1 + size(link.next))
const sum = (n: number): number => (n === 0 ? 0 : n + sum(n - 1))
const even = (n: number): boolean => n === 0 || odd(n - 1)
const odd = (n: number): boolean => n !== 0 && even(n - 1)
const endless = (n: number): number => endless(n + 1) + 1
const ping = (n: number): number => pong(n) + 1
const pong = (n: number): number => ping(n) + 1

/**
 * GET /api/semantics/deep: functions that call themselves, and data that holds itself many times over. One that never
 * ends is a `RangeError` for this request, and the server goes on: a 500 with `?throw`.
 */
export function GET(ctx: RequestContext) {
  if (ctx.url.searchParams.get('throw') !== null) return json(endless(0))
  const caught: string[] = [0, 1].map((which) => {
    try {
      return String(which === 0 ? endless(0) : ping(0))
    } catch (e) {
      return (e as Error).name
    }
  })
  // As deep as a Worker's small stack goes, and data nested far deeper than any stack: made, and dropped.
  const links = chain(300)
  return json({
    caught,
    sum: sum(1000),
    even: [even(1000), odd(1000)],
    size: size(links),
    text: JSON.stringify(links).length,
    back: size(JSON.parse(JSON.stringify(links))),
    made: chain(100_000) !== null,
    links: chain(50),
  })
}
