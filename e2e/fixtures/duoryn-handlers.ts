/** Components that are given functions for the browser, and show something only when they are. */

export const HANDLER_FILES = {
  'src/routes/api/standard/+server.ts': `import type { EndpointHandler } from 'fyrqo/server'
export const GET: EndpointHandler = async (ctx) => {
  const q = ctx.url.searchParams.get('q')
  ctx.setHeader('x-asked', 'yes')
  if (q === 'made') return Response.json({ q }, { status: 201, headers: { 'x-made': q } })
  if (q === 'typed') return Response.json({ q }, { headers: { 'Content-Type': 'application/own+json' } })
  if (q === 'null') return Response.json(null, { status: 418 })
  if (q === 'list') return Response.json([1, 2.5, -0])
  return q ? Response.json({ q, more: { n: q.length } }) : Response.json('none')
}
`,
  'src/components/Amount.tsx': `export interface AmountProps {
  label: string
  id?: string
  value: string
  onInput: (value: string) => void
  symbol: string
  balance?: string | undefined
  onMax?: (() => void) | undefined
  hint?: string | undefined
  disabled?: boolean | undefined
}
export function Amount(props: AmountProps) {
  return (
    <div>
      <input aria-label={props.label} id={props.id} value={props.value} onInput={(e) => props.onInput(e.currentTarget.value)} disabled={props.disabled} />
      {props.balance ? <span>{props.balance} {props.symbol}</span> : <span>none</span>}
      {props.onMax && <button type="button" onClick={props.onMax}>Max</button>}
      <p>{props.onMax ? 'may' : 'may not'} {props.hint ?? '-'}</p>
    </div>
  )
}
`,
  'src/components/Row.tsx': `export function Row({ name, onRemove, onOpen }: { name: string; onRemove?: ((name: string) => void) | undefined; onOpen: (name: string) => string }) {
  return <li>{name}{onRemove !== undefined ? <button type="button" onClick={() => onRemove(name)}>x</button> : null}<a href="/" onClick={() => onOpen(name)}>open</a></li>
}
`,
  'src/components/Counter.tsx': `import { signal } from 'fyrqo'
export function Counter({ start, onDone, onReset }: { start: number; onDone: (n: number) => void; onReset?: (() => void) | undefined }) {
  const n = signal(start)
  return <p><button type="button" onClick={() => { n.value++; onDone(n.value) }}>{n.value}</button>{onReset && <button type="button" onClick={onReset}>Max</button>}</p>
}
`,
  'src/elements.d.ts': `interface Column { key: string; label: string; align?: 'end'; draw?: (value: string) => string }
interface FyrqoElementAttributes {
  'x-table': { columns?: readonly Column[]; rows?: unknown; sizes?: Record<string, number> | undefined; when?: Date; 'onRow-open'?: (event: Event) => void }
}
`,
  'src/routes/local/+page.tsx': `import { type PageProps, signal } from 'fyrqo'
const Row = (props: { name: string; onEdit?: () => void }) => <li>{props.name}{props.onEdit && <button onClick={props.onEdit}>Edit</button>}</li>
export default ({ url }: PageProps<'/local'>) => {
  const q = url.searchParams.get('q') ?? 'none'
  const shown = signal('')
  const busy = signal(false)
  const save = async (name: string) => {
    busy.value = true
    await fetch('/save?name=' + name)
    busy.value = false
  }
  const twice = (name: string): string => (name.length > 8 ? name : twice(name + name))
  const edit = (name: string) => {
    shown.value = twice(document.title + name)
    void save(name)
  }
  function editAll() {
    for (const name of ['a', q]) edit(name)
  }
  const label = (name: string) => name.toUpperCase() + '!'
  return <main><ul>{[q, 'x'].map((name) => <Row name={label(name)} onEdit={() => edit(name)} />)}</ul><button onClick={editAll} disabled={busy.value}>All</button><button onClick={() => save(q)}>Save</button>{shown.value}</main>
}
`,
  'src/routes/chosen/+page.tsx': `import type { PageProps } from 'fyrqo'
interface Row { price: string; start: string; max: number }
interface Seen { funnel: { signed: number; bought: number } }
export default ({ url }: PageProps<'/chosen'>) => {
  const asked = url.searchParams.get('n')
  const rows: Row[] = [{ price: '1.5', start: 'now', max: 7 }, { price: '<2>', start: '', max: 0 }]
  const texts: { a: string; b: string }[] = [{ a: '<x>', b: '' }]
  const page: Seen | undefined = asked ? { funnel: { signed: Number(asked), bought: 2 } } : undefined
  return <main>
    {([['price', 'Price', ''], ['start', 'Start', 'none'], ['max', 'Most', 'No most']] as const).map(([key, label, empty]) => (
      <p title={label}>{rows[0]?.[key] ?? ''}|{rows[1]?.[key] ?? empty}|{rows[5]?.[key] ?? empty}|{key === 'start' ? 'S' : null}</p>
    ))}
    {([['Signed in', 'signed'], ['Bought', 'bought']] as const).map(([label, key]) => <i title={label}>{page?.funnel[key] ?? 0}</i>)}
    {(['a', 'b'] as const).map((key) => <input name={key} value={texts[0]?.[key] ?? 'x'} placeholder={texts[1]?.[key]} />)}
  </main>
}
`,
  'src/routes/early/picked/+page.tsx': `import { type PageProps, type Signal, signal } from 'fyrqo'
type Kind = 'signer' | 'operator'
const Field = ({ value, label }: { value: Signal<string>; label: string }) => <label>{label}<input value={value.value} onInput={(e) => { value.value = e.currentTarget.value }} /></label>
const Panel = (props: { asset: { value: string }; balances: Record<string, number> }) => {
  const least = signal(0)
  return <b onClick={() => { props.asset.value = '' }}>{props.asset.value}{props.balances[props.asset.value] ?? least.value}</b>
}
export default ({ url }: PageProps<'/early/picked'>) => {
  const input = { signer: signal(url.searchParams.get('q') ?? ''), operator: signal('<op>') }
  const steps = [signal(1), signal(2)]
  const table: Record<string, Signal<string>> = { a: signal('A') }
  const problem = (kind: Kind) => (input[kind].value.trim() ? '' : kind + ' is empty')
  const kinds: Kind[] = ['signer', 'operator']
  return <main>
    {kinds.map((kind) => <p title={problem(kind)} onClick={() => { input[kind].value = '' }}>{input[kind].value}{input[kind].peek().length}</p>)}
    {steps[1]?.value}{steps[9]?.value ?? 'none'}{table.a?.value}{table['b']?.value ?? '-'}
    <Panel asset={input.operator} balances={{ '<op>': 4 }} /><Panel asset={input.signer} balances={{}} />
    <Field value={input.signer} label="One" />{kinds.map((kind) => <Field value={input[kind]} label={kind} />)}
  </main>
}
`,
  'src/routes/early/given/+page.tsx': `import { type PageProps, signal } from 'fyrqo'
const Row = ({ wallet, onOpen }: { wallet: string; onOpen?: ((wallet: string) => void) | undefined }) => (
  <li>{onOpen ? <button onClick={() => onOpen(wallet)}>{wallet}</button> : <span>{wallet}</span>}</li>
)
export default ({ url }: PageProps<'/early/given'>) => {
  const names = signal<string[]>([])
  const open = (wallet: string) => {
    names.value = [wallet]
    document.querySelector('main')?.scrollIntoView({ block: 'center' })
  }
  const isOwn = url.searchParams.has('own')
  const facts = [...['a', 'b'].map((one, i) => ['Fact ' + i, one]), ...(isOwn ? [['Own', '<yes>']] : [])] as [string, string][]
  const list = (url.searchParams.get('q') ?? 'x').split(',') as [string]
  const [first] = list
  return <main><ul><Row wallet="1" onOpen={open} /><Row wallet="2" />{['3', '4'].map((one) => <Row wallet={one} onOpen={open} />)}</ul>
    <dl>{facts.map(([label, value]) => <div><dt>{label}</dt><dd>{value}</dd></div>)}</dl>{first}</main>
}
`,
  'src/routes/early/+page.tsx': `import { computed, type PageProps } from 'fyrqo'
export default ({ url }: PageProps<'/early'>) => {
  const first = hello(url.searchParams.get('q') ?? 'nobody')
  function hello(name: string): string {
    return 'Hello ' + name
  }
  const twice = (name: string): string => (name.length > 8 ? name : twice(name + name))
  const depth = Number(url.searchParams.get('n') ?? '3')
  const sum = (n: number): number => {
    const rest = [n - 1].map((less) => (less > 0 ? sum(less) : 0))
    return n * depth + (rest[0] ?? 0)
  }
  const isOdd = (n: number): boolean => limit > n && list.includes(n)
  const limit = 10
  const list = [1, 3, depth]
  const again = (): string => (count() > 4 ? again.name : 'few')
  const count = () => list.length + limit
  const tree = (items: string[], at: number): string => {
    const item = items[at]
    if (item === undefined) return ''
    return '(' + item + tree(items, at + 1) + ')'
  }
  const shown = computed(() => tree(['a', 'b', first], 0))
  return <main title={first}>{twice('ab')} {sum(4)} {isOdd(3) ? 'odd' : 'even'} {count()} {shown.value} {list.map((n) => <i>{twice(String(n))}{isOdd(n) ? '!' : ''}</i>)}<b onClick={() => again()}>x</b></main>
}
`,
  'src/routes/tables/live/+page.tsx': `import { type PageProps, signal } from 'fyrqo'
export default ({ url }: PageProps<'/tables/live'>) => {
  const rows = signal([[url.searchParams.get('q') ?? '']])
  return <main><x-table columns={[{ key: 'a', label: 'A', draw: (value) => value + '!' }]} rows={rows.value} onRow-open={() => { rows.value = [] }} title="t" /><b onClick={() => { rows.value = [] }}>{rows.value.length}</b></main>
}
`,
  'src/routes/ways/+page.tsx': `import { computed, type PageProps, signal } from 'fyrqo'
type Stage = 'soon' | 'open' | 'over' | 'none'
export default ({ url }: PageProps<'/ways'>) => {
  const said = (url.searchParams.get('stage') ?? 'none').split(',') as Stage[]
  const stage = signal(said[0])
  const label = computed(() => {
    const now = stage.value
    switch (now) {
      case 'soon':
        return 'Opens <soon>'
      case 'open': {
        const left = said.length
        if (left > 2) return \`\${left} left\`
        break
      }
      case 'over':
        return null
      default:
        if (url.search) return 'Unknown'
    }
    const left = 'as ever'
    return now ? left : undefined
  })
  return (
    <ul title={label.value ?? undefined}>
      {said.map((one, i) => {
        switch (one) {
          case 'soon':
          case 'open':
            return <li class={one}>{i}<b>{one}</b></li>
          case 'over':
            return 'over & out'
          default:
        }
        if (i > 1) {
          if (i > 2) return null
          return <hr />
        }
        const name = one + '?'
        return <li>{name}{label.value}</li>
      })}
    </ul>
  )
}
`,
  'src/routes/given/+page.tsx': `import type { PageProps } from 'fyrqo'
import { Counter } from '../../components/Counter.tsx'
export default ({ url }: PageProps<'/given'>) => <main><Counter client:load start={3} onDone={() => {}} onReset={url.search ? () => {} : undefined} /><Counter client:idle start={4} onDone={() => {}} onReset={() => {}} /></main>
`,
  'src/routes/amounts/+page.tsx': `import { For, type PageProps, signal } from 'fyrqo'
import { Amount } from '../../components/Amount.tsx'
import { Row } from '../../components/Row.tsx'
export default function Amounts({ url }: PageProps<'/amounts'>) {
  const input = signal('')
  const some = url.searchParams.get('some') ?? ''
  const rows = signal([{ id: 'a', name: 'A&B', tags: ['x'] }, { id: 'b', name: some, tags: [] }].filter(({ name }) => name))
  const remove = (name: string) => { input.value = name }
  return (
    <main>
      <Amount label="A" value={input.value} onInput={(value) => (input.value = value)} symbol="X" balance={some ? some + '!' : undefined} onMax={some ? () => { input.value = some } : undefined} disabled={some === ''} />
      <Amount label="B" value="b" onInput={(value) => (input.value = value)} symbol="Y" onMax={() => { input.value = '1' }} hint="now" />
      <Amount label="C" value="c" onInput={remove} symbol="Y" />
      <ul>
        <For each={rows.value} key={(row) => row.id} fallback={<li>none</li>}>
          {(row, i) => <Row name={i() + 1 + row().name} onOpen={() => row().id} onRemove={row().tags.length ? () => remove(row().id) : undefined} />}
        </For>
        <For each={[...some]} key={(letter) => letter}>
          {(letter, i) => {
            const at = i()
            return <li title={letter()} onClick={() => remove(letter())}>{at}{letter() === '5' ? 'five' : letter()}{letter().length}</li>
          }}
        </For>
        <Row name="one" onRemove={remove} onOpen={(name) => name} />
        <Row name="two" onOpen={(name) => { input.value = name; return name }} />
      </ul>
    </main>
  )
}
`,
}

