/**
 * Pages at a server in Duoryn (`duoryn-suite.ts`): each kind of value, attribute, component, layout and error that a page
 * can have in the program, and next to them the pages that stay JavaScript. Every answer is the one of the same app
 * without the program, to the byte.
 */

/** What the pages of these tests show. */
const LIB = `export interface Part { name: string; note?: string; size: number; inside: Part[] }
export const PARTS: Part[] = [
  { name: 'a <b> & "c"', size: 1, inside: [{ name: 'deep', note: "it's", size: 0.5, inside: [] }] },
  { name: '☕', note: '', size: -0, inside: [] },
]
export const money = (cents: number): string => (cents / 100).toFixed(2) + ' €'
`

const SHOWN = `import type { JSX } from 'fyrqo'
import { For, Show } from 'fyrqo'
import type { Part } from '../lib/parts'

export function Card({ title, level = 2, wide, children }: { title: string; level?: number; wide?: boolean; children?: JSX.Element }) {
  const shown = title.trim()
  return (
    <section class={['card', wide && 'wide', level > 2 ? 'deep' : '']} data-level={level} hidden={shown === ''}>
      <h2>{shown}</h2>
      {children}
    </section>
  )
}

/** It shows itself again for what is inside. */
export function Tree(props: { of: Part[] }) {
  return (
    <For each={props.of} fallback={<i>empty</i>}>
      {(part, i) => (
        <li title={part.note} style={{ '--size': part.size, fontWeight: i === 0 ? 'bold' : undefined }}>
          {i}: {part.name}
          <Show when={part.note} fallback="-">
            {(note) => <em>{note}</em>}
          </Show>
          <ul>
            <Tree of={part.inside} />
          </ul>
        </li>
      )}
    </For>
  )
}

export const Badge = (props: { text: string | null; count: number }) => (
  <span class={{ badge: true, many: props.count > 9 }} aria-hidden={props.count === 0}>
    {props.text ?? 'none'} {props.count}
  </span>
)
`

