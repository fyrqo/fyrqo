/** An app whose functions are values: properties that draw something, columns of a table, functions in functions. */

export const FUNCTION_FILES = {
  'src/lib/rows.ts': `export interface Row { id: number; name: string; tags: string[]; note?: string | undefined }
export type Act = (name: string, times?: number) => string
export function rowsOf(n: number): Row[] {
  const out: Row[] = []
  for (let i = 0; i < n; i++) {
    const row: Row = { id: i + 1, name: \`<row \${i}>\`, tags: i % 2 ? ['odd'] : [], note: i === 1 ? 'n' : undefined }
    out.push(row)
  }
  return out
}
export const twice = (n: number, by: (n: number) => number): number => by(by(n))
/** A function that is given on, called in a loop and in a condition. */
export function pick(rows: readonly Row[], fits: (row: Row, at: number) => boolean, most = 2): string[] {
  const out: string[] = []
  let i = -1
  for (const row of rows) {
    i++
    if (out.length === most) break
    if (fits(row, i)) out.push(row.name)
  }
  return out
}
export function sum(n: number): number {
  const half = (x: number) => { if (x < 1) return 0; return x / 2 }
  function both(a: number, b = 3): number { return half(a) + half(b) }
  const later = both
  return both(n) + both(n, 1) + later(n)
}
export const label = (row: Row) => row.id + ':' + row.name
export const spot = (row: Row, at: number) => at * row.id
/** What nobody checked: the JavaScript answers when it is not there. */
export const nth = (rows: readonly Row[], at: number): string => rows[at]!.name + rows.find((r) => r.id === at + 1)!.id
export function strict(n: number): number {
  const check = (x: number) => { if (x > 5) throw new Error('too much: ' + x); return x }
  return check(n)
}
`,
  'src/components/Table.tsx': `import type { JSX } from 'fyrqo'
import type { Row } from '../lib/rows.ts'
export interface Column { title: string; cell(row: Row, at: number): JSX.Element; wide?: boolean }
export interface Col { title: string; cell: (row: Row, at: number) => JSX.Element; foot?: (rows: readonly Row[]) => string }
export function Table(props: { rows: readonly Row[]; columns: readonly Col[]; empty?: () => JSX.Element }) {
  return (
    <table>
      <thead><tr>{props.columns.map((c) => <th>{c.title}</th>)}</tr></thead>
      <tbody>{props.rows.map((row, i) => <tr>{props.columns.map((c) => <td>{c.cell(row, i)}</td>)}</tr>)}</tbody>
      <tfoot><tr>{props.columns.map((c) => <td>{c.foot?.(props.rows) ?? '-'}</td>)}</tr></tfoot>
      {props.rows.length === 0 && <caption>{props.empty?.()}</caption>}
    </table>
  )
}
`,
  'src/components/Area.tsx': `import type { JSX } from 'fyrqo'
import type { Act } from '../lib/rows.ts'
interface Props { name: string; content?: () => JSX.Element; admin?: (data: { name: string; all: string[] }, act: Act) => JSX.Element; onSave?: (e: Event) => void }
export function Area(props: Props) {
  const act: Act = (name, times = 1) => name + times + '!'
  const all = [props.name, 'b']
  return (
    <section>
      <h2>{props.name}</h2>
      {props.content?.()}
      {props.admin ? props.admin({ name: props.name, all }, act) : <i>no admin</i>}
      {props.content && <b>has content</b>}
      <button type="button" onClick={props.onSave}>save</button>
    </section>
  )
}
`,
  'src/components/Counter.tsx': `'use island'
import { signal } from 'fyrqo'
export function Counter({ from }: { from: number }) {
  const n = signal(from)
  const label = (what: string) => \`\${what}: \${n.value}\`
  function add() { n.value++ }
  const line = (what: string) => <li title={label(what)}>{label(what)}</li>
  return (
    <div>
      <ul>{line('a')}{line('<b>')}</ul>
      <button type="button" onClick={add} aria-label={label('add')}>+</button>
    </div>
  )
}
`,
  'src/routes/+page.tsx': `import type { JSX, PageProps } from 'fyrqo'
import { Area } from '../components/Area.tsx'
import { Counter } from '../components/Counter.tsx'
import { type Col, Table } from '../components/Table.tsx'
import { pick, rowsOf, strict, sum, twice } from '../lib/rows.ts'
const COLUMNS: readonly Col[] = [
  { title: 'Id', cell: (row) => <b>{row.id}</b>, foot: (rows) => \`\${rows.length} rows\` },
  { title: 'Name', cell: (row, i) => <>{row.name} {i}</> },
  { title: 'Tags', cell: (row) => <ul>{row.tags.map((t) => <li>{t}</li>)}</ul>, foot: () => '<none>' },
]
function Few({ n }: { n: number }) {
  if (n < 2) return <small>few</small>
}
export default function Page(props: PageProps<'/'>) {
  const n = Number(props.url.searchParams.get('n') ?? '3')
  const rows = rowsOf(n)
  const word = props.url.searchParams.get('word')
  const line = (text: string, strong = false): JSX.Element => strong ? <strong>{text}</strong> : <span>{text} {word ?? 'none'}</span>
  const maybe = (i: number) => { if (i > 1) return <em>{i}</em> }
  return (
    <main>
      <Table rows={rows} columns={COLUMNS} empty={() => <i>empty {n}</i>} />
      <Table rows={rows} columns={[{ title: word ?? 'w', cell: (row) => line(row.note ?? 'x', row.id === n) }]} />
      <Area name="A & b" content={() => <p>{n} {line('in')}</p>} admin={(data, act) => <p title={act(data.name, 2)}>{data.all.join()} {act('x')} {n}</p>} onSave={() => console.log(n)} />
      <Area name="plain" />
      {line('one')}{line('two', true)}{maybe(n)}
      <p>{twice(n, (x) => x * n)} {pick(rows, (row, i) => i % 2 === 0 && row.id > 0).join('|')} {pick(rows, () => true, n - 1).length} {sum(n)} {strict(n)}</p>
      <Few n={n} /><p><Few n={n} /></p>
      <Counter client:load from={n} />
    </main>
  )
}
`,
  'src/hooks.ts': `import type { After, Before } from 'fyrqo/server'
declare module 'fyrqo/router' { interface Locals { who: string; answer: string } }
export const before: Before[] = [
  (ctx) => {
    const asked = (or: string): string => ctx.request.headers.get('x-who') ?? or
    const answer = (n: number) => 'a' + n
    return { locals: { who: asked('nobody'), answer: answer(1) } }
  },
]
export const after: After[] = [
  ({ response, ctx }) => {
    const next = (n: number) => n + 1
    response.headers.set('x-next', String(next(ctx.locals.who.length)))
  },
]
`,
  // The head of several pages, with lists that depend on what the page asks for.
  'src/lib/head.ts': `const LANGS = ['de', 'fr']
const card = (path: string) => (path === '/' ? '/index' : path) + '.png'
export function pageHead(path: string, copy: { title: string; description?: string }, locale = 'en') {
  const url = 'https://shop.example' + path
  return {
    ...copy,
    links: locale === 'en' ? [{ rel: 'canonical', href: url }, ...LANGS.map((l) => ({ rel: 'alternate', hreflang: l, href: url + '?l=' + l }))] : [],
    meta: [
      { property: 'og:title', content: copy.title },
      { name: 'twitter:image', content: card(path) },
      ...(locale === 'fr' ? [{ name: 'robots', content: 'noindex & "x"' }] : []),
    ],
  }
}
`,
  'src/components/Dialog.tsx': `export const Dialog = () => <dialog open>there</dialog>
`,
  'src/components/Panel.tsx': `'use island'
import { onMount, Show, signal } from 'fyrqo'
import { useReads } from '../lib/reads.ts'
import { useAll, useRights } from '../lib/session.ts'
export function Panel({ name }: { name: string }) {
  const dialog = signal<typeof import('./Dialog.tsx').Dialog | null>(null)
  const status = useReads(async (owner: string) => { const answer = await fetch('/api/sum?z=' + owner); return answer.status }, () => { void fetch('/log') })
  const rights = useRights()
  const all = useAll(3)
  const { own, label, first } = useAll(4)
  const load = async () => { dialog.value = (await import('./Dialog.tsx')).Dialog }
  onMount(() => { void load() })
  return <aside><h3>{name} {status.count.value}</h3><p class={rights.may('/x') ? 'yes' : 'no'}>{rights.label.value} {String(rights.allowed.peek())} {rights.own.tries.value} {all.own.who.value?.name ?? 'none'} {all.first + first} {own.tries.value + 1} {label.value}</p><Show when={dialog.value}>{(Shown) => <Shown />}</Show></aside>
}
`,
  // Only what is read of a store while the page is drawn needs a form.
  'src/lib/session.ts': `import { computed, signal } from 'fyrqo'
import { defineStore, useStore } from 'fyrqo/store'
const client = (expired: () => void) => ({ send: async (path: string) => { const answer = await fetch(path); if (answer.status === 401) expired() } })
export const session = defineStore('session', () => {
  const who = signal<{ name: string } | null>(null)
  const tries = signal(1)
  const label = computed(() => (who.value ? who.value.name : 'nobody') + tries.value)
  let turn = 0
  const api = client(() => { turn++; who.value = null })
  async function login(name: string) { turn++; tries.value++; await api.send('/login'); who.value = { name } }
  return { who, tries, label, login, api }
}, { scope: 'browser' })
export function useRights() {
  const own = useStore(session)
  const allowed = computed(() => own.who.value !== null && own.tries.value > 0)
  return { allowed, own, label: own.label, may: (page: string) => allowed.value && page !== '/' }
}
export const useAll = (first: number) => ({ ...useRights(), first, logout: useStore(session).login })
`,
  'src/lib/reads.ts': `import { onMount, signal } from 'fyrqo'
export function useReads(read: (owner: string) => Promise<number>, log: () => void) {
  const count = signal(0)
  onMount(() => { log(); void read('me').then((n) => { count.value = n }) })
  return { count }
}
`,
  // No part of it is for the browser.
  'src/routes/plain/+page.tsx': `import type { PageProps } from 'fyrqo'
import { Panel } from '../../components/Panel.tsx'
import { pageHead } from '../../lib/head.ts'
import { type Col, Table } from '../../components/Table.tsx'
import { rowsOf } from '../../lib/rows.ts'
const COLUMNS: readonly Col[] = [{ title: 'Id', cell: (row) => <b>{row.id}</b>, foot: () => 'x' }]
export const head = ({ url }: PageProps<'/plain'>) => pageHead('/plain', { title: 'Plain & <b>' }, url.searchParams.get('l') ?? undefined)
export default ({ url }: PageProps<'/plain'>) => <main><Panel client:load name="p" /><Table rows={rowsOf(Number(url.searchParams.get('n') ?? '2'))} columns={COLUMNS} empty={() => <i>none</i>} /></main>
`,
  'src/routes/api/sum/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { label, nth, pick, type Row, rowsOf, spot, strict, sum, twice } from '../../../lib/rows.ts'
const isOdd = (row: Row) => row.id % 2 === 1
export const GET: EndpointHandler = (ctx) => {
  const n = Number(ctx.url.searchParams.get('n') ?? '3')
  const lang = ctx.params.lang ?? 'en'
  const add = (x: number): number => x + n
  const from = (name: string): string => \`\${name}=\${ctx.url.searchParams.get('z') ?? lang}\`
  const fits = n > 2 ? (id: number) => id > 1 : (id: number) => id > 0
  let failed = 'no'
  const who = (end: string) => { const answer = ctx.locals.who + end; return answer }
  const guarded = (x: number): number => { try { return strict(x) } catch (e) { return e instanceof Error ? -1 : -2 } }
  try { strict(n * 2) } catch (e) { failed = e instanceof Error ? e.message : '' }
  const rows = rowsOf(n)
  const names = [rows.map(label), rows.map(spot).map(String)].map((l) => l.join())
  const numbers = [rows.map(spot), ['1', 'x', ''].map(Number).filter(Boolean)].map((l) => l.join())
  const by = (list: readonly Row[], f: (r: Row) => boolean) => list.filter(f).length
  if (ctx.url.searchParams.has('nth')) return json({ nth: nth(rows, n - Number(ctx.url.searchParams.get('nth'))) })
  return json({ names, numbers, by: by(rows, (r) => r.id > 1), pick2: pick(rows, isOdd), sum: sum(n), twice: twice(n, add), from: from('n') + from('z'), pick: pick(rowsOf(n), (r) => fits(r.id)), guarded: guarded(n * 3), who: who('!'), failed })
}
`,
}

/** Addresses of this app that the program answers. */
export const FUNCTION_PATHS = [
  '/',
  '/?n=0',
  '/?n=1&word=%3Cw%3E',
  '/?n=2',
  '/plain',
  '/plain?n=0',
  '/plain?l=fr',
  '/plain?l=de',
  '/api/sum',
  '/api/sum?n=1',
  '/api/sum?n=2&nth=1',
  '/api/sum?n=5&z=y',
]