/** Pages that Rust refuses: they hand on the address of the request, use a package, or have more of TypeScript. */
export const HANDLER_DUORYN = {
  'src/lib/answers.ts': `import { problem } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
/** Answers that several endpoints give. */
export const text = (body: string, type = 'text/plain; charset=utf-8') => new Response(body, { headers: { 'content-type': type } })
export const missing = (id: string): Response => problem(404, { detail: \`No order \${id}.\`, order: id })
export function found<T>(value: T | undefined, id: string) {
  if (value === undefined) return missing(id)
  return json({ found: true, id }, { headers: { 'x-found': id } })
}
export const later = async (id: string): Promise<Response> => id === 'x' ? text('x') : found(id, id)
`,
  'src/routes/api/answers/+server.ts': `import { type EndpointHandler, json, redirect } from 'fyrqo/server'
import { found, later, missing, text } from '../../../lib/answers.ts'
export const GET: EndpointHandler = async (ctx) => {
  const q = ctx.url.searchParams.get('q')
  ctx.setHeader('x-asked', q ?? 'nothing')
  if (q === null) return text('<b>', 'text/html; charset=utf-8')
  if (q === 'none') return missing(q)
  if (q === 'later') return await later('x')
  if (q === 'other') return later(q)
  if (q === 'away' || q === 'gone') return redirect('/x', q === 'away' ? 307 : 303)
  const status = Number(q)
  if (status >= 400) return json({ status }, { status })
  if (status > 0) return new Response(null, { status })
  if (q === 'new' || q === 'old') return json({ q }, { status: q === 'new' ? 201 : 200 })
  const answer = found(q === 'some' ? { name: q } : undefined, q)
  return answer
}
`,
  'src/routes/api/choices/+server.ts': `import { type EndpointHandler, json, redirect } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) =>
  url.searchParams.has('q')
    ? url.searchParams.get('q') === 'no' ? json({ is: 'not now' }, { status: 409 }) : redirect('/x?a=1', 303)
    : url.searchParams.has('gone') ? new Response(null, { status: 410 }) : json({ is: 'here' })
export const POST: EndpointHandler = () => redirect('/after')
`,
  'src/routes/api/problems/+server.ts': `import { problem } from 'fyrqo/openapi'
import type { EndpointHandler } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const q = url.searchParams.get('q')
  if (q === null) return problem(409)
  if (q === 'said') return problem(422, { title: 'Sold <out>', detail: \`No "\${q}"\`, left: [1, 2.5], type: 'https://example.com/sold' })
  if (q === 'odd') return problem(599, { status: 7, note: null })
  const more = { detail: q, instance: '/x', count: q.length }
  if (q === 'given') return problem(400, more)
  return problem(q === 'a' ? 400 : 403, { ...more, title: q })
}
`,
  'src/routes/unsure/shown/+page.tsx': `import { For, type PageProps, Show } from 'fyrqo'
import { orElse, read, type Unsure, word } from '../../../lib/unsure'
const Row = ({ value, label }: { value?: Unsure; label: Unsure }) => (
  <li title={value ?? undefined} class={label ?? 'none'}>{label}{value === null ? ' null' : value === undefined ? ' undefined' : value}</li>
)
export default ({ url }: PageProps<'/unsure/shown'>) => {
  const q = read(url.searchParams.get('q'))
  const some = q ? { name: q } : q === null ? null : undefined
  return <main title={q ?? undefined}>
    <ul><Row label={q} /><Row value={null} label={orElse(q)} /><Row value={q} label={null} /></ul>
    <Show when={some}>{(it) => <b>{it.name}</b>}</Show>
    <For each={[q, null, undefined, 'y']}>{(one) => <i>{word(one)}{one}</i>}</For>
    {some && <u>{some.name}</u>}{q ?? <s>nothing</s>}
    <select value={q ?? undefined}><option value="ab">AB</option><option selected>x</option></select>
    <textarea value={q ?? undefined} />
  </main>
}
`,
  'src/lib/unsure.ts': `export type Unsure = string | null | undefined
export interface Reply { name: Unsure; n: number | null | undefined; tags?: string[] | null | undefined; flag?: boolean | null }
export const read = (text: string | null): Unsure => (text === 'none' ? undefined : text)
export function word(value: Unsure, isLong = false): string {
  if (value === undefined) return '—'
  if (value === null) return 'Unavailable'
  return isLong ? value + value.length : value
}
export const kind = (value: number | null | undefined) => typeof value + ',' + Number(value) + ',' + String(value)
export function count(n: bigint | null | undefined): string {
  if (n === null) return 'null'
  if (n === undefined) return 'undefined'
  return (n + 1n).toString()
}
export const orElse = (value: Unsure, or: Unsure = 'default'): Unsure => value ?? or
`,
  'src/routes/unsure/+server.ts': `import { json } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'
import { count, kind, orElse, type Reply, read, type Unsure, word } from '../../lib/unsure'
export const GET = ({ url }: RequestContext) => {
  const q = read(url.searchParams.get('q'))
  const number = q === undefined ? undefined : q === null ? null : q.length
  const reply: Reply = { name: q, n: number }
  const more: Reply = { name: reply.name, n: reply.n, tags: q ? [q] : q === null ? null : undefined, flag: number ? number > 2 : null }
  const list: Unsure[] = [q, null, undefined, 'x']
  const nulls: (string | null)[] = ['a', null, q ?? null]
  const table: Record<string, string | null> = { a: 'A', b: null }
  const names = new Map<string, number | null | undefined>([['a', number], ['b', null], ['c', undefined]])
  let last: Unsure = undefined
  for (const one of list) if (one !== undefined) last = one
  const back = orElse(q, last)
  const { name = 'none', n = 5 } = reply
  return json({
    reply, more, list, nulls, table, last, back, name, n,
    words: list.map((one) => word(one, true)),
    kinds: [kind(number), kind(null), kind(undefined), kind(3)],
    counts: [count(q ? BigInt(q.length) : number === null ? null : undefined), count(null), count(undefined)],
    same: [q === null, q === undefined, q == null, q === last, q === list[1], q === list[2], q === nulls[1], q == nulls[1], list[0] === q],
    places: [nulls[1] === null, nulls[1] === undefined, nulls[9] === undefined, nulls[9] === null, nulls.at(-1) ?? 'no', nulls[7] ?? 'no'],
    named: [table.a ?? '', table.b === null, table.c === undefined, table['c'] === null, table[q ?? 'b'] === null],
    kept: [names.get('a') === null, names.get('b') === null, names.get('c') === undefined, names.get('d') === undefined, names.get('b') === undefined],
    found: [nulls.find((one) => one === null) === null, nulls.find((one) => one === 'z') === undefined],
    present: list.filter((one) => one != null).length,
    sizes: [q?.length === undefined, more.tags?.length ?? -1, more.tags && more.tags.length, more.tags === null],
    both: [q || 'or', q && q.length, (q ?? null) === null, String(q), !q, q ? 1 : 2],
  })
}
`,
  'src/routes/tables/drawn/+page.tsx': `import type { PageProps } from 'fyrqo'
export default ({ url }: PageProps<'/tables/drawn'>) => {
  const q = url.searchParams.get('q') ?? 'none'
  return <main><x-table columns={[{ key: 'a', label: q, draw: (value) => value + '!' }]} rows={[q]} /></main>
}
`,
  'src/routes/tables/+page.tsx': `import type { PageProps } from 'fyrqo'
export default ({ url }: PageProps<'/tables'>) => {
  const q = url.searchParams.get('q') ?? ''
  const sizes: Record<string, number> = { [q || 'none']: q.length }
  return <main><x-table columns={[{ key: 'a', label: q }, { key: 'b"', label: 'B & <b>', align: 'end' }]} rows={[[q, 'x'], ['y']]} sizes={q ? sizes : undefined} when={new Date(0)} class={['a', q && 'b']} style={{ color: 'red' }} /></main>
}
`,
  'src/routes/early/kinds/+page.tsx': `import { computed, For, type JSX, onCleanup, type PageProps, signal } from 'fyrqo'
interface Calendar { current: number; names: string[] }
type Result =
  | { kind: 'voucher'; fields: string[]; voucher: string }
  | { kind: 'admin'; calendar: Calendar; report: { stage: number } }
  | { kind: 'participant'; calendar: Calendar; account: { name: string; report?: number } }
  | { kind: 'loggedOut' }
type Data = Extract<Result, { kind: 'admin' | 'participant' }>
type Account = Extract<Result, { kind: 'participant' }>
type Act = (cmd: { action: 'report'; stage: number } | { action: 'me' }) => Promise<void>
const Participant = (props: { data: Account; act: Act }) => {
  const { act, data: { account: a, calendar: c } } = props
  return <b onClick={() => act({ action: 'me' })}>{a.name}{a.report ?? 'none'}{c.names.join()}</b>
}
type Shown = Pick<Account, 'account'> & { report?: undefined; calendar: Calendar }
const Admin = (props: { data: { kind: 'admin'; calendar: Calendar; report: { stage: number }; account?: undefined } }) => <s>{props.data.report.stage}{props.data.account ?? 'nobody'}</s>
const Person = (props: { shown: Shown }) => <s>{props.shown.account.name}{props.shown.report ?? 'no report'}</s>
type Either = { kind: 'admin'; calendar: Calendar; report: { stage: number }; account?: undefined } | { kind: 'participant'; calendar: Calendar; account: { name: string }; report?: undefined }
const Two = ({ either, admin }: { either: Either; admin?: (data: Extract<Either, { kind: 'admin' }>, act: Act) => JSX.Element }) =>
  either.kind === 'admin' ? <>{admin?.(either, async () => {})}<Admin data={either} /></> : <Person shown={either} />
const Report = (props: { data: Result }) => <u>{props.data.kind === 'admin' ? props.data.report.stage : props.data.kind === 'voucher' ? props.data.voucher : props.data.kind}</u>
export default ({ url }: PageProps<'/early/kinds'>) => {
  const calendar = { current: 2, names: ['a', '<b>'] }
  const q = url.searchParams.get('q')
  const pages = signal<{ key: number; data: Data }[]>(
    q === 'admin' ? [{ key: 1, data: { kind: 'admin', calendar, report: { stage: 3 } } }]
      : [{ key: 1, data: { kind: 'participant', calendar, account: { name: q ?? 'me' } } }, { key: 2, data: { kind: 'participant', calendar, account: { name: 'x', report: 1 } } }],
  )
  const either: Either = q === 'admin' ? { kind: 'admin', calendar, report: { stage: 7 } } : { kind: 'participant', calendar, account: { name: q ?? 'one' } }
  const panel = signal<{ kind: 'key'; index: number } | { kind: 'edit'; note: string } | null>(q === 'admin' ? null : q === 'edit' ? { kind: 'edit', note: '<n>' } : { kind: 'key', index: 4 })
  const stop = new AbortController()
  onCleanup(() => stop.abort())
  const load = async () => { await fetch('/x', { signal: stop.signal }) }
  const count = computed(() => { void pages.value; return pages.value.length })
  const act: Act = async (cmd) => { if (cmd.action === 'me') pages.value = [] }
  return <main title={String(count.value)}>
    <u>{(panel.value as { index: number } | null)?.index ?? 'no index'}{(panel.value as { note?: string; kind: string } | null)?.note ?? 'no note'}</u>
    <button onClick={load}>{new Date(1790000000000).toISOString().slice(0, 16).replace('T', ' ')}{(q ?? 'a.b.a').replace(q ?? 'a', q === null ? '-' : q)}</button>
    <Two either={either} admin={(data) => <em>{data.report.stage}{data.account ?? '-'}</em>} />
    <For each={pages.value} key={(item) => item.key}>{(item) => {
      const d = item().data
      return <div><button onClick={() => act(d.kind === 'admin' ? { action: 'report', stage: d.report.stage } : { action: 'me' })}>{d.calendar.current}</button>
        {d.kind === 'admin' ? <i>{d.report.stage}</i> : <Participant data={d} act={act} />}<Report data={d} /></div>
    }}</For>
  </main>
}
`,
  'node_modules/closed/package.json':
    '{"name":"closed","version":"1.0.0","type":"module","exports":{".":{"types":"./index.d.ts","default":"./index.js"}}}',
  'node_modules/closed/index.d.ts': 'export declare function sealed(text: string): string\n',
  'node_modules/closed/index.js': 'export const sealed = (text) => [...text].reverse().join("")\n',
  'src/lib/sealed.ts': `import { sealed } from 'closed'
export const isSealed = (text: string): boolean => sealed(text) === text
export const named = (text: string): string[] => [sealed(text), text]
/** A part of it has no form, and most who ask never get there. */
export function checked(text: string): string {
  if (!text) return 'none'
  if (text.length > 6) return sealed(text)
  else if (text.startsWith('!')) throw new Error(sealed(text))
  return text.length > 5 && isSealed(text) ? 'sealed' : text + (text === 'five5' ? sealed(text) : '')
}
`,
  'src/routes/early/apart/+page.tsx': `import { type PageProps, Show } from 'fyrqo'
import { checked, isSealed, named } from '../../../lib/sealed.ts'
const Sealed = ({ text }: { text: string }) => <b>{isSealed(text) ? 'same' : 'other'}</b>
export default ({ url }: PageProps<'/early/apart'>) => {
  const q = url.searchParams.get('q') ?? ''
  const all = q === 'list' ? named(q) : []
  let made = 'made'
  if (q === 'let') made = named(q).join()
  const parts = ['a', 'b'].map((part) => { if (q === part) return named(part).join('-'); return part })
  let caught = ''
  try { caught = checked(q) } catch { caught = 'caught' }
  return <main title={q === 'title' ? named(q)[0] : 'plain'}>
    <Show when={q === 'show'} fallback={<i>hidden</i>}><Sealed text={q} /></Show>
    <Show when={q !== 'fallback'} fallback={<Sealed text={q} />}>shown</Show>
    {q === 'and' && <Sealed text={q} />}{q === 'choice' ? <Sealed text="abba" /> : <u>{all.length}{made}{parts}</u>}
    <p>{caught}</p>
  </main>
}
`,
  'src/routes/api/apart/+server.ts': `import { error, json } from 'fyrqo/server'
import type { EndpointHandler } from 'fyrqo/server'
import { sealed } from 'closed'
import { checked } from '../../../lib/sealed.ts'
export const GET: EndpointHandler<'/api/apart'> = ({ url, setHeader }) => {
  const q = url.searchParams.get('q')
  setHeader('x-q', 'given')
  if (q === null) return json({ q: null })
  if (q === 'sealed') return json({ sealed: sealed(q) })
  if (q === 'wrong') throw error(400, sealed(q))
  return json({ q: checked(q), more: q === 'more' ? sealed(q) : undefined })
}
`,
  'src/lib/address.ts': `/** Whether an address is this one or below it. */
export const isCurrent = (url: URL, href: string): boolean => url.pathname === href || url.pathname.startsWith(\`\${href}/\`)
export function said(search: URLSearchParams, name: string): string {
  return search.has(name) ? \`\${search.get(name)} of \${search.getAll(name).length}\` : 'none'
}
export const parts = ({ origin, hostname, searchParams: search }: URL) => ({ origin, hostname, all: search.getAll('q') })
`,
  'src/routes/address/+layout.tsx': `import type { LayoutProps } from 'fyrqo'
import { isCurrent } from '../../lib/address.ts'
const LINKS = ['/address', '/address/deep', '/other']
const Links = (props: { url: URL; note?: string }) => <nav title={props.url.href}>{LINKS.map((href) => <a href={href} aria-current={isCurrent(props.url, href) ? 'page' : undefined}>{href}</a>)}{props.note}</nav>
export default (props: LayoutProps) => <>{isCurrent(props.url, '/address/bare') ? null : <Links url={props.url} />}{props.children}</>
`,
  'src/routes/address/[...rest]/+page.tsx': `import type { PageProps } from 'fyrqo'
import { parts, said } from '../../../lib/address.ts'
export default (props: PageProps<'/address/[...rest]'>) => {
  const { url } = props
  const same = props.url
  const search = same.searchParams
  const pick = (from: URL | undefined, name: string) => from?.searchParams.get(name) ?? 'nothing'
  const { origin, all } = parts(url)
  return <p title={\`\${url}\`}>{said(search, 'q')} {said(url.searchParams, 'n')} {pick(url, 'n')} {pick(all.length ? undefined : same, 'n')} {origin} {all.join('+')} {same.search} {String(same)} {url.toString().length} {same ? 'there' : 'gone'} {JSON.stringify({ at: same })}</p>
}
`,
  'src/routes/api/address/+server.ts': `import { json } from 'fyrqo/server'
import { parts, said } from '../../../lib/address.ts'
export const GET = (ctx: { url: URL }) => json({ ...parts(ctx.url), at: ctx.url, q: said(ctx.url.searchParams, 'q') })
`,
}

