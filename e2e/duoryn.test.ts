/**
 * End-to-end: functions of `.duo` files with Duoryn's real compiler, on real hosts and in a real browser. Without
 * `FYRQO_DUORYN` (its portable edition, one `.mjs` file) all of it is skipped. `bun scripts/duoryn-compiler.ts` fetches
 * the one that CI takes; `packages/fyrqo/test/cli/duoryn.test.ts` has the rest with a stand-in.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, chromium } from 'playwright-core'
import { cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { type LocalServer, startLocal } from '../scripts/local-server.ts'

const compiler = process.env.FYRQO_DUORYN
const { create, remove } = projects()
const work = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-duoryn-')))

/** Calls of the functions of `forms.duo`: the name, then the arguments. Not all of these fit. */
const CALLS = [
  "'same', { name: 'a', price: 1 }",
  String.raw`'same', { name: '\u0000 "\\ é', price: -1, note: 'n', tags: ['x', ''], paid: { type: 'Card', number: '1', digits: [] }, more: 1 }`,
  "'same', { name: 1 }",
  "'same', { name: 'a', price: 1.5 }",
  "'same', { name: 'a', price: 1, paid: 'Cash' }",
  "'same', null",
  "'same'",
  "'lines', 0",
  "'lines', 3",
  "'lines', 5000",
  "'tree', { name: 'a', inner: [{ name: 'b', inner: [] }, { name: 'c', inner: [{ name: 'd', inner: [] }] }] }",
  "'sums', { b: 1, a: 0.1, '': -0 }, 3",
  "'sums', {}, 1",
  "'sums', { a: 1e308 }, 10",
  "'sums', { a: 1 }, 'x'",
  "'maybe', 1",
  "'maybe', null",
  "'maybe'",
  "'maybe', 'x'",
  "'nothing', true",
  "'nothing', 1",
  "'none'",
  "'none', 1, 2",
  "'large', 1",
  "'text', 1",
  "'over', 2",
  "'shared', 1",
  String.raw`'fails', 'a "b"\n\n'`,
  "'fails', ''",
  "'deep', 3",
  "'deep', 5000000",
  "'many', 1, 2, 'c', true, 0.5, ['a', 'b']",
  "'many', 1, 2, 'c', true, 0.5",
]
const nameIn = (call: string): string => /^'(\w+)'/.exec(call)?.[1] ?? ''

