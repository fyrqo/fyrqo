import { expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

const RUST = new Map([['photos.resize', 'photos::__fyrqo_export_resize']])

/** The Rust of a page's module, which has an async function `load` and one that gives an answer. */
const emit = (source: string): string => {
  const head = `import { Await, For, Show } from 'fyrqo'
import { defer, error, sleep } from 'fyrqo/server'
import { resize } from 'rust:photos'
async function load(id) { return id }
async function denied() { return error(403) }
const twice = (n) => n * 2
`
  const scan = scanModule('/app/src/routes/+page.tsx', 'src/routes/+page.tsx', head + source)
  return emitModule(scan, { resolve: () => undefined, rustExports: RUST })
}

const PAGE = 'export default function P() { return <p>x</p> }'
const inLoader = (code: string): string =>
  emit(`export async function loader(ctx) { ${code} }\n${PAGE}`)
const inPage = (code: string): string =>
  emit(`export default function P({ data }) { return ${code} }`)

const refusal = (compile: () => string): string => {
  try {
    compile()
  } catch (e) {
    if (e instanceof PortableError) return e.message
    throw e
  }
  return 'compiles'
}

test('a call of an async function that nothing waits for stops the build', () => {
  const loaders = {
    load: [
      'load(1)',
      'void load(1)',
      'const a = load(1)\nconst b = load(2)\nreturn [await a, await b]',
      "if (load(1)) throw error(403, 'no')",
      'try { return load(1) } catch { return null }',
      'try { try { return 1 } catch { return load(1) } } catch { return null }',
      'try { return 1 } catch { return load(1) } finally { twice(1) }',
      'return { user: load(1) }',
      'return [1, 2].map((id) => load(id))',
      'return twice(load(1))',
      'return load(1) ?? 2',
      'ctx.defer(() => { load(1) })',
    ],
    sleep: ['sleep(1000)'],
    resize: ['resize(1)'],
    denied: ['throw denied()'],
  }
  for (const [name, codes] of Object.entries(loaders))
    for (const code of codes) {
      const said = refusal(() => inLoader(code))
      expect([code, said]).toEqual([
        code,
        expect.stringContaining(
          `Nothing waits for \`${name}()\` here. JavaScript goes on without it, and the Rust server can't: write \`await ${name}(…)\`.`,
        ),
      ])
    }
  expect(refusal(() => inPage('<p title={load(1)}>x</p>'))).toContain('Nothing waits for `load()`')
})

test('where nothing could wait, the error says so', () => {
  for (const code of ['const later = () => load(1)', 'const USER = load(1)'])
    expect(
      refusal(() => emit(`${code}\nexport const loader = () => [later, USER].length\n${PAGE}`)),
    ).toContain('`load()` is async, and nothing can wait for it here: write `await load(…)` in an')
})

test('a call whose promise is waited for or handed on compiles', () => {
  for (const code of [
    'return await load(1)',
    'return load(1)',
    'return ctx.locals.user ? load(1) : null',
    'return ctx.locals.user && load(1)',
    'return await (ctx.locals.user ? load(1) : load(2))',
    'try { return await load(1) } catch { return load(2) }',
    'return { user: defer(load(1)) }',
    'return await Promise.all([load(1), load(2)])',
    'const [a, b] = await Promise.all([load(1), resize(2)])\nreturn { a, b }',
    'ctx.defer(load(1))',
    'ctx.defer(() => load(1))',
    'ctx.defer(async () => { await load(1) })',
    'throw await denied()',
    'await sleep(1)\nvoid twice(1)',
    'await resize(1)',
  ])
    expect([code, refusal(() => inLoader(code))]).toEqual([code, 'compiles'])
  expect(inLoader('return load(1)')).toContain('f_load(fyrqo::Value::Number(1.0)).await?')
  expect(emit(`export const loader = () => load(1)\n${PAGE}`)).toContain('.await?')
  expect(inPage('<p>{load(1)}</p>')).toContain('.await?')
  // What fails goes to `error`, as with a promise in a variable: the call is no error of the page.
  expect(
    inPage('<Await value={load(1)} error={() => <i>!</i>}>{(v) => <b>{v}</b>}</Await>'),
  ).toMatch(/settle_result\(\{ *fyrqo::js::defer_value\(async move \{ Ok::<[^>]+>\(\S+f_load\(/)
})

test('a page waits for each promise that it shows, alone or in a list', () => {
  for (const code of [
    '<ul>{data.ids.map((id) => load(id))}</ul>',
    '<ul>{data.ids.filter((id) => id > 1).map((id) => { const n = twice(id); return n ? load(n) : null })}</ul>',
    '<ul>{data.user && data.ids?.map((id) => data.user && load(id))}</ul>',
    '<ul>{data.lists.map((ids) => ids.map((id) => [id, load(id)]))}</ul>',
    '<ul>{[load(1), ...data.ids.flatMap((id) => [load(id)])]}</ul>',
    '<For each={data.ids}>{(id) => load(id)}</For>',
    '<Show when={data.user} fallback={load(1)}>{(user) => load(user)}</Show>',
    '<Await value={load(1)} fallback={load(2)} error={() => load(3)}>{(v) => load(v)}</Await>',
  ])
    expect([code, refusal(() => inPage(code))]).toEqual([code, 'compiles'])
  const rows = 'props.ids.map((id) => load(id))'
  for (const body of [rows, `{ return ${rows} }`])
    expect(refusal(() => emit(`const Rows = (props) => ${body}\n${PAGE}`))).toBe('compiles')
  // What JavaScript asks of the promise itself, and not of its value.
  for (const code of [
    '<ul>{data.ids.filter((id) => load(id))}</ul>',
    "<p>{data.ids.map((id) => load(id)).join(', ')}</p>",
    '<p>{data.ids.map((id) => twice(load(id)))}</p>',
    '<ul>{data.ids.map((id) => { try { return load(id) } catch { return null } })}</ul>',
    '<p title={data.ids.map((id) => load(id))}>x</p>',
  ])
    expect([code, refusal(() => inPage(code))]).toEqual([
      code,
      expect.stringContaining('Nothing waits for `load()` here.'),
    ])
})

test('what is done with a promise in place of `await` is named', () => {
  for (const [code, instead] of [
    ['return await load(1).then((x) => x)', '`.then()` is not portable: `await` the call'],
    ['return await load(1).catch(() => 2)', '`.catch()` is not portable: `await` the call in a'],
    ['load(1).catch(() => {})', '`.catch()` is not portable: `await` the call in a `try`'],
    ['await resize(1).finally(() => 2)', '`.finally()` is not portable: `await` the call in a'],
  ] as const)
    expect([code, refusal(() => inLoader(code))]).toEqual([code, expect.stringContaining(instead)])
})