/** `Response.json()`, whose type Bun writes with a charset and the standard without one. */
export const STANDARD_PATHS = [
  '',
  '?q=made',
  '?q=typed',
  '?q=null',
  '?q=list',
  '?q=%22%E2%82%AC',
].map((query) => `/api/standard${query}`)

export const HANDLER_PATHS = [
  '/amounts',
  '/amounts?some=5',
  '/amounts?some=5a%C3%A9',
  '/given',
  '/given?a=1',
  '/tables',
  '/tables?q=%22%3Ca%26',
  '/tables/drawn?q=a',
  '/local?q=b%3C',
  '/unsure',
  '/unsure?q=none',
  '/unsure?q=ab',
  '/unsure?q=',
  '/unsure/shown',
  '/unsure/shown?q=none',
  '/unsure/shown?q=ab',
  '/unsure/shown?q=%3Cx',
  '/chosen',
  '/chosen?n=4',
  '/early',
  '/early/given',
  '/early/apart',
  '/early/apart?q=x',
  '/early/apart?q=four',
  '/api/apart',
  '/api/apart?q=x',
  '/api/answers',
  '/api/choices',
  '/api/choices?q=no',
  '/api/choices?q=yes',
  '/api/choices?gone',
  '/api/answers?q=none',
  '/api/answers?q=later',
  '/api/answers?q=other',
  '/api/answers?q=some',
  '/api/answers?q=%22',
  '/api/answers?q=new',
  '/api/answers?q=old',
  '/api/answers?q=418',
  '/api/answers?q=away',
  '/api/answers?q=gone',
  '/api/answers?q=204',
  '/api/problems?q=a',
  '/api/problems?q=b',
  '/api/problems',
  '/api/problems?q=said',
  '/api/problems?q=odd',
  '/api/problems?q=given',
  '/address',
  '/address/deep/er?q=a&q=%C3%A9%3C&n=1',
  '/address/bare?n=%22',
  '/api/address?q=a%20b',
  '/early/kinds',
  '/early/kinds?q=admin',
  '/early/kinds?q=%3Ci',
  '/early/picked',
  '/early/picked?q=%3Cb',
  '/early/given?own&q=%3Cb',
  '/early?q=%3Cb&n=12',
  ...[
    '',
    '?stage=soon',
    '?stage=open',
    '?stage=over',
    '?stage=none',
    '?stage=open,soon,none',
    '?stage=over,none,none,none',
    '?stage=none,over,soon,none,open',
  ].map((query) => `/ways${query}`),
  '/tables/live',
]

/** The app says that it is another object than it is, or it gets to code without a form: JavaScript goes on with that. */
export const HANDLER_OTHERS = [
  '/api/answers?q=600',
  '/api/answers?q=304.5',
  '/api/answers?q=100',
  '/early/kinds?q=edit',
  '/ways?stage=open,soon,x',
  '/ways?stage=x,over,,%3C',
  ...[
    'list',
    'let',
    'a',
    'title',
    'show',
    'fallback',
    'and',
    'choice',
    'longer7',
    'sixsix',
    'five5',
    '!no',
  ].map((q) => `/early/apart?q=${encodeURIComponent(q)}`),
  ...['sealed', 'wrong', 'more', 'longer7', 'sixsix', '!no'].map(
    (q) => `/api/apart?q=${encodeURIComponent(q)}`,
  ),
]
