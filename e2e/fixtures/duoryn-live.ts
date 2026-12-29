/** Pages that are islands themselves, and code that reads the address of its request, for `e2e/duoryn-live.test.ts`. */

/** The files of the app. */
export const LIVE_FILES: Readonly<Record<string, string>> = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      strict: true,
      exactOptionalPropertyTypes: true,
      jsx: 'preserve',
      jsxImportSource: 'fyrqo',
      allowImportingTsExtensions: true,
      noEmit: true,
    },
  }),
  // As the starters have it: what the button does, only the browser knows.
  'src/routes/example/+page.tsx': `import { signal } from 'fyrqo'
export const head = { title: 'Typed API call' }
export default function Example() {
  const message = signal('')
  async function request() {
    try {
      const { greeting } = await import('../../lib/api.ts')
      message.value = await greeting('')
    } catch {
      message.value = 'The API is unavailable.'
    }
  }
  return (
    <>
      <h1>Try the API</h1>
      <button type="button" onClick={request}>Get a greeting</button>
      <p role="status">{message.value}</p>
    </>
  )
}
`,
  'src/lib/api.ts': `export const greeting = async (name: string): Promise<string> => \`Hello, \${name || 'you'}!\`\n`,
  'src/routes/shop/[kind]/[[size]]/+page.tsx': `import { computed, For, Show, signal } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { Count } from '../../../../components/Count.tsx'
export const loader = ({ params, url }: RequestContext<{ kind: string; size?: string }>) => ({
  kind: params.kind,
  names: (url.searchParams.get('names') ?? 'a,b').split(','),
  more: url.searchParams.has('more') ? { note: 'n&"' } : null,
})
export const head = ({ data }: { data: { kind: string } }) => ({ title: \`\${data.kind} shop\` })
export default function Shop({ data, params, url }: { data: { kind: string; names: string[]; more: { note: string } | null }; params: { kind: string; size?: string }; url: URL }) {
  const names = signal(data.names)
  const many = computed(() => names.value.length > 1)
  return (
    <main>
      <h1>{params.kind} {params.size ?? 'any'} {url.pathname}{url.search}</h1>
      <button type="button" onClick={() => { names.value = [...names.value, 'new'] }}>add</button>
      <ul><For each={names.value}>{(name) => <li>{name}</li>}</For></ul>
      <Show when={many.value} fallback={<i>one</i>}><b>many</b></Show>
      {data.more && <p>{data.more.note}</p>}
      <Count start={2} />
    </main>
  )
}
`,
  'src/components/Count.tsx': `import { signal } from 'fyrqo'
export function Count({ start }: { start: number }) {
  const count = signal(start)
  return <button class="count" type="button" onClick={() => { count.value++ }}>{count.value}</button>
}
`,
  'src/routes/plain/+page.tsx': `import { Count } from '../../components/Count.tsx'
export default ({ url }: { url: URL }) => <main><a href={url.href}>{url.origin}</a><Count start={1} /></main>
`,
  // Objects with more fields than what takes them says.
  'src/routes/wide/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import Fold from '../../components/Fold.tsx'
import { Line, Lines } from '../../components/Line.tsx'
interface Row { name: string }
export const loader = ({ url }: RequestContext) => {
  const q = url.searchParams.get('q')
  return { rows: [{ id: 1, name: 'a', price: 2.5 }, { id: 2, name: q ?? 'b', price: 3 }], last: q === null ? null : { id: 3, name: q, on: true }, q }
}
export default ({ data }: { data: { rows: Row[]; last: Row | null } }) => {
  const { rows } = data
  return (
    <main>
      {rows.map((row) => <Line line={row} />)}
      <Lines lines={rows} last={data.last} />
      {data.last && <Line line={data.last} />}
      <pre>{JSON.stringify(rows)}</pre>
      {rows.slice(0, 1).map((row) => <Fold line={row} />)}
    </main>
  )
}
`,
  'src/components/Line.tsx': `export const Line = ({ line }: { line: { name: string } }) => <p>{line.name}</p>
export const Lines = ({ lines, last }: { lines: readonly { name: string }[]; last: { name: string } | null }) => <ul>{lines.map((line) => <li>{line.name}</li>)}<li>{last?.name ?? 'none'}</li></ul>
`,
  'src/components/Fold.tsx': `import { signal } from 'fyrqo'
export default ({ line }: { line: { name: string } }) => {
  const shut = signal(false)
  return <button class="fold" type="button" onClick={() => { shut.value = !shut.value }}>{shut.value ? 'shut' : line.name}</button>
}
`,
  'public/favicon.ico': '',
  'src/routes/inside/+layout.tsx': `import type { JSX } from 'fyrqo'
export default ({ children }: { children: JSX.Element }) => <section><nav>n</nav>{children}</section>
`,
  'src/routes/inside/+page.tsx': `export default ({ url }: { url: URL }) => <p onClick={() => { console.log(url.href) }}>{url.searchParams.get('q')}</p>
`,
  'src/routes/address/[...rest]/+server.ts': `import type { RequestContext } from 'fyrqo/server'
import { json } from 'fyrqo/server'
export const GET = ({ url }: RequestContext) => json({ href: url.href, origin: url.origin, protocol: url.protocol, host: url.host, hostname: url.hostname, port: url.port, pathname: url.pathname, search: url.search })
`,
}

export const LIVE_PATHS = [
  '/example',
  '/example?q=%22x%22&y=<b>',
  '/shop/tea',
  '/shop/tea/large?names=a',
  '/shop/caf%C3%A9/%22%3Cb%3E?names=x,y,z&more',
  '/plain',
  '/plain?q=a&b="',
  '/wide',
  '/wide?q=%26',
  '/inside?q=<i>',
  '/inside',
  '/address/a',
  '/address/a?',
  '/address/a/b%20c?x=1&y=\'"',
] as const

/** What a visitor may send as the name of the site. An address writes some of them in another way. */
export const HOSTS = [
  'shop.example',
  'shop.example:3000',
  'shop.example:80',
  'shop.example:443',
  'SHOP.example',
  '127.0.0.1:8080',
  '127.1',
  '0x7f.0.0.1',
  '[::1]:3000',
  'a_b.example',
  'shop.example.',
] as const
