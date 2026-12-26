import { json, type RequestContext } from 'fyrqo/server'

const PRICES = new Map([
  ['tea', 3],
  ['cake', 5],
])
/** No number: it equals nothing, and a `Set` finds it all the same. */
const NONE = Number('none')
const HIDDEN = new Set<unknown>(['secret', NONE, -0])

/** How often each word is there, in the order in which they first come. */
function countOf(words: string[]): [string, number][] {
  const counts = new Map<string, number>()
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
  return [...counts]
}

/** A `Map` and a `Set` of a request and those of a module: the same on both runtimes. */
export async function GET(ctx: RequestContext) {
  const words = (ctx.url.searchParams.get('words') ?? 'tea cake tea secret').split(' ')
  const seen = new Set<string>()
  const twice: string[] = words.filter((word) => {
    const known = seen.has(word)
    if (!known) seen.add(word)
    return known
  })
  const bill = new Map(PRICES)
  bill.delete('tea')
  bill.set('tea', words.length)
  const first = seen.delete(words[0] ?? '')
  const left = [...seen]
  seen.clear()
  let total = 0
  for (const [name, price] of PRICES) if (words.includes(name)) total += price
  return json({
    counts: countOf(words),
    unique: [...new Set(words)],
    twice,
    bill: [...bill.entries()],
    names: [...bill.keys()].join(),
    first,
    left,
    size: [seen.size, PRICES.size, HIDDEN.size],
    total,
    shown: words.filter((word) => !HIDDEN.has(word)),
    odd: [
      HIDDEN.has(NONE),
      HIDDEN.has(Number(words[0] ?? '')),
      HIDDEN.has(0),
      PRICES.get('milk') === undefined,
    ],
  })
}
