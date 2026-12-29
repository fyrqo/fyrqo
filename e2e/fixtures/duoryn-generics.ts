/** Functions with type parameters, for an app whose server is in Duoryn (`duoryn-around.test.ts`). */
export const GENERIC_FILES = {
  'src/lib/lists.ts': `export interface Named { id: string; name?: string | undefined }
export interface Page<T> { items: T[]; next: string | null }
export const first = <T>(items: readonly T[]): T | undefined => items[0]
export const last = <T,>(items: T[], or: T): T => items[items.length - 1] ?? or
export function page<T>(items: T[], from: number, size: number): Page<T> {
  const rest = items.slice(from, from + size)
  return { items: rest, next: from + size < items.length ? String(from + size) : null }
}
export function named<T extends Named>(items: T[]): string {
  return items.map((item) => item.name ?? item.id).join('+')
}
export function pairs<A, B>(a: A[], b: B[]): { left: A; right: B | null }[] {
  return a.map((left, i) => ({ left, right: b[i] ?? null }))
}
export function mapped<T, R>(items: T[], to: (item: T, i: number) => R): R[] {
  const out: R[] = []
  for (const [i, item] of items.entries()) out.push(to(item, i))
  return out
}
export function groups<T>(items: T[], by: (item: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {}
  for (const item of items) out[by(item)] = [...(out[by(item)] ?? []), item]
  return out
}
export const twice = <T>(items: T[]): T[] => mapped(items, (item) => item)
export const picked = <T,>(yes: boolean, a: T, b: T): T => (yes ? a : b)
export function deep<T>(value: T, times: number): number { return times > 0 ? deep(value, times - 1) + 1 : 0 }
export const present = <T,>(items: (T | undefined)[]): T[] => items.filter((item) => item !== undefined)
`,
  'src/components/List.tsx': `import type { JSX } from 'fyrqo'
export function List<T>(props: { items: T[]; none?: string; show: (item: T) => JSX.Element }) {
  return <ul>{props.items.length ? props.items.map((item) => <li>{props.show(item)}</li>) : <li>{props.none}</li>}</ul>
}
export function useLater<T>(load: (id: string) => Promise<T>, apply: (data: T) => void) {
  return { load: () => void load('a').then(apply), busy: false }
}
`,
  'src/routes/lists/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { deep, first, groups, last, mapped, named, page, pairs, picked, present, twice } from '../../lib/lists'
export const GET: EndpointHandler = ({ url }) => {
  const words = (url.searchParams.get('q') ?? 'b,a,c').split(',').filter(Boolean)
  const sizes = words.map((word) => word.length)
  const orders = words.map((id, i) => ({ id, total: i * 1.5, name: i % 2 ? id.toUpperCase() : undefined }))
  return json({
    first: [first(words) ?? 'none', first(sizes) ?? -1, first(orders)?.total ?? null],
    last: [last(words, 'none'), last(sizes, 0) + 1],
    page: page(orders, 1, 2),
    words: page(words, 0, 2),
    named: named(orders),
    pairs: pairs(words, sizes.slice(1)),
    mapped: mapped(sizes, (size, i) => size * 10 + i),
    texts: mapped(orders, (order) => order.id + order.total),
    groups: groups(orders, (order) => 'x' + order.id.length),
    twice: [twice(words).length, twice(sizes).reduce((a, b) => a + b, 0)],
    picked: [picked(words.length > 2, 'many', 'few'), picked(words.length > 2, 1, 2)],
    deep: deep(words, 3) + deep(1, 2),
    present: present(words.map((word) => (word === 'a' ? undefined : word))),
    explicit: first<number>([]) ?? -1,
  })
}
`,
  'src/routes/+page.tsx': `import type { PageProps } from 'fyrqo'
import { List } from '../components/List'
import { mapped } from '../lib/lists'
import Later from '../components/Later'
export default function Page({ url }: PageProps) {
  const words = (url.searchParams.get('q') ?? 'b,<a>').split(',').filter(Boolean)
  return (
    <main>
      <List items={words} none="nothing" show={(word) => <b>{word}</b>} />
      <List items={mapped(words, (word) => ({ size: word.length }))} show={(one) => <i>{one.size}</i>} />
      <Later id="x" client:load />
    </main>
  )
}
`,
  'src/components/Later.tsx': `import { signal } from 'fyrqo'
import { useLater } from './List'
export default function Later(props: { id: string }) {
  const count = signal<number | null>(null)
  const later = useLater(async (id) => ({ id, size: Number(id) }), (data) => { count.value = data.size })
  return <button onClick={later.load} disabled={later.busy}>{props.id} {count.value ?? '…'}</button>
}
`,
}

export const GENERIC_PATHS = [
  '/lists',
  '/lists?q=',
  '/lists?q=a',
  '/lists?q=bb,cc,d,a',
  '/',
  '/?q=',
  '/?q=x,yy',
]
