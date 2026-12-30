/**
 * The pages of a server in Duoryn (`compiler/duoryn/page-part.ts`, `markup.ts`): what each form of a page becomes, and why
 * another one stays JavaScript. `e2e/duoryn-main.test.ts` asks the real program and Bun for the same pages.
 */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { duorynServer } from '../../src/compiler/duoryn/serve.ts'
import type { Asks } from '../../src/compiler/duoryn/server-text.ts'
import { typedApp } from '../cli/fixtures/app.ts'
import { oneLanguage } from '../cli/fixtures/speech.ts'

const { root, remove } = typedApp()
afterAll(remove)
const TYPES =
  "import type { JSX } from 'fyrqo'\nimport type { RequestContext } from 'fyrqo/server'\n"

interface Made {
  code: string
  /** The line and the reason of what stays JavaScript. */
  why: string | undefined
}

/** What the compiler makes of these pages, which it is asked about at once. */
async function pages(sources: readonly string[], asks: Asks = {}): Promise<Made[]> {
  const files = sources.map(
    (source, i) => [join(root, `src/routes/p${i}/+page.tsx`), TYPES + source] as const,
  )
  const all = {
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
    urls: () => '/_fyrqo/page.js',
  }
  const made = await duorynServer(root, new Map(), async () => [], all, {
    speech: oneLanguage,
    ...asks,
  })
  return files.map(([file]) => {
    const error = made.stays.find((e) => e.file === file)
    const name = made.endpoints.find((e) => e.file === file)?.name
    const code = made.code.split('\n\n').find((part) => part.includes(`fn ${name}(`)) ?? ''
    return { code, why: error && `${error.line - 2}: ${error.reason}` }
  })
}

/** A page with a card for each of `icons`, or `''` for one that has none. */
const cards = (body: string, icons: readonly string[], props = 'props'): string =>
  page(
    `<div>${icons.map((icon) => `<Card${icon && ` icon={${icon}}`} />`).join('')}</div>`,
    `const Card = (${props}: { icon?: JSX.Element }) => ${body}\n`,
  )

test('whether an element is there is asked where an empty text says it', async () => {
  const icons = ['<b>x</b>', 'q ? <b>{q}</b> : undefined', '']
  const all = await Promise.all([
    pages([cards('<p>{props.icon ?? <i>none</i>}</p>', icons)]),
    pages([cards('<p>{icon}</p>', icons, '{ icon = <i>none</i> }')]),
    pages([cards('<p>{props.icon === undefined ? 1 : 2}</p>', icons)]),
    pages([cards('<p>{props.icon == null ? 1 : 2}</p>', [...icons, 'null'])]),
    pages([cards('<p>{props.icon ? 1 : 2}</p>', [...icons, 'null', "''", 'q && <b/>'])]),
  ])
  for (const [made] of all) expect(made?.why).toBeUndefined()
})

test('the JavaScript answers where an empty text may be one of several things', async () => {
  const all = await Promise.all([
    pages([cards('<p>{icon}</p>', ['', 'null'], '{ icon = <i>none</i> }')]),
    pages([cards('<p>{props.icon === undefined ? 1 : 2}</p>', ['', 'null'])]),
    pages([cards('<p>{props.icon === null ? 1 : 2}</p>', ['', 'null'])]),
    pages([cards('<p>{props.icon ?? 1}</p>', ['', "''"])]),
    pages([cards('<p>{props.icon ? 1 : 2}</p>', ['', '<></>'])]),
    pages([cards('<p>{props.icon ? 1 : 2}</p>', ['', '[]'])]),
    pages([cards('<p>{props.icon ? 1 : 2}</p>', ['', 'true'])]),
  ])
  for (const [made] of all) expect(made?.why).toContain('An element is a text in Duoryn')
})

const page = (body: string, before = ''): string =>
  `${before}export default function Page({ url }: { url: URL }) { const q = url.searchParams.get('q')
return ${body} }`