/** The files, by where the build has them answered. */
export const PAGE_FILES = {
  'src/lib/parts.ts': LIB,
  'src/components/Shown.tsx': SHOWN,
  'src/routes/pages/+layout.tsx': `import type { JSX } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
export const loader = ({ url }: RequestContext) => ({ shop: url.searchParams.get('shop') ?? 'Shop & Co' })
export const head = ({ data }: { data: { shop: string } }) => ({
  title: data.shop,
  description: 'Sells "everything"',
  meta: [{ property: 'og:site_name', content: data.shop }],
})
export default function Layout({ children, data }: { children: JSX.Element; data: { shop: string } }) {
  return (
    <div id="shop">
      <header>{data.shop}</header>
      <main>{children}</main>
    </div>
  )
}\n`,
  'src/routes/pages/plain/+page.tsx': `export default function Plain() {
  return (
    <>
      <h1>Plain &amp; simple</h1>
      <input type="checkbox" checked disabled={false} value="&quot;a&quot;" />
      <br />
      <svg viewBox="0 0 1 1"><path d="M0 0" /></svg>
      <label htmlFor="x" className="a">x</label>
      <textarea>{'<b>'}</textarea>
      text {'and'} {3} {true} {null} {undefined} {[1, 2, 3]} {['a', '<']}
    </>
  )
}\n`,
  'src/routes/pages/list/+page.tsx': `import { For } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { Badge, Card, Tree } from '../../../components/Shown'
import { money, PARTS, type Part } from '../../../lib/parts'
interface Data { parts: Part[]; q: string | null; count: number }
export const loader = async ({ url }: RequestContext): Promise<Data> => {
  const q = url.searchParams.get('q')
  if (q === 'none') return { parts: [], q, count: 0 }
  return { parts: PARTS, q, count: Number(url.searchParams.get('count') ?? '3') }
}
export const head = ({ data, url }: { data: Data; url: URL }) => {
  const said = data.q ?? 'all'
  return {
    title: \`\${said} — \${data.count}\`,
    meta: [{ name: 'robots', content: said }],
    links: [{ rel: 'canonical', href: url.pathname }],
  }
}
export default function List({ data, url }: { data: Data; url: URL }) {
  const prices = data.parts.map((part) => part.size * 100)
  return (
    <>
      <Card title={data.q ?? 'All'} wide={data.count > 3}>
        <ul>
          <Tree of={data.parts} />
        </ul>
      </Card>
      <Card title=" " level={3} />
      <Card title="Prices">
        <For each={prices}>{(cents, i) => <b data-i={i}>{money(cents)}</b>}</For>
        <Badge text={data.q} count={data.count} />
      </Card>
      {data.count > 5 && <p>many</p>}
      {data.count && <p>some</p>}
      {data.q || <p>no question</p>}
      {data.q === null ? 'nothing asked' : <q>{data.q}</q>}
      {data.parts.map((part) => (
        <p>{part.name.toUpperCase()}</p>
      ))}
      <a href={\`\${url.pathname}?q=\${encodeURIComponent('a b')}\`}>again</a>
    </>
  )
}\n`,
  'src/routes/pages/of/[name]/+page.tsx': `import { error, notFound, redirect, type RequestContext } from 'fyrqo/server'
export const loader = (ctx: RequestContext<'/pages/of/[name]'>) => {
  const { name } = ctx.params
  ctx.setHeader('x-name', name.length > 20 ? 'long' : 'short')
  if (name === 'none') throw notFound('No such name')
  if (name === 'taken') throw error(409, 'Taken')
  if (name === 'away') throw redirect('/pages/plain')
  if (name === 'broken') throw new Error('broken')
  if (name === 'mine') ctx.setHeader('x-mine', ctx.cookies.get('name') ?? '')
  if (name === 'kept') ctx.setHeader('cache-control', 'max-age=60')
  if (name === 'told') return { name: ctx.cookies.get('name') ?? 'nobody' }
  if (name === 'set') ctx.cookies.set('name', 'a')
  if (name === 'set-away') {
    ctx.cookies.set('name', 'b')
    ctx.cookies.set('other', 'c;', { maxAge: 5 })
    throw redirect('/é?name=' + encodeURIComponent('a/☕&(!)'), 307)
  }
  if (name === 'set-broken') {
    ctx.cookies.set('name', 'c')
    throw new Error('broken')
  }
  return { name }
}
export default function Of(props: { data: { name: string }; params: { name: string } }) {
  return (
    <p>
      {props.data.name} of {props.params.name}
    </p>
  )
}\n`,
  'src/routes/pages/form/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
export const action = async ({ request }: RequestContext) => ({ said: String((await request.formData()).get('said')) })
export const head = { title: 'A form', links: [{ rel: 'help', href: '/help?a&b' }] }
export default function Form({ form }: { form?: { said: string } }) {
  return (
    <form method="post">
      <input name="said" value={form?.said} />
    </form>
  )
}\n`,
  'src/routes/pages/raw/+page.tsx': `const HTML = '<b>bold</b>'
export default function Raw({ url }: { url: URL }) {
  const wide = url.searchParams.has('wide')
  return (
    <>
      <div innerHTML={HTML} />
      <x-chart data-points="1" open={wide} label={wide ? 'wide' : undefined} />
      <p aria-busy={wide} contenteditable={wide} tabindex={-1} class={wide ? 'w' : undefined}>
        {\`<\${url.search}>\`}
      </p>
      <a href={url.pathname} target={url.searchParams.get('target') ?? undefined}>x</a>
    </>
  )
}\n`,
  'src/components/Islands.tsx': `import { computed, effect, onMount, signal } from 'fyrqo'
import type { Line } from '../lib/lines.ts'
export const Row = ({ line, on }: { line: Line; on: boolean }) => (
  <li class={{ on }} title={line.name}>
    {line.name}: {line.count}
  </li>
)
export function Count(props: { start: number; label?: string | undefined }) {
  const n = signal(props.start)
  const twice = computed(() => n.value * 2)
  effect(() => {
    document.title = String(n.value)
  })
  onMount(() => {
    console.log('here')
  })
  const more = () => {
    n.value++
  }
  return (
    <button type="button" class="count" onClick={more} data-n={n}>
      {props.label ?? 'Count'} {n.value} / {twice.value} {n.value > 2 ? <b>many</b> : null}
    </button>
  )
}
export function Lines({ lines, first = '' }: { lines: Line[]; first?: string }) {
  const q = signal(first)
  const some = computed(() => lines.filter((line) => line.name.includes(q.value)))
  return (
    <div>
      <input value={q} onInput={(e) => { q.value = e.currentTarget.value }} />
      <ul>{some.value.map((line) => <Row line={line} on={line.name === q.value} />)}</ul>
      <Count start={some.value.length} />
      {some.value.length === 0 && <i>none</i>}
    </div>
  )
}
export default function Named(props: { of: { name: string } | null; list?: string[] | undefined; ok: boolean }) {
  const open = signal(props.ok)
  return <details open={open.value}>{props.of?.name}{props.list}</details>
}\n`,
  'src/lib/lines.ts': `export interface Line { name: string; count: number; note?: string | undefined }
export const LINES: Line[] = [
  { name: 'a "b" <c>', count: 1, note: "it's & so" },
  { name: 'é☕', count: 2.5 },
  { name: '', count: 0, note: undefined },
]\n`,
  'src/routes/islands/later/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import Named, { Count, Lines, Row } from '../../../components/Islands.tsx'
import { LINES } from '../../../lib/lines.ts'
export const loader = ({ url }: RequestContext) => ({
  q: url.searchParams.get('q') ?? '',
  start: Number(url.searchParams.get('start') ?? '1'),
  known: { name: 'n&' },
})
export default ({ data }: { data: { q: string; start: number; known: { name: string } } }) => (
  <main>
    <Count start={data.start} label={data.q || undefined} />
    <Count start={3} client:idle />
    {data.start > 1 && <Count start={data.start} client:interaction />}
    <ul>{LINES.map((line) => <Row line={line} on={line.name === data.q} />)}</ul>
    <Lines lines={LINES} first={data.q} client:visible />
    <Named of={data.known} ok={data.start === 1} list={[data.q, '&']} />
    <Named of={null} ok />
  </main>
)\n`,
  'src/routes/islands/load/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import { Count } from '../../../components/Islands.tsx'
import { Other } from '../../../components/Other.tsx'
export const loader = ({ url }: RequestContext) => ({ show: url.searchParams.get('show') ?? '' })
export const head = { title: 'Loads' }
export default ({ data }: { data: { show: string } }) => (
  <main>
    {data.show.includes('o') && <Other name={data.show} client:load />}
    {data.show.includes('c') && <Count start={1} client:load />}
    {data.show.includes('v') && <Count start={2} />}
    {data.show.includes('a') && <Other name="again" client:load />}
    <p>{data.show}</p>
  </main>
)\n`,
  'src/components/Flow.tsx': `import { batch, computed, For, type JSX, onCleanup, Show, signal, untrack } from 'fyrqo'
const Box = (props: { title: string; children?: JSX.Element }) => (
  <section title={props.title}>{props.children}</section>
)
export function Flow({ names, on }: { names: string[]; on: boolean }) {
  const open = signal(on)
  const all = signal(names)
  const long = computed(() => all.value.filter((name) => name.length > 1))
  const count = computed(() => long.value.length + 1)
  onCleanup(() => {
    open.value = false
  })
  const close = () => batch(() => {
    open.value = false
    all.value = []
  })
  return (
    <>
      <Show when={open.value} fallback={<i>shut</i>}><b>open</b> {count.value}</Show>
      <ul><For each={all.value}>{(name) => <li class={['row', name === 'b' && 'b']}>{name}</li>}</For></ul>
      <Box title={'t' + count.value}>{long.value.join('+')}{open.value && <u>!</u>}</Box>
      <Box title="none" />
      <p style={{ width: count.value + 'px', color: open.value ? 'red' : undefined }} hidden={!open.value}>
        a{' '}b{all.value[0]}
      </p>
      <button type="button" onClick={close} disabled={count.value === 1}>{untrack(() => all.value.length)}</button>
    </>
  )
}\n`,
  'src/components/Changes.tsx': `import { signal } from 'fyrqo'
export function Changes({ to }: { to: number }) {
  const n = signal(1)
  let seen = 0
  for (let i = 0; i < to; i++) seen += i
  if (to === 7) return null
  return <p onClick={() => { n.value++ }}>{n.value}, {n.peek()}, {seen}</p>
}\n`,
  'src/components/Fold.tsx': `import { type JSX, signal } from 'fyrqo'
export function Fold(props: { shut?: boolean; title?: string; children?: JSX.Element }) {
  const open = signal(!props.shut)
  return (
    <section onClick={() => { open.value = !open.value }}>
      <h2>{props.title ?? 'Fold'}</h2>
      {open.value && props.children}
    </section>
  )
}
export function Twice(props: { children?: JSX.Element; name: string }) {
  const n = signal(0)
  return <p onClick={() => { n.value++ }} title={props.name}>{props.children}{n.value}{props.children}</p>
}
export const Always = (props: { q: string }) => <em>{props.q}</em>
export const Never = (_props: { q: string }) => null
\n`,
  'src/routes/islands/children/+page.tsx': `import { Always, Fold, Twice } from '../../../components/Fold.tsx'
import { Other } from '../../../components/Other.tsx'
export default ({ url }: { url: URL }) => {
  const q = url.searchParams.get('q') ?? ''
  const shut = url.searchParams.has('shut')
  return (
    <main>
      <Fold shut={shut} title={q}><b>one</b></Fold>
      <Fold>text é ☕</Fold>
      <Fold shut={shut} client:load>a <i>{q}</i> {q} {q !== '' && <u>c</u>}</Fold>
      <Fold title="o"><Other name={q} client:idle /></Fold>
      <Fold><Always q={q} /></Fold>
      <Fold title="same"><>same</></Fold>
      <Twice name={q}><b>{q}</b></Twice>
      <Twice name="">x</Twice>
      <Fold><Fold title="in"><b>deep</b></Fold></Fold>
      <Fold />
    </main>
  )
}\n`,
  'src/routes/islands/maybe/+page.tsx': `import { Fold, Twice } from '../../../components/Fold.tsx'
export default ({ url }: { url: URL }) => {
  const q = url.searchParams.get('q') ?? ''
  const open = url.searchParams.has('open')
  const names = (url.searchParams.get('names') ?? '').split(',').filter((name) => name !== '')
  const user = open ? { name: q } : undefined
  return (
    <main>
      <Fold title="flag">{open && <b>{q}</b>}</Fold>
      <Fold title="text">{q && <b>{q}</b>}</Fold>
      <Fold title="object">{user && <b>{user.name}</b>}</Fold>
      <Fold title="null">{open ? <b>1</b> : null}</Fold>
      <Fold title="undefined">{open ? undefined : <i>{q}</i>}</Fold>
      <Fold title="deep">{open ? (q !== '' && <b>{q}</b>) : <i>no</i>}</Fold>
      <Fold title="either">{open ? <b>1</b> : <i>2</i>}</Fold>
      <Fold title="two">{open && q !== '' && <b>{q}</b>}</Fold>
      <Fold title="rows">{names.map((name) => <li>{name}</li>)}</Fold>
      <Fold title="same" client:load>{open && <>same</>}</Fold>
      <Fold title="never">{null}</Fold>
      <Twice name="flag">{!open && <b>{q}</b>}</Twice>
    </main>
  )
}\n`,
  'src/components/Raw.tsx': `import { signal } from 'fyrqo'
export function Raw(props: { html: string }) {
  const html = signal(props.html)
  return <div innerHTML={html.value} onClick={() => { html.value = '' }} />
}\n`,
  'src/routes/islands/flow/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import { Flow } from '../../../components/Flow.tsx'
export const loader = ({ url }: RequestContext) => ({ names: (url.searchParams.get('names') ?? '').split(',').filter((name) => name !== ''), on: url.searchParams.has('on') })
export default ({ data }: { data: { names: string[]; on: boolean } }) => <Flow names={data.names} on={data.on} client:load />\n`,
  'src/lib/title.ts': `export function follow(text: () => string) { document.title = text() }
export function mount() {
  if (!document.body) return
  follow(() => document.title)
  return () => follow(() => '')
}\n`,
  // Functions on tags, signals in an object, and code that only a browser runs in a file of its own.
  'src/components/Read.tsx': `import { onMount, type ReadonlySignal, signal } from 'fyrqo'
import { follow, mount } from '../lib/title.ts'
const PATHS = { up: 'M1 2', down: 'M2 1' }
const Name = ({ name, open }: { name: ReadonlySignal<string>; open: ReadonlySignal<boolean> }) => (
  <i hidden={open} title={name}>{name} {name.value} {name.peek().length}</i>
)
export function Read({ name, open }: { name: string; open: boolean }) {
  const ui = { name: signal(name), open: signal(open), sheet: signal<{ title: string; body: () => string } | null>(null) }
  onMount(mount)
  onMount(() => { follow(() => ui.name.value) })
  return (
    <section data-name={() => ui.name.value} class={() => (ui.open.value ? 'open' : undefined)} hidden={() => !ui.name.value}>
      a{() => ui.name.value}b{() => 'c'}
      {() => {
        const text = ui.name.value
        if (text === 'none') return null
        return ui.open.value ? <b title={() => text}>{() => text}</b> : <i>{text.length}</i>
      }}
      <path d={PATHS[open ? 'up' : 'down']} />
      <Name name={ui.name} open={ui.open} />{ui.name}
      <button type="button" onClick={() => { ui.name.value = 'new' }}>{() => (ui.sheet.value ? ui.sheet.value.body() : 'set')}</button>
    </section>
  )
}\n`,
  'src/routes/islands/read/+page.tsx': `import { Read } from '../../../components/Read.tsx'
export default ({ url }: { url: URL }) => <main><Read name={url.searchParams.get('name') ?? ''} open={url.searchParams.has('open')} client:load /></main>\n`,
  'src/routes/islands/changes/+page.tsx': `import { Changes } from '../../../components/Changes.tsx'
export default ({ url }: { url: URL }) => <main><Changes to={Number(url.searchParams.get('to'))} /></main>\n`,
  'src/routes/islands/raw/+page.tsx': `import { Raw } from '../../../components/Raw.tsx'
export default ({ url }: { url: URL }) => (
  <main>
    {url.searchParams.has('island') && <Raw html={url.searchParams.get('html') ?? ''} client:load />}
    <div innerHTML={url.searchParams.get('html') ?? '<b>1</b>'} />
    <p innerHTML="<b>1 &amp; 2</b>" />
    <p textContent="a < b" />
  </main>
)\n`,
  'src/components/Other.tsx': `import { signal } from 'fyrqo'
export function Other({ name }: { name: string }) {
  const on = signal(false)
  return <button type="button" onClick={() => { on.value = !on.value }}>{on.value ? 'on' : 'off'} {name}</button>
}\n`,
  'src/routes/pages/browser/+page.tsx': `export const ssr = false
export default function Page() { return <b>1</b> }\n`,
  // These stay JavaScript.
  'src/routes/stays/children/+page.tsx': `import { Fold } from '../../../components/Fold.tsx'
const Half = ({ on }: { on: boolean }) => on ? <b>1</b> : null
export default ({ url }: { url: URL }) => <Fold><Half on={url.search === ''} /></Fold>\n`,
  'src/routes/stays/waits/+page.tsx': `import { Suspense } from 'fyrqo'
const later = async () => 1
const Late = async () => {
  const n = await later()
  return <b>{n}</b>
}
export default () => <Suspense fallback={<i>…</i>}><Late /></Suspense>\n`,
  'src/routes/pages/both/+page.tsx': 'export default () => <b>page</b>\n',
  'src/routes/pages/both/+server.ts': "export const GET = () => new Response('endpoint')\n",
}

/** The pages that the program answers. */
export const PAGES = [
  '/',
  '/islands/changes',
  '/islands/children',
  '/islands/maybe',
  '/islands/flow',
  '/islands/later',
  '/islands/load',
  '/islands/raw',
  '/islands/read',
  '/pages/both',
  '/pages/both (the endpoint)',
  '/pages/browser',
  '/pages/form',
  '/pages/list',
  '/pages/of/[name]',
  '/pages/plain',
  '/pages/raw',
]

/** Why the others stay. */
export const PAGES_THAT_STAY = {
  '/stays/children': /line 3: An island with children that may be nothing has no Duoryn form yet/,
  '/stays/waits': /line 7: Visitors see the `\+loading` page or the `fallback` of a `<Suspense>`/,
}

const html = { accept: 'text/html,*/*;q=0.8' }

/** Requests that both servers answer alike. */
export const PAGE_CASES: [string, RequestInit?][] = [
  ...[
    '/pages/plain',
    '/pages/plain?shop=%3Cb%3E%22%27%26',
    '/pages/list',
    '/pages/list?q=',
    '/pages/list?q=none',
    '/pages/list?q=%3Cscript%3E&count=0',
    '/pages/list?count=12.5',
    '/pages/list?count=NaN',
    '/pages/list?count=1e21&q=%E2%98%95',
    '/pages/form',
    '/pages/raw',
    '/pages/raw?wide&target=_blank',
    '/pages/raw?target=%22%3E',
    ...[
      'a',
      'none',
      'taken',
      'away',
      'broken',
      'kept',
      'told',
      'set',
      'set-away',
      'set-broken',
      '%3Cb%3E',
      '%F0%9F%8E%89',
    ].map((name) => `/pages/of/${name}`),
    '/pages/of',
    '/pages/plain/',
    '/pages//plain',
    '/islands/later',
    '/islands/later?q=a&start=3',
    '/islands/later?q=%3C%22&start=-0.5',
    '/islands/later?start=NaN',
    '/islands/load',
    '/islands/load?show=o',
    '/islands/load?show=v',
    '/islands/load?show=ca',
    '/islands/load?show=ocva',
    '/islands/flow',
    '/islands/flow?on&names=a,b,%3Clong%3E',
    '/islands/changes',
    '/islands/changes?to=3',
    '/islands/changes?to=7',
    '/islands/read',
    '/islands/read?name=none&open',
    '/islands/read?name=%3Ca%3E%22&open',
    '/islands/read?name=a',
    '/islands/raw',
    '/islands/raw?island&html=%3Ci%3E%22',
    '/islands/raw?html=%3Cfyrqo-island+data-c=%22',
    '/islands/raw?island&html=%3Cfyrqo-island+data-c=%22',
    '/islands/children',
    '/islands/children?shut&q=%3Cb%3E',
    '/islands/maybe',
    '/islands/maybe?open',
    '/islands/maybe?q=%3Cb%3E&names=a',
    '/islands/maybe?open&q=%C3%A9%E2%98%95&names=a,b,%3Cc%3E',
    '/islands/children?q=%C3%A9%E2%98%95%F0%9F%8E%89',
    '/stays/children',
    '/stays/children?a',
    '/stays/waits',
    '/pages/browser',
    '/pages/both',
  ].flatMap((path): [string, RequestInit?][] => [[path, { headers: html }], [path]]),
  ['/pages/of/told', { headers: { ...html, cookie: 'name=%3Ci%3E' } }],
  ['/pages/of/kept', { headers: { ...html, cookie: 'name=b' } }],
  // A header that is made of a cookie: the answer is the visitor's own.
  ['/pages/of/mine', { headers: { ...html, cookie: 'name=b' } }],
  ['/pages/of/mine'],
  ['/pages/plain', { method: 'HEAD', headers: html }],
  ['/pages/plain', { method: 'POST', headers: html }],
  ['/pages/form', { method: 'POST', headers: html, body: new URLSearchParams({ said: '"é"' }) }],
  ['/pages/plain', { headers: { accept: 'application/json' } }],
]
