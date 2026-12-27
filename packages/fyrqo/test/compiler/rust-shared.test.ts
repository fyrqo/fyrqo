import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileRustApp } from '../../src/compiler/rust/index.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** What stays JavaScript of an app with these files in `src`, sorted, and why. */
async function compile(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-shared-'))
  roots.push(root)
  for (const [path, source] of Object.entries(files)) {
    const file = join(root, 'src', path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
  }
  const app = await compileRustApp({ root, srcDir: join(root, 'src'), beside: true })
  const units = [...(app.staying?.units.values() ?? [])].flat()
  return { labels: units.map((u) => u.label).sort(), units, warnings: app.tsOnly }
}

const API = 'routes/api/a/+server.ts'
const SERVER = "import { json } from 'fyrqo/server'\n"
const PAY = "import { pay } from 'pay'\n"

describe('a list of a module that JavaScript beside the program changes', () => {
  const TODOS = 'const todos = [{ id: 1, done: false }]'
  /** `change` in `POST`, and a `GET` that would compile. */
  const changed = async (change: string, top = TODOS) => {
    const source = `${SERVER}${PAY}${top}\nexport const POST = async (ctx) => { ${change}; return json(1) }\nexport const GET = async () => json(todos)`
    return (await compile({ [API]: source })).labels
  }

  test.each([
    ['todos.push({ id: 2, done: false })', 'todos.push({ id: 2, done: false })'],
    ['const t = todos; t.push(1)', 'POST'],
    ['for (const x of todos) x.done = true', 'POST'],
    ['todos[0].done = true', 'POST'],
    ['todos.find((t) => t.id === 1)!.done = true', 'POST'],
    ['Object.assign(todos, [1])', 'Object.assign(todos, [1])'],
    ['todos.length = 0', 'POST'],
    ['todos.sort((a, b) => a.id - b.id)', 'todos.sort((a, b) => a.id - b.id)'],
    ['const { length, ...rest } = todos; rest[0].done = true', 'POST'],
    ['pay(todos)', 'pay(todos)'],
    ['const t = todos; pay(t)', 'POST'],
  ])('%s: it stays there, with who reads it', async (change, by) => {
    expect(await changed(change)).toEqual([by, 'todos'].sort())
  })

  test('one that only a copy changes is in Rust', async () => {
    for (const change of [
      'const x = [...todos].sort((a, b) => a.id - b.id); console.log(x)',
      'const x = new Map(todos.map((t) => [t.id, { ...t }])); x.get(1).done = true',
      'pay(todos.length)',
      'for (const t of todos) pay(t.id)',
    ])
      expect([change, await changed(change)]).not.toEqual([
        change,
        expect.arrayContaining(['todos']),
      ])
  })

  test('through functions of the app, and what they give back', async () => {
    const add = `${TODOS}\nconst add = (list, x) => { list.push(x) }`
    expect(await changed('add(todos, 1)', add)).toEqual(['add()', 'add(todos, 1)', 'todos'])
    expect(await changed('const t = todos; add(t, 1)', add)).toEqual(['POST', 'add()', 'todos'])
    const all = `${TODOS}\nconst all = () => todos`
    expect(await changed('all().push(1)', all)).toContain('todos')
  })

  test('from other modules: a page, an endpoint and a hook share it', async () => {
    const { labels, units } = await compile({
      'lib/todos.ts': 'export const todos = []\nexport const seen = [0]',
      'hooks.ts':
        "import { seen } from './lib/todos.ts'\nconst add = () => { seen[0] += 1 }\nasync function count(ctx) { add() }\nexport const before = [count]",
      [API]: `${SERVER}import { seen, todos } from '../../../lib/todos.ts'\nexport const GET = async () => json({ seen, todos })`,
      'routes/+page.tsx': `import { todos } from '../lib/todos.ts'\nexport const loader = async () => ({ todos })\nexport async function action(ctx) { todos.push(ctx.url.search); return 1 }\nexport default ({ data }) => <p>{data.todos.length}</p>`,
    })
    expect(labels.filter((label) => label === 'todos')).toHaveLength(2)
    expect(labels).toContain('seen')
    // The build says which code it is, and what else uses the list.
    const { line, reason } = units.find((u) => u.label === 'todos') ?? {}
    expect(line).toBeGreaterThan(1)
    expect(reason).toMatch(/^`action` stays JavaScript and changes `todos`/)
  })
})

describe('a handler that stays JavaScript and reads a list of a module', () => {
  const FULL = "const POSTS: Post[] = [{ slug: 'a', body: 'b', tags: ['a'], at: 1 }]"
  /** Whether the list stays there too, when compiled code reads it. `for await` keeps the handler there. */
  const stays = async (use: string, posts: string) => {
    const source = `${SERVER}${PAY}interface Post { slug: string; body: string; tags: string[]; at: number }
${posts}
export const GET = async (ctx) => {
  const post = POSTS.find((p) => p.slug === ctx.params.slug)
  if (!post) return json(0)
  for await (const x of pay()) console.log(x)
  ${use}
}
export const POST = async () => json(POSTS)`
    const { labels } = await compile({ [API]: source })
    expect(labels).toContain('GET')
    return labels.includes('POSTS')
  }
  const lists = [FULL, 'const POSTS: Post[] = []']

  test.each([
    "return json(post.body.replace(/a(?=b)/, 'b'))",
    'return json(pay(post.body))',
    'const { body } = post; return json(pay(body))',
    'return json(POSTS.map(({ body }) => pay(body)))',
    "return json(new Intl.NumberFormat('de').format(post.at))",
    'return json(post.tags.map((t) => t.trim()).join())',
    'const copy = { ...post }; copy.at = 2; return json(copy)',
    "await ctx.kv.set('a', post); return json(1)",
    "await ctx.db.run('a', [post.at]); return json(1)",
    'console.log(post); return json(structuredClone(post))',
  ])('%s changes nothing in it', async (use) => {
    for (const posts of lists) expect([posts, await stays(use, posts)]).toEqual([posts, false])
  })

  test.each([
    'return json(pay(post))',
    'return json(pay(post.tags))',
    'const o = pay(); o.replace(post); return json(1)',
    'post.at++; return json(1)',
    'ctx.locals.post = post; ctx.locals.post.at = 3; return json(1)',
  ])('%s changes it, or may', async (use) => {
    for (const posts of lists) expect([posts, await stays(use, posts)]).toEqual([posts, true])
  })
})

describe('what code gives to JavaScript beside the program', () => {
  const POSTS =
    'interface Post { id: number; body: string; tags: string[] }\nconst POSTS: Post[] = []'
  const stays = async (body: string, top = '') =>
    (
      await compile({
        [API]: `${SERVER}${PAY}${top}\nexport const GET = async (ctx) => { ${body} }`,
      })
    ).labels
  const FETCH = "const p = await (await fetch('http://a')).json()"

  test.each([
    ['a text', 'const t = ctx.params.id; return json({ t, h: pay(t) })', 'pay(t)'],
    [
      'a parameter of the address',
      "const d = ctx.url.searchParams.get('d') ?? 'a'; return json({ d, h: pay(d) })",
      'pay(d)',
    ],
    ['a value made for it', 'return json(pay({ a: 1 }))', 'pay({ a: 1 })'],
    ['one that nobody reads again', `${FETCH}; return json(pay(p))`, 'pay(p)'],
  ])('%s goes there alone', async (_, body, label) => {
    expect(await stays(body)).toEqual([label])
  })

  test.each([
    ['the same value', `${FETCH}; const h = pay(p); return json({ h, p })`],
    ['something it is a part of', `${FETCH}; const h = pay(p.text); return json({ h, p })`],
    ['read before in the same object', `${FETCH}; return json({ ...p, h: pay(p.text) })`],
    [
      'under another name',
      `${FETCH}; const { text } = p; const h = pay(text); return json({ h, p })`,
    ],
    [
      'an item',
      `${FETCH}; const one = p.find((x) => x.id); const h = pay(one); return json({ h, p })`,
    ],
  ])('a value read again after it keeps the caller there: %s', async (_, body) => {
    expect(await stays(body)).toEqual(['GET'])
  })

  test('the types and constants of a module tell what a text is', async () => {
    const map = (value: string): string =>
      `return json(POSTS.map((p) => ({ id: p.id, h: pay(${value}) })))`
    expect(await stays(map('p.body'), POSTS)).toEqual(['pay(p.body)'])
    expect(await stays(map('p.tags'), POSTS)).toEqual([map('p.tags').slice(12, -1)])
    expect(await stays(map('p.a'), "const POSTS = [{ id: 1, a: 'x' }]")).toEqual(['pay(p.a)'])
    const each = 'return json(POSTS.map(({ id, body }) => ({ id, h: pay(body) })))'
    expect(await stays(each, POSTS)).toEqual(['pay(body)'])
    const params = 'const { id } = ctx.params; return json({ id, h: pay(id) })'
    expect(await stays(params)).toEqual(['pay(id)'])
    // These say nothing of what is in the list later.
    for (const list of ['[]', "[{ id: 1, a: 'x' }] as any[]", "[{ id: 1, a: 'x', ...MORE }]"])
      expect([
        list,
        await stays(map('p.a'), `const MORE = { a: [] }\nconst POSTS = ${list}`),
      ]).not.toEqual([list, ['pay(p.a)']])
  })

  test('what can change nothing stays alone, also when the value is read again', async () => {
    const use = "post.text.replace(/a(?=b)/, 'b')"
    expect(
      await stays(`const post = await ctx.kv.get('a'); return json({ post, t: ${use} })`),
    ).toEqual([use])
  })

  test('a function of the app that changes its parameter', async () => {
    const put = 'const put = (list, x) => { list.push(x) }'
    expect(await stays('const mine = [1]; put(mine, 2); return json(mine)', put)).toEqual([
      'GET',
      'put()',
    ])
    expect(await stays('put([1], 2); return json(1)', put)).toEqual(['put()'])
  })
})

test('a `Map` or a `Set` of a module is in Rust as long as nothing changes it', async () => {
  const app = async (post: string) =>
    (
      await compile({
        'lib/a.ts': "export const LABELS = new Map([['a', 1]])",
        [API]: `${SERVER}${PAY}import { LABELS } from '../../../lib/a.ts'
const ADMINS = new Set(['ann'])
export const POST = async (ctx) => { ${post}; return json(1) }
export const GET = async (ctx) => json([LABELS.get('a'), ADMINS.has(ctx.params.id), ADMINS.size, [...LABELS]])`,
      })
    ).labels
  expect(await app('console.log(LABELS.size)')).toEqual([])
  for (const change of ["LABELS.set('b', 2)", 'LABELS.clear()', 'pay(LABELS)'])
    expect([change, await app(change)]).toEqual([
      change,
      expect.arrayContaining([change, expect.stringContaining('LABELS')]),
    ])
  expect(await app("ADMINS.add('b')")).toContain('ADMINS.has(ctx.params.id)')
})

describe('a method with the name of one that lists have', () => {
  const PACK = "import { cache, Lru, pay } from 'pay'\n"
  /** What stays when `use` gets `p`, which the handler shows after that. */
  const stays = async (use: string, top = '') => {
    const source = `${SERVER}${PACK}${top}\nexport const POST = async (ctx) => { const p = await ctx.request.json(); ${use}; return json(p) }`
    return (await compile({ [API]: source })).labels
  }

  test.each([
    "cache.set('a', p)",
    'cache.add(p)',
    'cache.get(p)',
    'const own = []; own.push(p); own[0].x = pay(1)',
    "const own = new Map(); own.set('a', p); own.get('a').x = pay(1)",
  ])('%s may change what it is given', async (use) => {
    expect(await stays(use)).toEqual(['POST'])
    const keep = `const keep = async (p) => { ${use} }`
    expect(await stays('await keep(p)', keep)).toEqual(['POST', 'keep()'])
  })

  test('one of a package that the module made', async () => {
    const top = 'const lru = new Lru()\nconst keep = async (p) => { lru.set(p.id, p) }'
    expect(await stays('await keep(p)', top)).toEqual(['POST', 'keep()'])
  })

  test.each([
    ['a list', 'p: { tags: string[]; id: string }', 'p.tags.includes(p.id)'],
    ['a set', 'p: { seen: Set<string> }', 'p.seen.has(p)'],
    ['a list made here', 'p', '[1].includes(p)'],
  ])('%s changes nothing it is asked for', async (_, param, asks) => {
    const keep = `const keep = async (${param}) => { for await (const x of pay()) console.log(x); return ${asks} }`
    expect(await stays('await keep(p)', keep)).toEqual(['keep()'])
  })
})

describe('a component, which can only be compiled', () => {
  const PAGE = 'routes/+page.tsx'
  const LOADER = 'export const loader = async () => ({ post: { tags: [] } })'
  const card = (use: string, props = '{ post }', top = '') =>
    compile({
      [PAGE]: `${PAY}${top}\n${LOADER}\nasync function Card(${props}) { ${use} }\nexport default ({ data }) => <main><Card post={data.post} />{data.post.a}</main>`,
    })

  test.each([
    ['return <p>{await pay(post)}</p>', 'post'],
    ['const h = await pay(post.tags); return <p>{h}{post.tags.length}</p>', 'post'],
    ['const p = await load(); const h = await pay(p); return <p>{h}{p.a}</p>', 'p'],
  ])('a package may change what is shown again: %s builds with a warning', async (use, name) => {
    const load = 'const load = async () => ({ a: [1] })'
    const { labels, warnings } = await card(use, '{ post }', load)
    expect(labels).toHaveLength(1)
    expect(warnings).toEqual([
      expect.stringMatching(
        new RegExp(`page\\.tsx:4:\\d+: .*pay\\(.*structuredClone\\(${name}\\)\`\\.$`),
      ),
    ])
  })

  test('and so does a function of the app that changes it', async () => {
    const put = 'async function put(p) { p.a = 2; return pay(1) }'
    const { labels, warnings } = await card(
      'const h = await put(post); return <p>{h}{post.a}</p>',
      '{ post }',
      put,
    )
    expect(labels).toEqual(['put()'])
    expect(warnings).toEqual([expect.stringContaining('`put(post)` runs in JavaScript')])
  })

  test.each([
    ['a copy', 'return <p>{await pay(structuredClone(post))}</p>', '{ post }'],
    ['a text', 'return <p>{await pay(post.title)}</p>', '{ post }: { post: { title: string } }'],
    ['its own value', 'const p = await load(); return <p>{await pay(p)}</p>', '{ post }'],
  ])('%s goes there', async (_, use, props) => {
    const { labels, warnings } = await card(use, props, 'const load = async () => ({ a: [1] })')
    expect(labels).toHaveLength(1)
    expect(warnings).toEqual([])
  })

  describe('the data of a page', () => {
    const page = (data: string) =>
      compile({
        [PAGE]: `${PAY}const ROWS = [{ a: 1 }]\nconst all = () => ({ rows: ROWS.filter((r) => r.a) })\nexport const loader = async (ctx) => (${data})\nexport default async function Page({ data }) { return <p>{await pay(data.rows)}</p> }`,
      })

    test.each(["{ rows: await ctx.db.query('a') }", '{ rows: ctx.params.id }', '{ rows: [1] }'])(
      '%s is its own',
      async (data) => {
        const { labels, warnings } = await page(data)
        expect(labels).toEqual(['await pay(data.rows)'])
        expect(warnings).toEqual([])
      },
    )

    test.each(['{ rows: ROWS }', 'all()', '{ rows: ctx.locals.rows }'])(
      '%s is there for others too',
      async (data) => {
        expect((await page(data)).warnings).toEqual([
          expect.stringContaining('a copy of `data`, which is used again after this'),
        ])
      },
    )
  })
})