const FILES = {
  'package.json': '{"name":"shop","private":true,"type":"module"}',
  'src/lib/tax.duo': 'fn taxOf(net: Int, percent: Int) -> Int { return net * percent / 100 }\n',
  'src/lib/prices.duo': `use tax

/// An order, in cents.
record Order {
    cents: List<Int>
    percent: Int = 19
}

record Total { net: Int, tax: Int }

/// Adds up an order.
fn total(order: Order) -> Result<Total> {
    var net = 0
    for amount in order.cents { net += amount }
    if net < 0 { return Err("an order cannot be negative") }
    return Ok(Total { net: net, tax: taxOf(net, order.percent) })
}

fn at(list: List<Int>, i: Int) -> Int { return list[i] }
fn delete(a: Int) -> Int { return a }
`,
  'src/routes/api/total/+server.ts': `import { json } from 'fyrqo/server'
import { at, delete as remove, total, type DuorynError, type Total } from 'duo:lib/prices'
const said = (e: DuorynError) => [e.name, e.message, e.failed]
export const GET = async () => {
  const sum: Total = await total({ cents: [1250, 399] })
  return json([
    sum,
    await remove(3),
    await total({ cents: [-1] }).catch(said),
    await at([1], 7).catch(said),
    await total({ cents: [100], percent: 7 }),
  ])
}
`,
  'src/routes/api/stop/+server.ts': `import { json } from 'fyrqo/server'
import { at } from 'duo:lib/prices'
export const GET = async () => json(await at([1], 7))
`,
  // Another folder, with a module of the same name and a package of its own.
  'src/routes/api/(forms)/x y/tax.duo': 'fn half(n: Int) -> Int { return n / 2 }\n',
  'src/routes/api/(forms)/x y/duoryn.toml':
    '[dependencies]\nround = "../../../../../packages/round"\n',
  'packages/round/src/lib.duo': 'fn up(n: Int) -> Int { return n + 1 }\n',
  'src/routes/api/(forms)/x y/forms.duo': `use tax
use round

enum Paid { Cash, Card(number: Text, digits: List<Int>) }
record Line { name: Text, cents: Int as "price", note: Option<Text>, tags: List<Text> = [], paid: Paid = Paid.Cash }
record Node { name: Text, inner: List<Node> }

fn same(line: Line) -> Line { return line }
fn lines(n: Int) -> List<Line> {
    var all = emptyList<Line>()
    for i in 0..n { all.push(Line { name: "é 𝄞 \\"" + intText(i) + "\\"\\n", cents: tax.half(round.up(i)), note: None, paid: Paid.Card("4", [i]) }) }
    return all
}
fn tree(node: Node) -> Int {
    var n = 1
    for one in node.inner { n += tree(one) }
    return n
}
fn sums(by: Map<Text, Float>, times: Float) -> Map<Text, Float> {
    var all = by
    for key in by.keys() { all[key] = by.get(key).getOr(0.0) * times }
    return all
}
fn maybe(n: Option<Int>) -> Option<Int> { match n { Some(v) { return Some(v + 1) } None { return None } } }
fn nothing(b: Bool) { if b { return } }
fn none() -> Float { return 1.5 }
fn large(n: Int) -> Int { return n * 9007199254740993 }
fn text(n: Int) -> Text { return intText(n * 9007199254740993) }
fn over(n: Int) -> Int { return n * 9223372036854775807 }
fn shared(n: Int) -> Int { return n / (n - n) }
fn fails(why: Text) -> Result<Int> { return Err(why) }
fn deep(n: Int) -> Int { if n == 0 { return [0, 1][2] } return deep(n - 1) }
fn many(a: Int, b: Int, c: Text, d: Bool, e: Float, f: List<Text>) -> Text { return intText(a + b) + c + (if d { "y" } else { "n" }) + floatText(e) + f.join("|") }
`,
  'src/routes/api/forms/+server.ts': `import * as forms from 'duo:routes/api/(forms)/x y/forms'
const CALLS: [keyof typeof forms, ...unknown[]][] = [${CALLS.map((call) => `[${call}]`).join(', ')}]
export const GET = async () => {
  const all: unknown[] = []
  for (const [name, ...args] of CALLS) {
    try {
      const value = await Reflect.apply(forms[name], undefined, args)
      all.push([name, value === undefined ? 'undefined' : value])
    } catch (e) {
      const { name: kind, message, failed } = e as forms.DuorynError
      all.push([name, kind, message, failed])
    }
  }
  return Response.json(all)
}
`,
  // The same calls as code that compiles to Rust.
  'src/routes/api/direct/+server.ts': `// @ts-nocheck: some calls have the wrong arguments.
import { json } from 'fyrqo/server'
import { ${[...new Set(CALLS.map(nameIn))].map((name) => `${name} as f_${name}`).join(', ')} } from 'duo:routes/api/(forms)/x y/forms'
export const GET = async () => {
  let all: unknown[] = []
${CALLS.map((call) => {
  const name = nameIn(call)
  return `  try {
    const value = await f_${name}(${call.slice(name.length + 2).replace(/^, /, '')})
    all = [...all, ['${name}', value === undefined ? 'undefined' : value]]
  } catch (e) {
    all = [...all, ['${name}', e.name, e.message, e.failed]]
  }`
}).join('\n')}
  return json(all)
}
`,
  'src/routes/+page.tsx': `import { Cart } from '../components/Cart.tsx'
export default function Home() { return <Cart /> }
`,
  'src/components/Cart.tsx': `import { signal } from 'fyrqo'
import { total } from 'duo:lib/prices'
export function Cart() {
  const text = signal('nothing')
  const add = async () => {
    try {
      const { net, tax } = await total({ cents: [1000, 1] })
      text.value = net + '/' + tax
    } catch (e) {
      text.value = e instanceof Error ? e.name : 'unknown'
    }
  }
  return <button onClick={add}>{text.value}</button>
}
`,
}

const ANSWER = [
  { net: 1649, tax: 313 },
  3,
  ['DuorynError', 'an order cannot be negative', false],
  ['DuorynError', expect.stringContaining('list index 7 outside range, the list has 1 item'), true],
  { net: 100, tax: 7 },
]

/** Builds the app with this configuration, and gives its `dist` in a place of its own, without the project. */
function output(name: string, config: string): string {
  const root = linkFyrqo(create({ ...FILES, 'fyrqo.config.ts': config }))
  const built = Bun.spawnSync([process.execPath, 'node_modules/fyrqo/bin/fyrqo.ts', 'build'], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  expect(built.exitCode, `${built.stdout}${built.stderr}`).toBe(0)
  const dist = join(work, name)
  cpSync(join(root, 'dist'), dist, { recursive: true })
  rmSync(root, { recursive: true })
  return dist
}

const start = (
  name: string,
  dist: string,
  command: string[],
): Promise<LocalServer<Bun.Subprocess>> =>
  startLocal(
    name,
    (port) =>
      Bun.spawn(command, {
        cwd: dist,
        env: { PATH: process.env.PATH, HOME: dist, PORT: String(port), FYRQO_WORKERS: '1' },
        stdout: 'ignore',
        stderr: 'ignore',
      }),
    '/api/total',
  )

const adapter = (name: string): string =>
  `import { ${name}Adapter } from 'fyrqo/adapters/${name}'\nexport default { adapter: ${name}Adapter() }\n`
/** A strict policy, with what `script-src` has besides. */
const policy = (more: string): string =>
  `import { securityHeaders } from 'fyrqo/plugins'
export default { plugins: [securityHeaders({ preset: 'strict'${more} })] }\n`
const node = Bun.which('node')
const deno = Bun.which('deno')
const cargo = Bun.which(cargoBin()) !== null

let browser: Browser | undefined
beforeAll(async () => {
  if (compiler)
    browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
    })
})
afterAll(async () => {
  await browser?.close()
  remove()
  rmSync(work, { recursive: true, force: true })
})

