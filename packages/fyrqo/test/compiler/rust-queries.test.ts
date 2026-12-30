import { describe, expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

/** The Rust of an endpoint with these statements, or why there is none. */
const rustOf = (body: string, before = ''): string => {
  const file = 'src/routes/a/+server.ts'
  const source = `import { json } from 'fyrqo/server'\n${before}\nexport const GET = (ctx) => {\n${body}\n}`
  try {
    return emitModule(scanModule(`/app/${file}`, file, source), { resolve: () => undefined })
  } catch (error) {
    if (error instanceof PortableError) return error.reason
    throw error
  }
}

describe('the query parameters of an address', () => {
  test('are read where they stand, and under names of their own', () => {
    for (const [body, code] of [
      ["return json(ctx.url.searchParams.has('q'))", '.has(fyrqo::Value::str("q"))'],
      ["const p = ctx.url.searchParams; return json(p.getAll('q'))", 'v_p.get_all('],
      ['const { searchParams } = ctx.url; return json(searchParams.size)', 'v_searchParams.size()'],
      ['const { searchParams: p, host } = ctx.url; return json([p.size, host])', 'v_p.size()'],
      ['const { url: { searchParams: p } } = ctx; return json(p.toString())', 'v_p.text()'],
      ["const u = new URL(ctx.request.url); return json(u.searchParams.has('q'))", 'Pairs::of(&'],
      ['return json(Object.fromEntries(new URL(ctx.url).searchParams))', '.entries()'],
      ['return json([...ctx.url.searchParams.keys()])', '.keys()'],
      ['return json(`/?${ctx.url.searchParams}`)', '.text()'],
      ["return json('?' + ctx.url.searchParams + String(ctx.url.searchParams))", '.text()'],
      ['const m = new Map(ctx.url.searchParams); return json(m.size)', 'Keyed::map(&'],
    ] as const)
      expect(rustOf(body), body).toContain(code)
  })

  test('are gone through', () => {
    for (const body of [
      'const out = []; for (const [k, v] of ctx.url.searchParams) out.push(k + v); return json(out)',
      'const out = []; ctx.url.searchParams.forEach((v, k) => { out.push(k + v) }); return json(out)',
      'const out = []; ctx.url.searchParams.forEach((v) => { out.push(v) }); return json(out)',
    ])
      expect(rustOf(body), body).toContain('.entries()')
  })

  test('go to functions that say so', () => {
    const code = rustOf(
      'return json([page(ctx.url.searchParams), all(ctx.url), said(ctx.url)])',
      `const page = (p: URLSearchParams) => p.get('page')
function all(url: URL) { return url.searchParams.getAll('q') }
const said = ({ searchParams }: URL) => searchParams.toString()`,
    )
    expect(code).toContain('let v_p = fyrqo::js::Pairs::made(&')
    expect(code).toContain('.get_all(')
    expect(code).toMatch(/let v_searchParams = fyrqo::js::Pairs::of\(&__o\w*\)\?;/)
  })
})

test('a function changes those that it makes', () => {
  const code = rustOf(
    "const p = new URLSearchParams(ctx.url.searchParams); p.set('page', 2); p.append('a', 'b'); p.delete('q'); return json(`?${p}`)",
  )
  expect(code).toMatch(/let mut v_p = fyrqo::js::Pairs::made\(&.*\.entries\(\)\)\?;/)
  for (const way of ['v_p.set(', 'v_p.append(', 'v_p.delete(']) expect(code).toContain(way)
  expect(rustOf("return json(new URLSearchParams({ q: 'a' }).toString())")).toContain(
    'Pairs::made(',
  )
})

test('what would differ from JavaScript is refused', () => {
  const only = /can only be used where it is/
  for (const [body, reason] of [
    ['const p = ctx.url.searchParams; return json({ p })', only],
    ['return json(ctx.url.searchParams)', only],
    ['const p = new URLSearchParams(); return json([p])', only],
    // JavaScript changes the address too, and what the caller has.
    ["const p = ctx.url.searchParams; p.set('a', 'b'); return json(ctx.url.href)", /Change a copy/],
    ["ctx.url.searchParams.delete('a'); return json(ctx.url.href)", /Change a copy/],
    [
      "const f = (p: URLSearchParams) => { p.set('a', '1') }; f(ctx.url.searchParams); return json(1)",
      /Change a copy/,
    ],
    ['const p = new URLSearchParams(); p.sort(); return json(p.size)', /`\.sort\(\)` of a/],
    ["const p = new URLSearchParams(); const q = p.set('a', 'b'); return json(q)", /as statements/],
    ['const all = ctx.url.searchParams.keys(); return json(1)', /where they are read/],
    [
      'const p = ctx.url.searchParams; ctx.defer(async () => { console.log(p.size) }); return json(1)',
      /runs later/,
    ],
    [
      "const p = new URLSearchParams('a=1'); for (const [k] of p) p.delete(k); return json(p.size)",
      /changes while/,
    ],
    ["return json(ctx.url.searchParams.has('a', 'b'))", /takes|argument/],
  ] as const)
    expect(rustOf(body), body).toMatch(reason)
  // An app may have a class of this name.
  expect(
    rustOf('return json(new URLSearchParams().size)', 'class URLSearchParams { size = 1 }'),
  ).not.toContain('Pairs')
})
