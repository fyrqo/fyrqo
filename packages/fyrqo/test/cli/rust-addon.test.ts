import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addonLoader } from '../../src/cli/rust-addon.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-addon-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/**
 * Stands in for the addon: calls end in another order than they began, and one wake-up is for all of them. `hands` says
 * how many calls came each time.
 */
const TOGETHER = `
exports.hands = []
exports.Calls = class {
  done = []
  wakes = 0
  constructor(wake) { this.wake = wake }
  begin(calls) {
    exports.hands.push(calls.length / 3)
    for (let i = 0; i < calls.length; i += 3) {
      const [id, name, args] = calls.slice(i, i + 3)
      this.done.unshift(...(name === 'fails' ? ['-' + id, 'no shelf 7'] : [id, args]))
    }
    setTimeout(() => { this.wakes++; this.wake() }, 20).unref()
  }
  take() { return this.done.splice(0).concat() }
}
`
const ALONE = `exports.call = async (name, args) => JSON.stringify([name, JSON.parse(args)])`

/** Runs `code` with `call` in a process of its own, which has to end by itself. */
async function run(name: string, addon: string, code: string): Promise<unknown> {
  const own = addonLoader(undefined)
    .replace(/^import \{ WAIT_UNTIL_KEY \}.*$/m, 'const WAIT_UNTIL_KEY = Symbol()')
    .replace(/^import \{ activeScope \}.*$/m, 'const activeScope = () => undefined')
  writeFileSync(join(dir, `${name}.cjs`), addon)
  writeFileSync(join(dir, `${name}.mjs`), `${own}\n${code}`)
  const child = Bun.spawn(['bun', join(dir, `${name}.mjs`)], {
    env: { ...process.env, FYRQO_ADDON: join(dir, `${name}.cjs`) },
    stdout: 'pipe',
    stderr: 'inherit',
    timeout: 10_000,
  })
  const said = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  return JSON.parse(said)
}

test('each call gets its own result, and the process lives as long as one goes on', async () => {
  const code = `
    const told = async (...of) => { try { return await call(...of) } catch (e) { return String(e) } }
    const first = await Promise.all([told('a', [1]), told('fails', []), told('b', [{ x: 2 }])])
    console.log(JSON.stringify([...first, await told('c', [])]))`
  expect(await run('together', TOGETHER, code)).toEqual([[1], 'Error: no shelf 7', [{ x: 2 }], []])
})

test('the calls of one turn go to the addon together, also those of several requests', async () => {
  const code = `
    const { setTimeout: later } = await import('node:timers/promises')
    const turn = () => new Promise((begun) => setImmediate(begun))
    const request = async (n) => { await turn(); await call('a', [n]); return (await call('b', [n]))[0] }
    const all = await Promise.all([1, 2, 3, 4, 5].map(request))
    await later(1)
    console.log(JSON.stringify([all, addon.hands]))`
  expect(await run('turns', TOGETHER, code)).toEqual([
    [1, 2, 3, 4, 5],
    [5, 5],
  ])
})

test('an addon that has only `call` is used as it is', async () => {
  const code = "console.log(JSON.stringify(await call('a', [1])))"
  expect(await run('alone', ALONE, code)).toEqual(['a', [1]])
})
