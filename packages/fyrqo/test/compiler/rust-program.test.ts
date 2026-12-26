/**
 * Functions of another language in a program beside a Rust server (RFC 0046): what the compiled code calls, and what it
 * says of the program. `crates/fyrqo-server/tests/program.rs` has the calls themselves.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileRustApp, type ProgramOptions } from '#compiler/rust'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-rust-program-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const PAGE = 'export default () => <h1>Shop</h1>\n'
let made = 0
async function compile(route: string, more: Partial<ProgramOptions> = {}, beside = false) {
  const dir = join(root, String(++made))
  for (const [file, text] of [
    ['src/routes/+page.tsx', PAGE],
    ['src/routes/api/+server.ts', route],
  ] as const) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  const read: string[] = []
  const app = await compileRustApp({
    root: dir,
    srcDir: join(dir, 'src'),
    beside,
    program: {
      scheme: 'duo:',
      language: 'Duoryn',
      error: 'DuorynError',
      settings: 'duoryn',
      file: 'fyrqo-duoryn',
      timeLimit: 30_000,
      functions: async (source, from) => {
        read.push(`${source} ${from.slice(dir.length + 1)}`)
        return new Map([['total', { unit: 'lib/prices.total', takes: 1 }]])
      },
      ...more,
    },
  })
  return { ...app, read }
}

const CALL = `import { json } from 'fyrqo/server'
import { total } from 'duo:lib/prices'
export const GET = async () => json({ sum: await total([1, 2]) })
`

describe('a function of the program beside the server', () => {
  test('is called by the Rust code itself', async () => {
    const { code, called, read, staying } = await compile(CALL)
    expect(code).toContain(
      'fyrqo::program::call(fyrqo::program::Function { language: "Duoryn", error: "DuorynError", unit: "lib/prices.total", name: "total", takes: 1, library: None }, &[',
    )
    expect(code).toContain(
      '.program(fyrqo::program::Program { file: "fyrqo-duoryn", language: "Duoryn", settings: "duoryn", processes: None, shared: false, time_limit: 30000 })',
    )
    expect(called).toEqual(['duo:lib/prices'])
    expect(read).toEqual(['duo:lib/prices src/routes/api/+server.ts'])
    expect(staying).toBeUndefined()
  })

  test('that is in the server itself has its library there, and no program', async () => {
    const asked: string[] = []
    const { code, called, inside } = await compile(CALL, {
      processes: 3,
      functions: async () => new Map([['total', { unit: 'total', takes: 1, at: 'inside' }]]),
      library: async (source) => {
        asked.push(source)
        return { code: 'pub static CODE: () = ();', lines: 12 }
      },
    })
    expect(code).toContain(
      'unit: "total", name: "total", takes: 1, library: Some(super::duo_lib_prices_0::LIBRARY) }, &[',
    )
    expect(code).toContain('pub mod duo_lib_prices_0 {\npub static CODE: () = ();')
    expect(code).toContain(
      'lines: 12, settings: "duoryn", processes: Some(3), time_limit: 30000 };',
    )
    expect(code).not.toContain('.program(')
    expect([called, inside, asked]).toEqual([[], ['duo:lib/prices'], ['duo:lib/prices']])
  })

  test('that has no form here is JavaScript, and nobody makes a library of it', async () => {
    const { code, inside, staying } = await compile(
      CALL,
      {
        functions: async () =>
          new Map([['total', { unit: 'lib/prices.total', takes: 1, at: 'none' }]]),
        library: () => Promise.reject(new Error('not asked for')),
      },
      true,
    )
    expect(inside).toEqual([])
    expect(staying?.units.size).toBe(1)
    expect(code).not.toContain('fyrqo::program::')
  })

  test('has the settings of the app', async () => {
    const { code } = await compile(CALL, { processes: 3, timeLimit: 0 })
    expect(code).toContain('processes: Some(3), shared: false, time_limit: 0 }')
  })

  test('waits like every other one: a promise that is kept, and several together', async () => {
    const { code } = await compile(`import { json } from 'fyrqo/server'
import { total } from 'duo:lib/prices'
export const GET = async () => {
  const [a, b] = await Promise.all([total([1]), total([2])])
  return json({ a, b })
}
`)
    expect(code.match(/fyrqo::program::call\(/g)).toHaveLength(2)
  })

  test('that the file does not have stops the build', async () => {
    await expect(compile(CALL.replace('{ total }', '{ total, sum }'))).rejects.toThrow(
      /`?sum`?.*duo:lib\/prices|duo:lib\/prices.*sum/,
    )
  })

  test('that only code which stays JavaScript calls is not the server’s to start', async () => {
    const { code, called, staying, read } = await compile(
      `import { json } from 'fyrqo/server'
import { total } from 'duo:lib/prices'
import { Odd } from 'some-package'
const checked = async (cents: number[]) => {
  const odd = new Odd()
  return odd.of(await total(cents)) ? 1 : 0
}
export const GET = async () => json(await checked([1, 2]))
`,
      {},
      true,
    )
    expect([...(staying?.units.values() ?? [])].flat().map(({ label }) => label)).toEqual([
      'checked()',
    ])
    expect(read).toHaveLength(1)
    expect(called).toEqual([])
    expect(code).not.toContain('.program(')
  })
})
