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
  // These stay JavaScript.
  'src/routes/stays/island/+page.tsx': `import { signal } from 'fyrqo'
function Count() {
  const n = signal(0)
  return <button onClick={() => n.value++}>{n}</button>
}
export default () => <Count />\n`,
  'src/routes/stays/waits/+page.tsx': `import { Suspense } from 'fyrqo'
export default () => <Suspense fallback={<i>…</i>}><b>1</b></Suspense>\n`,
  'src/routes/stays/browser/+page.tsx': `export const ssr = false
export default function Page() { return <b>1</b> }\n`,
  'src/routes/stays/both/+page.tsx': 'export default () => <b>page</b>\n',
  'src/routes/stays/both/+server.ts': "export const GET = () => new Response('endpoint')\n",
}

/** The pages that the program answers. */
export const PAGES = [
  '/',
  '/pages/form',
  '/pages/list',
  '/pages/of/[name]',
  '/pages/plain',
  '/pages/raw',
]

/** Why the others stay. */
export const PAGES_THAT_STAY = {
  '/stays/island': /line 6: The island `<Count>` has no Duoryn form yet/,
  '/stays/waits': /line 2: `<Suspense>` has no Duoryn form yet/,
  '/stays/browser': /the browser renders it/,
  '/stays/both': /a page and an endpoint at one address/,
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
    '/stays/island',
    '/stays/waits',
    '/stays/browser',
    '/stays/both',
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
