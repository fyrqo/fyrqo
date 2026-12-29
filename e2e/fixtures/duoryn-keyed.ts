/** `Map`, `Set` and `Array.from`, whose keys come in the order in which they were first put. */

export const KEYED_FILES = {
  'src/lib/groups.ts': `export const LABELS = new Map([['a', 'First'], ['b', 'Second'], ['__proto__', 'None']])
export const KNOWN: ReadonlySet<string> = new Set(['a', '10', '2'])
export const SIZES = new Map<number, { name: string }>([[1, { name: 'one' }], [0, { name: 'zero' }]])
export function unique(words: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const word of words) {
    if (seen.has(word)) continue
    seen.add(word)
    out.push(word)
  }
  return out
}
export function byLength(words: readonly string[]): Map<number, string> {
  const all = new Map<number, string>()
  words.forEach((word) => {
    all.set(word.length, (all.get(word.length) ?? '') + word)
  })
  return all
}
export const names = (of: ReadonlySet<string>): string => [...of].join('+')
`,
  'src/routes/words/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { byLength, KNOWN, LABELS, names, SIZES, unique } from '../../lib/groups.ts'
export const GET: EndpointHandler = ({ url }) => {
  const words = (url.searchParams.get('q') ?? '').split(' ')
  const long = byLength(words)
  const counts = new Map<string, number>()
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
  const first = [...counts].map(([word, n]) => word + n)
  const kept = new Map(counts)
  const [head = ''] = words
  counts.delete(head)
  const before = counts.size
  counts.set(head, 99)
  const set = new Set(words)
  const chars = new Set(words.join(''))
  const flags = new Set([words.length > 1, true])
  const none = new Set<string>()
  for (const word of words) none.add(word)
  none.clear()
  const pairs: string[] = []
  for (const [length, text] of long) pairs.push(length + ':' + text)
  for (const length of long.keys()) pairs.push('k' + length)
  for (const text of long.values()) pairs.push('v' + text)
  const [one, two] = set
  return json({
    unique: unique(words), first, kept: [...kept.entries()], left: [...counts.keys()], sums: [...counts.values()], before, size: counts.size,
    pairs, set: [...set], some: Array.from(set), chars: [...chars].join(''), flags: [...flags], none: none.size, one: one ?? null, two: two ?? null,
    label: words.map((word) => LABELS.get(word) ?? '-'), known: words.filter((word) => KNOWN.has(word)), names: names(set), all: names(KNOWN),
    sized: words.map((word) => SIZES.get(word.length)?.name ?? '?'), truthy: set ? 1 : 0, labels: [...LABELS].length,
  })
}
`,
  'src/routes/numbers/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const numbers = (url.searchParams.get('q') ?? '').split(',').map(Number)
  const seen = new Set(numbers)
  const at = new Map<number, number[]>()
  numbers.forEach((n, i) => {
    at.set(n, [...(at.get(n) ?? []), i])
  })
  const n = numbers[0] ?? 0
  return json({
    seen: [...seen].map(String), signs: [...seen].map((n) => 1 / n > 0), has: [seen.has(0), seen.has(-0), seen.has(NaN), seen.has(1e21)], places: [...at.values()],
    rows: Array.from({ length: n }, (_, i) => i * 2), twice: Array.from(numbers, (n, i) => n * i), sorted: [...new Set(numbers.filter((n) => n === n))].sort((a, b) => a - b).map(String), count: Array.from({ length: 3 }).length,
  })
}
`,
  'src/routes/kept/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
const seen = new Map<string, number>()
const count = (all: Map<string, number>, word: string) => all.set(word, (all.get(word) ?? 0) + 1)
export const GET: EndpointHandler = ({ url }) => {
  const q = url.searchParams.get('q') ?? ''
  seen.set(q, (seen.get(q) ?? 0) + 1)
  const own = new Map([[q, 1]])
  count(own, q)
  return json({ times: seen.get(q) ?? 0, all: seen.size, own: own.get(q) ?? 0 })
}
`,
}

export const KEYED_PATHS = [
  ...['', 'a', 'a b a', 'b 10 2 10 1 b', '__proto__ constructor a', 'é 😀 é ab ba', 'x  y'].map(
    (q) => `/words?q=${encodeURIComponent(q)}`,
  ),
  ...[
    '',
    '3',
    '3,1,3',
    '0,-0,0',
    '-0,0',
    'x,NaN,1',
    '2.5,1e21,1e21,-1',
    '-3,Infinity,-Infinity',
  ].map((q) => `/numbers?q=${encodeURIComponent(q)}`),
]
/** Too many rows for any engine, and what one request leaves for the next. */
export const KEYED_OTHERS = ['/numbers?q=Infinity', '/kept?q=a', '/kept?q=a', '/kept?q=b']
