/** Code that asks where it runs, names that an object may have, and new ids. */

export const BROWSER_FILES = {
  'src/lib/kept.ts': `const valid = (text: string) => text.length > 2
export const isKept = valid
const KEY = 'kept'
export function remembered(name: string): string | null {
  try {
    return localStorage.getItem(KEY + ':' + name) ?? sessionStorage.getItem(KEY)
  } catch {
    return null
  }
}
export function remember(name: string): boolean {
  try {
    if (name) sessionStorage.setItem(KEY, name)
    return true
  } catch {
    return false
  }
}
export function width(): number {
  if (typeof window !== 'undefined') return window.innerWidth
  if (typeof document === 'undefined') return -1
  else return document.body.clientWidth
}
`,
  'src/routes/where/+page.tsx': `import { computed, type PageProps, signal } from 'fyrqo'
import { isKept, remembered, width } from '../../lib/kept.ts'
import { isKept as again } from '../../lib/kept.ts'
export default function Where({ url }: PageProps<'/where'>) {
  const name = signal(url.searchParams.get('name') ?? '')
  const link = computed(() => (name.value && typeof location !== 'undefined' ? location.origin + '/?ref=' + name.value : 'none'))
  const other = computed(() => (!name.value || typeof window === 'undefined' ? 'server' : window.location.href))
  const both = name.value !== '' && typeof document !== 'undefined' && document.title
  const wide = typeof matchMedia === 'undefined' || matchMedia('(min-width: 40em)').matches
  return <main title={remembered(name.value) ?? 'nobody'} onClick={() => { name.value = '' }}>{link.value} {other.value} {both ? 'both' : 'one'} {wide ? 'wide' : 'narrow'} {width()} {isKept(name.value) && again(name.value + 'x') ? 'kept' : 'short'}</main>
}
`,
  'src/routes/names/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { remember } from '../../lib/kept.ts'
const PRICES: Record<string, number> = { tea: 3, coffee: 4 }
export const GET: EndpointHandler = ({ url }) => {
  const q = url.searchParams.get('q') ?? ''
  const cart: Record<string, number> = {}
  for (const word of q.split(' ')) cart[word] = (word in cart ? (cart[word] ?? 0) : 0) + 1
  const size = { width: 1, height: q.length }
  return json({ has: q in PRICES, tea: 'tea' in PRICES, no: !('milk' in PRICES), cart, size: q in size, width: 'width' in size, depth: 'depth' in size, kept: remember(q) })
}
`,
  'src/routes/ids/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
const made = (prefix: string) => prefix + crypto.randomUUID()
export const GET: EndpointHandler = () => {
  const id = crypto.randomUUID()
  return json({ id, plain: crypto.randomUUID().replaceAll('-', ''), other: made('a-'), same: id === id, new: id !== crypto.randomUUID() })
}
export const POST: EndpointHandler = () => json({ id: crypto.randomUUID() }, { status: 201 })
`,
}

export const BROWSER_PATHS = [
  ...['/where', '/where?name=a', '/where?name=ada'],
  ...['', 'tea', 'milk', 'width', 'a b a'].map((q) => `/names?q=${encodeURIComponent(q)}`),
]
/** Names that every object has in JavaScript. */
export const BROWSER_OTHERS = ['toString', 'constructor'].map((q) => `/names?q=${q}`)