for (const [name, config, command] of [
  ['bun', 'export default {}', [process.execPath, 'index.js']],
  ['node', adapter('node'), node && [node, 'node/index.js']],
  ['deno', adapter('deno'), deno && [deno, 'run', '-A', '--unstable-net', 'deno/server.js']],
] as const)
  test.skipIf(!compiler || !command)(
    `${name}: the functions answer without the project and the compiler`,
    async () => {
      const server = await start(name, output(name, config), [...(command ?? [])])
      try {
        const answer = await fetch(`${server.origin}/api/total`)
        expect(await answer.json()).toEqual(ANSWER)
        const stop = await fetch(`${server.origin}/api/stop`)
        expect(stop.status).toBe(500)
        expect(await stop.text()).not.toContain('list index')
      } finally {
        server.proc.kill()
      }
    },
    60_000,
  )

/** An adapter that Fyrqo does not know: Bun runs its output as it runs its own, and the functions are WebAssembly. */
const WASM = `import { bunAdapter } from 'fyrqo/adapters/bun'
export default { adapter: { ...bunAdapter(), name: 'own' } }\n`

test.skipIf(!compiler)(
  'every form gives the same results and the same errors, on every runtime',
  async () => {
    const answers = new Map<string, unknown[]>()
    for (const [name, config, command] of [
      ['WebAssembly', WASM, [process.execPath, 'index.js']],
      ['bun', 'export default {}', [process.execPath, 'index.js']],
      ['node', adapter('node'), node && [node, 'node/index.js']],
      ['deno', adapter('deno'), deno && [deno, 'run', '-A', '--unstable-net', 'deno/server.js']],
      ['rust', "export default { backend: { runtime: 'rust' } }", cargo && ['server/app']],
    ] as const) {
      if (!command) continue
      const dist = output(`forms-${name}`, config)
      const programs = [...new Bun.Glob('**/fyrqo-duoryn').scanSync({ cwd: dist })]
      // Elsewhere all of them are WebAssembly, and have to agree just the same.
      const native =
        name !== 'WebAssembly' && process.platform === 'linux' && process.arch === 'x64'
      expect(programs.length > 0).toBe(native)
      const server = await start(name, dist, [...command])
      try {
        // On a Rust server the first one stays JavaScript, which calls the same program.
        for (const path of ['forms', 'direct']) {
          const all: unknown[] = await (await fetch(`${server.origin}/api/${path}`)).json()
          answers.set(`${name} ${path}`, all)
        }
      } finally {
        server.proc.kill()
      }
    }
    const [first = [], ...others] = answers.values()
    expect(first).toHaveLength(CALLS.length)
    const text = (one: unknown): string => {
      const line = JSON.stringify(one)
      // How deep a function can call itself, and the words for it, are those of the machine it runs on.
      return line.startsWith('["deep"')
        ? line.replace(/"(?:Maximum call|[^"]+stack over)[^"]*"/, '"deep"')
        : line
    }
    for (const other of others) expect(other.map(text)).toEqual(first.map(text))
  },
  1_200_000,
)

for (const [name, more, text] of [
  ['allows', ", csp: { 'script-src': [\"'self'\", \"'wasm-unsafe-eval'\"] }", '1001/190'],
  ['refuses', '', 'CompileError'],
] as const)
  test.skipIf(!compiler)(
    `an island fetches its module at the first call, where the policy ${name} WebAssembly`,
    async () => {
      const dist = output(name, policy(more))
      const server = await start(name, dist, [process.execPath, 'index.js'])
      const page = await browser?.newPage()
      if (!page) throw new Error('no browser')
      try {
        const fetched: string[] = []
        page.on('request', (r) => {
          if (r.url().endsWith('.wasm')) fetched.push(r.url())
        })
        await page.goto(server.origin, { waitUntil: 'networkidle' })
        expect(fetched).toEqual([])
        const button = page.locator('button')
        expect(await button.textContent()).toBe('nothing')
        for (let i = 0; i < 2; i++) {
          await button.click()
          await page.waitForFunction(
            (want) => document.querySelector('button')?.textContent === want,
            text,
          )
        }
        if (name === 'allows') expect(fetched).toHaveLength(1)
      } finally {
        await page.close()
        server.proc.kill()
      }
    },
    60_000,
  )