/** An island, in one line. */
const COUNT = `import { signal } from 'fyrqo'
function Count(p: { of: number; children?: JSX.Element }) { const n = signal(p.of); return <button onClick={() => n.value++}>{n.value}{p.children}</button> }
`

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
    'an island': [
      `${COUNT}export default () => <main><Count of={2} client:load />{[1].map((of) => <Count of={of} />)}</main>`,
      // It is called in the form that has the marks of the browser.
      'f_Countu2b_live(',
      '"<fyrqo-island data-c=\\"/_fyrqo/page.js\\" data-e=\\"Count\\" data-p=\\""',
      ' data-s=\\"load\\">',
    ],
    'an island with children': [
      `${COUNT}export default () => <Count of={1}><b>1</b></Count>`,
      '"<!--{-->"',
      'islandChildren(',
    ],
    'a loader that sends its visitor away': [
      `import { redirect } from 'fyrqo/server'
export const loader = ({ url }: RequestContext) => { if (url.searchParams.has('q')) throw redirect('/a?' + encodeURIComponent('é'), 307); return { a: 1 } }
export default ({ data }: { data: { a: number } }) => <b>{data.a}</b>`,
      '"\\u0005307 "',
      'js_uri(',
    ],
    'an island whose child may be nothing': [
      `${COUNT}export default ({ url }: { url: URL }) => <Count of={1}>{url.search === '' ? <b>1</b> : null}</Count>`,
      '= "null"',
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
    'an island whose child is a component that may draw nothing': [
      `${COUNT}const Half = ({ on }: { on: boolean }) => on ? <b>1</b> : null\nexport default ({ url }: { url: URL }) => <Count of={1}><Half on={url.search === ''} /></Count>`,
      /^4: An island with children that may be nothing has no Duoryn form yet/,
    ],
    'an island whose start is worked out': [
      `${COUNT}export default ({ url }: { url: URL }) => <Count of={1} client:load={url.search === ''} />`,
      /^3: `client:load` has no Duoryn form yet/,
    ],
    Await: [
      "import { Await } from 'fyrqo'\nconst later = async () => 1\nexport default () => <Await value={later()}>{(n) => <b>{n}</b>}</Await>",
      /^3: `<Await>` has no Duoryn form yet/,
    ],
    'a component that waits in a Suspense': [
      "import { Suspense } from 'fyrqo'\nconst later = async () => 1\nconst Late = async () => { const n = await later(); return <b>{n}</b> }\nexport default () => <Suspense fallback={<i>…</i>}><p><Late /></p></Suspense>",
      /^4: Visitors see the `\+loading` page or the `fallback` of a `<Suspense>`/,
    ],
    'a Suspense in an island': [
      'import { Suspense, signal } from \'fyrqo\'\nconst Count = () => { const n = signal(0); return <button onClick={() => n.value++}><Suspense fallback="…">{n.value}</Suspense></button> }\nexport default () => <Count client:load />',
      /`<Suspense>` in an island has no Duoryn form yet/,
    ],
    'attributes that are spread': [
      page("<b {...{ title: 'a' }}>x</b>"),
      /^2: .*has no Duoryn form/,
    ],
    'a component of a package': [
      'import { Image } from \'fyrqo\'\nexport default () => <Image src="/a.png" alt="" />',
      /^2: /,
    ],
    'a local function without a form that the page calls through another one': [
      `export default () => {
  const less = (t: string): string => (t ? more(t.slice(1)) : '')
  const more = (t: string): string => less(t)
  const last = (t: string): string => less(t) + '!'
  return <b onClick={() => last('b')}>{last('a')}</b>
}`,
      /^3: .*functions in another one that call each other/,
    ],
    'the text of an element': [page('<b title={String(<i>1</i>)}>x</b>'), /^2: /],
    'a redirect that something catches': [
      `import { redirect } from 'fyrqo/server'
export const loader = () => { try { throw redirect('/a') } catch { return { a: 1 } } }
export default ({ data }: { data: { a: number } }) => <b>{data.a}</b>`,
      /^2: `loader` .* Throw `new Error/,
    ],
  }
  const made = await pages(Object.values(forms).map(([source]) => source))
  for (const [i, [name, [, why]]] of Object.entries(forms).entries())
    expect(made[i]?.why ?? 'compiled', name).toMatch(why)
}, 30_000)

/** A page with a loader that sets a header. */
const setting = (name: string, value: string): string =>
  `export const loader = (ctx: RequestContext) => { ctx.setHeader('${name}', '${value}'); return { a: 1 } }
export default ({ data }: { data: { a: number } }) => <b>{data.a}</b>`

test('a local function without a form does not matter when only code for the browser calls it', async () => {
  const [made] = await pages([
    `export default () => {
  const less = (t: string): string => (t ? more(t.slice(1)) : '')
  const more = (t: string): string => less(t)
  const last = (t: string): string => less(t) + '!'
  return <b onClick={() => last('b')}>a</b>
}`,
  ])
  expect(made?.why).toBeUndefined()
}, 30_000)

test('with `security.report`, only what can change no script and no compared header is compiled', async () => {
  const compared = new Set(['x-frame-options'])
  const forms: Record<string, [source: string, expected: string | RegExp]> = {
    'a page without scripts': [page('<b>{q}</b>'), 'js_html'],
    'raw HTML, looked at while the page is made': [
      page('<b innerHTML={q ?? ""} />'),
      'js_raw_script(',
    ],
    'a header that nobody compares': [setting('x-shop', '1'), '"x-shop"'],
    'a script of its own': [page('<b innerHTML="<SCRIPT>1</SCRIPT>" />'), /^2: .*scripts/],
    'a header that is compared': [setting('x-frame-options', 'DENY'), /`x-frame-options`/],
  }
  const sources = Object.values(forms).map(([source]) => source)
  const [made, without] = [await pages(sources, { compared }), await pages(sources)]
  for (const [i, [name, [, expected]]] of Object.entries(forms).entries()) {
    if (typeof expected === 'string') expect(made[i]?.code, name).toContain(expected)
    else expect(made[i]?.why ?? 'compiled', name).toMatch(expected)
    // An app that reports nothing pays nothing for it.
    expect(without[i]?.why, name).toBeUndefined()
    expect(without[i]?.code, name).not.toContain('js_raw_script(')
  }
}, 30_000)

test('a page that is an island stands in one, with what every page is given', async () => {
  const button = '<button onClick={() => console.log(1)}>x</button>'
  const loader = 'export const loader = () => ({ n: 1, more: true })\n'
  const forms = {
    'by its name': `export default function Shop() { return ${button} }`,
    'without a name': `export default () => ${button}`,
    'with less in its type than the loader gives': `${loader}export default ({ data }: { data: { n: number } }) => <button onClick={() => {}}>{data.n}</button>`,
  }
  const [named, unnamed, less] = await pages(Object.values(forms))
  expect([named?.why, unnamed?.why, less?.why]).toEqual([undefined, undefined, undefined])
  expect(named?.code).toContain('data-e=\\"Shop\\"')
  // The browser's code has it by this name.
  expect(unnamed?.code).toContain('data-e=\\"DefaultIsland\\"')
  expect(unnamed?.code).toContain('data-s=\\"load\\" data-u=\\"1\\"')
  expect(less?.code).toContain('\\"more\\":')
})

test('the action of a page ends with an answer, or with data for whoever draws the page', async () => {
  const plain = 'export default function Page() { return <b>in</b> }'
  const of = async (action: string, asks: Asks = { actions: true }, page = plain) => {
    const file = join(root, 'src/routes/login/+page.tsx')
    const text = `${TYPES}import { error, redirect } from 'fyrqo/server'\nimport { route, s } from 'fyrqo/openapi'
${action}\n${page}`
    const all = {
      files: new Map([[file, { kind: 'page' as const, loader: false, head: false, text }]]),
      routes: [{ page: file, layouts: [] }],
      urls: () => '',
    }
    const made = await duorynServer(root, new Map(), async () => [], all, {
      speech: oneLanguage,
      ...asks,
    })
    const one = made.endpoints.find((e) => e.action)
    const code = made.code.split('\n\n').find((part) => part.includes(`fn ${one?.name}(`)) ?? ''
    // The page is the program's in any case.
    expect(made.endpoints.some((e) => e.method === 'GET')).toBe(true)
    const after = made.endpoints.find((e) => e.after)?.inputs.map(({ part }) => part)
    const drawn = made.drawn?.[0]?.reason
    return { code, method: one?.method, why: made.stays[0]?.reason, after, drawn }
  }
  const action = (body: string): string =>
    `export const action = async ({ request, params }: RequestContext) => {\n${body}\n}`
  const form = "const form = await request.formData()\nconst name = form.get('name')"

  const both = await of(
    action(`${form}\nif (name === 'a') return redirect('/in')\nreturn { name: String(name) }`),
  )
  expect(both).toMatchObject({ method: 'POST', why: undefined })
  expect(both.code).toContain('return Ok((redirected(')
  expect(both.code).toContain(String.raw`return Err("\u0006" + `)
  const sides = await of(
    action(
      `${form}\nreturn name === 'a' ? redirect('/in') : name === 'b' ? error(403, 'no') : undefined`,
    ),
  )
  expect(sides.why).toBeUndefined()

  // JSON would bring something else to the page.
  const refused: Record<string, string> = {
    Date: 'return { at: new Date(0) }',
    'a list with `undefined`':
      "return { all: [params.id, 'a'].map((one) => (one === 'a' ? undefined : one)) }",
  }
  for (const [what, body] of Object.entries(refused))
    expect((await of(action(body))).why).toContain(`${what} in what an action gives its page`)
  const checked =
    'export const action = route({ body: s.object({ name: s.string() }) }, (_ctx, { body }) => ({ hello: body.name }))'
  expect((await of(checked)).why).toContain('route(…)')
  // A server that draws the pages itself runs their actions.
  expect(await of(action('return { a: 1 }'), {})).toEqual({
    code: '',
    method: undefined,
    why: undefined,
    after: undefined,
    drawn: undefined,
  })

  // The page behind it takes what the action gave, where it names that.
  const gives = action('return { name: params.id }')
  const shown = (props: string, body: string): Promise<Awaited<ReturnType<typeof of>>> =>
    of(
      gives,
      { actions: true },
      `export default (${props}: { form?: { name: string | undefined } }) => ${body}`,
    )
  expect((await of(gives)).after).toEqual([])
  expect((await shown('{ form }', '<b>{form?.name}</b>')).after).toEqual(['form'])
  expect((await shown('props', '<b>{props.form?.name}</b>')).after).toEqual(['form'])
  // One that it can't take keeps nothing else to the JavaScript.
  const other = await of(
    gives,
    { actions: true },
    'export default ({ form }: { form?: Date }) => <b>{form?.getTime()}</b>',
  )
  expect(other).toMatchObject({ method: 'POST', why: undefined, after: undefined })
  expect(other.drawn).toBeDefined()
}, 60_000)

test('an answer that a loader returns is thrown, and is no part of its data', async () => {
  const of = (loader: string): string =>
    `import { notFound, redirect } from 'fyrqo/server'\nexport const loader = ${loader}\nexport default ({ data }: { data: { a: number } }) => <p>{data.a}</p>\n`
  const ctx = '({ url }: RequestContext)'
  const [some, either, tried] = await pages([
    of(`${ctx} => { if (url.search) return redirect('/new'); return { a: 1 } }`),
    of(`${ctx} => (url.search ? notFound() : { a: 1 })`),
    of(
      `${ctx} => { try { if (url.search) return redirect('/new') } catch { return { a: 2 } } return { a: 1 } }`,
    ),
  ])
  expect([some?.why, either?.why]).toEqual([undefined, undefined])
  // What is returned in a `try` goes past its `catch`, and what is thrown would not.
  expect(tried?.why).toContain('a union of different kinds')
})
