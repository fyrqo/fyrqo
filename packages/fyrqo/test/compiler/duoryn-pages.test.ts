/**
 * The pages of a server in Duoryn (`compiler/duoryn/page-part.ts`, `markup.ts`): what each form of a page becomes, and why
 * another one stays JavaScript. `e2e/duoryn-main.test.ts` asks the real program and Bun for the same pages.
 */
import { expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import { duorynServer } from '../../src/compiler/duoryn/module.ts'

const root = resolve(import.meta.dir, '../..')
const TYPES =
  "import type { JSX } from 'fyrqo'\nimport type { RequestContext } from 'fyrqo/server'\n"

interface Made {
  code: string
  /** The line and the reason of what stays JavaScript. */
  why: string | undefined
}

/** What the compiler makes of these pages, which it is asked about at once. */
async function pages(sources: readonly string[]): Promise<Made[]> {
  const files = sources.map((source, i) => [join(root, `page-${i}.tsx`), TYPES + source] as const)
  const made = await duorynServer(root, new Map(), async () => [], {
    files: new Map(
      files.map(([file, text]) => [
        file,
        {
          kind: 'page' as const,
          loader: text.includes('const loader'),
          head: text.includes('const head = ('),
          text,
        },
      ]),
    ),
    routes: files.map(([page]) => ({ page, layouts: [] })),
  })
  return files.map(([file]) => {
    const error = made.stays.find((e) => e.file === file)
    const name = made.endpoints.find((e) => e.file === file)?.name
    const code = made.code.split('\n\n').find((part) => part.includes(`fn ${name}(`)) ?? ''
    return { code, why: error && `${error.line - 2}: ${error.reason}` }
  })
}

const page = (body: string, before = ''): string =>
  `${before}export default function Page({ url }: { url: URL }) { const q = url.searchParams.get('q')
return ${body} }`

test('a page is written into one text, where each part belongs', async () => {
  const forms: Record<string, [source: string, ...has: string[]]> = {
    'a text of the page itself': [page('<b title="&quot;">a &amp; b</b>'), '&amp;'],
    'a value': [page("<b>{q ?? 'none'}</b>"), 'js_html('],
    'a number, which has nothing to escape': [page('<b>{url.pathname.length}</b>'), '+= intText('],
    'one side of a condition': [page("<b>{q === 'a' && <i>x</i>}</b>"), '"<i>x</i>"'],
    'both sides': [page("<b>{q === 'a' ? <i>x</i> : 'y'}</b>"), '} else {', '"y"'],
    'a class that depends on something': [
      page("<b class={['a', q === 'b' && 'b', q === 'c' ? 'c' : 'd']} />"),
      '" class=\\""',
      '" b"',
      '" c"',
      '" d"',
    ],
    'classes of which none is sure': [page("<b class={[q === 'b' && 'b', q]} />"), '.filter('],
    'an attribute without a value': [page("<input disabled={q === 'a'} />"), '" disabled"'],
    'a list': [page("<ul>{['a', 'b'].map((one) => <li>{one}</li>)}</ul>"), 'for ', '"<li>"'],
    'the query as it was sent': [page('<b>{url.search}</b>'), 'askedSearch()'],
    'a component with children': [
      page(
        '<Box name="a"><i>1</i></Box>',
        'function Box(p: { name: string; children?: JSX.Element }) { return <p title={p.name}>{p.children}</p> }\n',
      ),
      'f_Box(',
      '"<i>1</i>"',
    ],
    'an app that has a type with the name of one of the browser': [
      page(
        '<Name of={{ name: q ?? "" }} />',
        'interface Node { name: string }\nfunction Name(p: { of: Node }) { return <b>{p.of.name}</b> }\n',
      ),
      'f_Name(',
    ],
    'a head that depends on the request': [
      `export const loader = ({ url }: RequestContext) => ({ name: url.searchParams.get('q') ?? 'a' })
export const head = ({ data }: { data: { name: string } }) => ({ title: data.name, meta: [{ name: 'a', content: data.name }] })
export default ({ data }: { data: { name: string } }) => <b>{data.name}</b>`,
      'title: Some(',
      '<meta name=',
    ],
    'a loader that names parts of its request': [
      `export const loader = ({ params: { id }, url: { pathname, searchParams }, cookies }: RequestContext) =>
  ({ all: \`\${id ?? ''}\${pathname}\${searchParams.get('a')}\${cookies.get('b')}\` })
export default ({ data }: { data: { all: string } }) => <b>{data.all}</b>`,
      'askedParam(_ctx, "id")',
      '_ctx.path',
      'askedQuery("a")',
      'askedCookie("b")',
    ],
    'a loader that sends its visitor away': [
      `import { redirect } from 'fyrqo/server'
export const loader = ({ url }: RequestContext) => { if (url.searchParams.has('q')) throw redirect('/a?' + encodeURIComponent('é'), 307); return { a: 1 } }
export default ({ data }: { data: { a: number } }) => <b>{data.a}</b>`,
      '"\\u0005307 "',
      'js_uri(',
    ],
  }
  const made = await pages(Object.values(forms).map(([source]) => source))
  for (const [i, [name, [, ...has]]] of Object.entries(forms).entries()) {
    expect(made[i]?.why, name).toBeUndefined()
    for (const part of has) expect(made[i]?.code, name).toContain(part)
  }
}, 30_000)

test('a page that needs more stays JavaScript, with the line and the reason', async () => {
  const forms: Record<string, [source: string, why: RegExp]> = {
    'an island': [
      `import { signal } from 'fyrqo'
function Count() { const n = signal(0); return <button onClick={() => n.value++}>{n}</button> }
export default () => <Count />`,
      /^3: The island `<Count>` has no Duoryn form yet/,
    ],
    Suspense: [
      "import { Suspense } from 'fyrqo'\nexport default () => <Suspense fallback={<i>…</i>}><b>1</b></Suspense>",
      /^2: `<Suspense>` has no Duoryn form yet/,
    ],
    'attributes that are spread': [
      page("<b {...{ title: 'a' }}>x</b>"),
      /^2: .*has no Duoryn form/,
    ],
    'a component of a package': [
      'import { Link } from \'fyrqo\'\nexport default () => <Link href="/a">a</Link>',
      /^2: /,
    ],
    'the text of an element': [page('<b title={String(<i>1</i>)}>x</b>'), /^2: /],
    'a redirect that something catches': [
      `import { redirect } from 'fyrqo/server'
export const loader = () => { try { throw redirect('/a') } catch { return { a: 1 } } }
export default ({ data }: { data: { a: number } }) => <b>{data.a}</b>`,
      /^2: Throw `new Error/,
    ],
  }
  const made = await pages(Object.values(forms).map(([source]) => source))
  for (const [i, [name, [, why]]] of Object.entries(forms).entries())
    expect(made[i]?.why ?? 'compiled', name).toMatch(why)
}, 30_000)
