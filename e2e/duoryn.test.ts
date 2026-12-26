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
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { type LocalServer, startLocal } from '../scripts/local-server.ts'

const compiler = process.env.FYRQO_DUORYN
const { create, remove } = projects()
const work = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-duoryn-')))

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
