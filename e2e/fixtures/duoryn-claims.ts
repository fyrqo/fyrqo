/** `value as Type`: true ones, and lies, which JavaScript goes on with. */

const page = (
  types: string,
  code: string,
): string => `import { type EndpointHandler, json } from 'fyrqo/server'
${types}
export const GET: EndpointHandler = ({ url }) => {
  const q = url.searchParams.get('q')
  const all = (q ?? 'a,b').split(',')
  ${code}
}
`

export const CLAIM_FILES = {
  'src/routes/kind/+server.ts': page(
    `type Kind = 'a' | 'b'
const TITLES = { a: 'The first', b: 'The second' }
const name = (kind: Kind): string => {
  switch (kind) {
    case 'a':
      return 'one'
    case 'b':
      return 'two'
  }
}`,
    `const kinds = Object.keys(TITLES) as Kind[]
  return json({ kinds, names: (all as Kind[]).map(name), titles: all.map((one) => TITLES[one as Kind]), first: name(all[0] as Kind) })`,
  ),
  'src/routes/level/+server.ts': page(
    'type Level = 1 | 2 | 3\nconst up = (level: Level): Level => (level === 3 ? 3 : ((level + 1) as Level))',
    'const level = Number(q) as Level\n  return json({ level, up: up(level), maybe: up((q === null ? 1 : level) as Level) })',
  ),
  'src/routes/wide/+server.ts': page(
    'interface Entry { id: string; n?: number | undefined }',
    `const none = [] as readonly Entry[]
  const some = (q ? all.map((id) => ({ id, n: 1 })) : none) as readonly Entry[]
  const text = q as string | null
  const there = (q as string).length
  return json({ none, some, text, there })`,
  ),
  'src/routes/missing/+server.ts': page(
    `interface Entry { id: string; end: string | null | undefined; always: null; never?: undefined; left?: number }
const LISTS: Record<string, readonly [string, number][]> = { a: [['x', 1], ['y', 2]], b: [['z', 3]] }`,
    `const entry = (id: string): Entry => ({ id, end: id === 'a' ? 'soon' : id === 'b' ? null : undefined, always: null })
  const list = all.map(entry)
  const [[, second] = ['', 0]] = LISTS[all[0]!]!
  const { id: first } = list.find(({ id }) => id === all[0])!
  return json({ first, second, ends: list.map(({ end }) => end ?? 'none'), some: list.filter(({ end }) => end).length, none: list.filter(({ end }) => end == null).length, always: list.map(({ always }) => always), one: { end: null, no: undefined, id: first } })`,
  ),
  'src/routes/away/+server.ts': page(
    'const hex = (text: string) => text as `0x${string}`',
    'return json({ at: hex(all[0] ?? "") })',
  ),
}

export const CLAIM_PATHS = [
  ...['', '?q=a', '?q=b,a,b'].map((q) => `/kind${q}`),
  ...['1', '2', '3'].map((q) => `/level?q=${q}`),
  ...['?q=x', '?q=x,y'].map((q) => `/wide${q}`),
  ...['', '?q=b,c,a', '?q=a'].map((q) => `/missing${q}`),
]
/** What is not as the code says. */
export const CLAIM_LIES = [
  '/kind?q=c',
  '/kind?q=a,',
  '/kind?q=toString',
  '/level',
  '/level?q=4',
  '/level?q=x',
  '/wide',
  '/missing?q=c',
  '/missing?q=toString',
  '/away?q=0x1',
]
