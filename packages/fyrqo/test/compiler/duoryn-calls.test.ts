/**
 * Calls to other servers in endpoints and pages that are compiled to Duoryn (`compiler/duoryn/outside.ts`, `deeds.ts`):
 * what each form becomes, and when it has to stay JavaScript. `e2e/duoryn-calls.test.ts` asks the real program and Bun.
 */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { duorynServer } from '../../src/compiler/duoryn/serve.ts'
import { typedApp } from '../cli/fixtures/app.ts'

const { root, remove } = typedApp()
afterAll(remove)
const TYPES =
  "import { json } from 'fyrqo/server'\nimport type { RequestContext } from 'fyrqo/server'\ninterface User { name: string; age?: number }\n"

/** What the compiler makes of these files: each one's code, or the reason why it stays JavaScript. */
async function made(
  sources: readonly string[],
  kind: 'endpoint' | 'page' = 'endpoint',
  perHost = false,
): Promise<string[]> {
  const files = sources.map((source, i) => {
    const text = TYPES + source
    return [join(root, `${kind}-${i}.tsx`), text] as const
  })
  const paged = kind === 'page'
  const all = await duorynServer(
    root,
    new Map(paged ? [] : files),
    async () => [],
    {
      files: new Map(
        (paged ? files : []).map(([file, text]) => [
          file,
          { kind: 'page', loader: true, head: false, text },
        ]),
      ),
      routes: (paged ? files : []).map(([page]) => ({ page, layouts: [] })),
    },
    { perHost },
  )
  return files.map(([file]) => {
    const error = all.stays.find((e) => e.file === file)
    const name = all.endpoints.find((e) => e.file === file)?.name
    return error?.reason ?? all.code.split('\n\n').find((p) => p.includes(`fn ${name}(`)) ?? ''
  })
}

const get = (body: string): string =>
  `export const GET = async (ctx: RequestContext) => { const url = 'https://a.example/'\n${body} }`

test('a call, what it sends and what is read of the answer', async () => {
  const forms: Record<string, [source: string, ...has: string[]]> = {
    'the status': [
      get('const r = await fetch(url); return json([r.status, r.ok])'),
      '"GET"',
      '.status',
    ],
    'a text': [get('return json(await (await fetch(url)).text())'), 'receivedText('],
    'a header': [
      get("const r = await fetch(url); return json(r.headers.get('X-One'))"),
      'receivedHeader(',
      '"x-one"',
    ],
    'JSON that is passed on as it came': [
      get('return json({ data: await (await fetch(url)).json() })'),
      'js_passed(',
    ],
    'JSON of a type': [
      get('const u: User = await (await fetch(url)).json(); return json(u.name)'),
      '.f_name',
    ],
    'JSON of a type, and all that came with it': [
      get('const u = (await (await fetch(url)).json()) as User; return json({ u, n: u.name })'),
      '.f_name',
    ],
    'something that is sent': [
      get(
        "const r = await fetch(url, { method: 'POST', headers: { 'x-a': '1' }, body: JSON.stringify([1]) }); return json(await r.json())",
      ),
      '"POST"',
      'Some(',
      '["x-a"]',
    ],
    'the same more than once, as long as nothing changes': [
      get(
        'const a = await fetch(url); const b = await fetch(url); return json([a.status, b.status])',
      ),
      '"GET"',
    ],
  }
  const [both] = await made([
    get('const [a, b] = await Promise.all([fetch(url), fetch(url)]); return json([a.ok, b.ok])'),
  ])
  expect(both).toMatch(/callOutAll\(CALLS, \[Asking \{.*\}, Asking \{.*\}\]\)/)
  const codes = await made(Object.values(forms).map(([source]) => source))
  Object.entries(forms).forEach(([name, [, ...has]], i) => {
    for (const part of ['callOut(CALLS', ...has])
      expect([name, codes[i]]).toEqual([name, expect.stringContaining(part)])
  })
})

test('a page asks too, and sends nothing', async () => {
  const page = (body: string): string =>
    `export const loader = async () => { ${body} }\nexport default (p: { data: { n: string } }) => <b>{p.data.n}</b>`
  const [asks, sends] = await made(
    [
      page("const u: User = await (await fetch('https://a.example')).json(); return { n: u.name }"),
      page("return { n: await (await fetch('https://a.example', { method: 'POST' })).text() }"),
    ],
    'page',
  )
  expect(asks).toContain('fn ')
  expect(sends).toContain('would do that again')
})

test('what stays JavaScript', async () => {
  const forms: Record<string, [source: string, why: string]> = {
    'a call after one that changes something': [
      get("await fetch(url, { method: 'POST' }); return json((await fetch(url)).status)"),
      'has to be the last one',
    ],
    'the same in a loop': [
      get(
        "let n = 0\nfor (const a of ['b', 'c']) n += (await fetch(url + a, { method: 'DELETE' })).status\nreturn json(n)",
      ),
      'has to be the last one',
    ],
    'JSON of a type after one that changes something': [
      get(
        "const u: User = await (await fetch(url, { method: 'POST' })).json(); return json(u.name)",
      ),
      'has to be the last one',
    ],
    'a method that is worked out': [
      get('return json((await fetch(url, { method: ctx.url.pathname })).status)'),
      'Write the method and the names of the headers where',
    ],
    'a signal': [
      get('return json((await fetch(url, { signal: ctx.request.signal })).status)'),
      'Write the method and the names of the headers where',
    ],
    'the words of a status': [get('return json((await fetch(url)).statusText)'), '`'],
    'a field of JSON without a type': [
      get('return json((await (await fetch(url)).json()).name)'),
      'Say what this JSON has',
    ],
    'whether JSON without a type is there': [
      get('const d = await (await fetch(url)).json(); return json(d ? 1 : 2)'),
      'Say what this JSON has',
    ],
    'another value in its place': [
      get('const d = await (await fetch(url)).json(); return json(d ?? 1)'),
      'Say what this JSON has',
    ],
  }
  const reasons = await made(Object.values(forms).map(([source]) => source))
  Object.entries(forms).forEach(([name, [, why]], i) => {
    expect([name, reasons[i]]).toEqual([name, expect.stringContaining(why)])
  })
  // The program has many processes, and none knows the calls of the others.
  const [limited] = await made([get('return json((await fetch(url)).status)')], 'endpoint', true)
  expect(limited).toContain('connectionsPerHost')
}, 30_000)
