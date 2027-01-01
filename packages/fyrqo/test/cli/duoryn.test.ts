/** Functions in an app's own `.duo` files (RFC 0046). The compiler is a stand-in: `e2e/duoryn.test.ts` has the real one. */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { compileRustApp } from '#compiler/rust'
import { awsLambdaAdapter } from '../../src/adapters/aws-lambda/index.ts'
import { cloudflareAdapter } from '../../src/adapters/cloudflare/index.ts'
import { nodeAdapter } from '../../src/adapters/node/index.ts'
import { buildBeside } from '../../src/cli/beside.ts'
import { type BuildResult, build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { devApp } from '../../src/cli/dev.ts'
import { usedOutputs } from '../../src/cli/duo.ts'
import { compileDuo, duoSources } from '../../src/cli/duo-compiler.ts'
import { buildDuoProgram } from '../../src/cli/duo-program.ts'
import { duoModule, syncDuoTypes } from '../../src/cli/duo-types.ts'
import { programOf } from '../../src/cli/languages/build.ts'
import { type System, thisSystem } from '../../src/cli/languages/systems.ts'
import { checkPortable } from '../../src/cli/rust.ts'
import { loadApp } from '../../src/cli/testing/app.ts'
import { buildApp, buildError, island, PAGE, projects } from './fixtures/app.ts'

const { create: createApp, remove } = projects()
afterAll(remove)

const COMPILER = join(import.meta.dir, 'fixtures/duoryn.mjs')
const CONFIG = `export default { duoryn: { compiler: ${JSON.stringify(COMPILER)} } }`
const PRICES = 'use tax\n\n/// Adds two prices.\nfn total(a: Int, b: Int) -> Int { return a + b }\n'
const ROUTE = `import { json } from 'fyrqo/server'
import { total } from 'duo:lib/prices'
export const GET = async ({ url }) => json(await total(Number(url.searchParams.get('a')), 2))
`
const APP = {
  'package.json': '{"type":"module"}',
  'fyrqo.config.ts': CONFIG,
  'src/lib/prices.duo': PRICES,
  'src/lib/tax.duo': '// plus 1\nfn tax(a: Int, b: Int) -> Int { return a + b }\n',
  'src/routes/api/total/+server.ts': ROUTE,
}

/** The WebAssembly modules under `dir`, from there. */
const modules = (dir: string): string[] =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith('.wasm'))
    .sort()

const load = (root: string) => loadConfig(root, 'production')
const total = (a: number) => new Request(`http://app.test/api/total?a=${a}`)
async function ask({ serverEntry }: BuildResult, a: number): Promise<[number, string]> {
  const { handler } = await import(serverEntry)
  const response: Response = await handler(total(a))
  return [response.status, await response.text()]
}

test('the files next to a bundle are those it has code for, also with the paths of Windows', () => {
  const outputs = new Map([
    ['C:\\app\\src\\lib\\sum.duo', 'sum'],
    ['C:\\app\\src\\lib\\tax.duo', 'tax'],
    ['C:\\app\\src\\lib\\old.duo', 'old'],
  ])
  const key = (name: string): string => `fyrqo-duo:C:/app/src/lib/${name}.duo?fyrqo-duo`
  const inputs = {
    [key('sum')]: { bytesInOutput: 9 },
    [key('old')]: { bytesInOutput: 0 },
    'C:/app/src/lib/tax.duo': { bytesInOutput: 9 },
  }
  const output = { bytes: 9, inputs, imports: [], exports: [] }
  expect(usedOutputs(outputs, { outputs: { 'app.js': output } })).toEqual(['sum'])
})

describe('the compiler', () => {
  test('runs once for the same files, and again when one that is used changes', async () => {
    const root = createApp({ ...APP, 'src/lib/other.duo': '// plus 9' })
    const config = await load(root)
    const file = join(root, 'src/lib/prices.duo')
    const first = await compileDuo(config, file)
    expect(first.name).toBe('lib/prices')
    expect(first.sources).toEqual([file, join(root, 'src/lib/tax.duo')])
    // What is in the cache is taken as it is.
    writeFileSync(join(first.wasm, '../library.js'), 'kept')
    expect((await compileDuo(config, file)).js).toBe('kept')
    writeFileSync(join(root, 'src/lib/other.duo'), '// plus 8')
    expect((await compileDuo(config, file)).js).toBe('kept')
    writeFileSync(join(root, 'src/lib/tax.duo'), '// plus 5')
    const second = await compileDuo(config, file)
    expect(second.js).not.toBe('kept')
    expect(second.wasm).not.toBe(first.wasm)
  })

  test('makes a program for the processor of the server, and an old one is refused for ARM64', async () => {
    const root = createApp({
      ...APP,
      'old.mjs': "console.log('duoryn 0.20.0 (portable, WebAssembly)')",
    })
    const config = await load(root)
    const file = await compileDuo(config, join(root, 'src/lib/prices.duo'))
    const made = async (system: System) =>
      readFileSync(await buildDuoProgram(config, [file], 5000, system), 'utf8').split('\n')[1]
    expect(await made('linux-x64')).toBe('// for x86-64')
    // From the cache it is the right one too.
    for (const system of ['linux-arm64', 'linux-arm64-musl', 'linux-arm64'] as const)
      expect(await made(system)).toBe('// for arm64')
    expect(await made('linux-x64')).toBe('// for x86-64')
    const old = { ...config, duoryn: { compiler: 'old.mjs' } }
    await expect(buildDuoProgram(old, [file], 5000, 'linux-arm64')).rejects.toThrow(
      'A program for linux-arm64 needs Duoryn 0.21.0 or newer, and this is 0.20.0',
    )
  })

  test('two builds at the same time give one output', async () => {
    const root = createApp(APP)
    const config = await load(root)
    const file = join(root, 'src/lib/prices.duo')
    const made = await Promise.all([1, 2, 3].map(() => compileDuo(config, file)))
    expect(new Set(made.map((m) => m.wasm)).size).toBe(1)
    expect(readdirSync(join(config.workDir, 'cache/duo'))).toHaveLength(1)
  })

  test('a package that duoryn.toml names is part of the output', () => {
    const root = createApp({
      'src/a.duo': 'use money\nuse ./parts/b\nuse json',
      'src/duoryn.toml': '[dependencies]\nmoney = { path = "../money" }\n',
      'src/parts/b.duo': 'use a',
      'money/src/lib.duo': 'fn pay() {}',
    })
    const files = [...duoSources(join(root, 'src/a.duo')).keys()].map((f) =>
      f.slice(root.length + 1),
    )
    expect(files.sort()).toEqual([
      'money/src/lib.duo',
      'src/a.duo',
      'src/duoryn.toml',
      'src/parts/b.duo',
    ])
  })

  test('a mistake says its file, line, column, reason and code, and shows the line', async () => {
    const root = createApp({ ...APP, 'src/lib/tax.duo': '\nfn tax() { BAD }' })
    const message = await buildError(root)
    expect(message).toContain(
      'src/lib/tax.duo:2:12: type mismatch: expected Int, found Text (E206)',
    )
    expect(message).toMatch(/2 \| fn tax\(\) \{ BAD \}\n.*\^/)
    expect(message).not.toContain(root)
  })

  test('that is not there, or makes no WebAssembly, is an error that says what to do', async () => {
    const named = createApp({
      ...APP,
      'fyrqo.config.ts': "export default { duoryn: { compiler: 'no.mjs' } }",
    })
    expect(await buildError(named)).toContain(
      'There is no Duoryn compiler at no.mjs, which `duoryn.compiler` names.',
    )
    const which = spyOn(Bun, 'which').mockReturnValue(null)
    const from = process.env.FYRQO_DUORYN
    delete process.env.FYRQO_DUORYN
    try {
      const none = createApp({ ...APP, 'fyrqo.config.ts': 'export default {}' })
      expect(await buildError(none)).toContain('https://www.duoryn.com/get-started')
      process.env.FYRQO_DUORYN = COMPILER
      expect(await buildError(none)).toBe('')
      process.env.STAND_IN_NATIVE = '1'
      expect(await buildError(createApp(APP))).toContain('native edition')
    } finally {
      which.mockRestore()
      delete process.env.STAND_IN_NATIVE
      if (from === undefined) delete process.env.FYRQO_DUORYN
      else process.env.FYRQO_DUORYN = from
    }
  })

  test('a name without a file is an error where it is imported', async () => {
    const root = createApp({
      ...APP,
      'src/routes/api/total/+server.ts': ROUTE.replace('prices', 'price'),
    })
    expect(await buildError(root)).toContain(
      'src/routes/api/total/+server.ts: there is no src/lib/price.duo for `duo:lib/price`.',
    )
    writeFileSync(
      join(root, 'src/routes/api/total/+server.ts'),
      ROUTE.replace('lib/prices', '../out'),
    )
    expect(await buildError(root)).toContain('`duo:../out` is not in src/.')
  })
})

/** An adapter that Fyrqo does not know: its functions are always WebAssembly. */
const OWN = "adapter: { name: 'own', serverTarget: 'node', build: async () => {} }, "
/** The forms that this machine can run, each with what the config says for it. */
const FORMS = [
  ['WebAssembly', OWN],
  ...(thisSystem() === 'linux-x64' ? [['a program', ''] as const] : []),
] as const

describe.each(FORMS)('a server with %s', (form, more) => {
  const APP_HERE = { ...APP, 'fyrqo.config.ts': CONFIG.replace('{ ', `{ ${more}`) }
  const native = form === 'a program'
  const create = (files: Record<string, string>): string => createApp({ ...APP_HERE, ...files })

  test('calls the functions, starts once, and has them next to its code', async () => {
    const root = create({})
    const result = await buildApp(root)
    // Without the compiler's own output: only what is in `dist` is there on a host.
    rmSync(join(root, '.fyrqo/cache'), { recursive: true })
    const before = Number(Reflect.get(globalThis, 'standInLoads') ?? 0)
    expect(await Promise.all([ask(result, 1), ask(result, 5)])).toEqual([
      [200, '4'],
      [200, '8'],
    ])
    expect(await ask(result, 2)).toEqual([200, '5'])
    expect(Number(Reflect.get(globalThis, 'standInLoads') ?? 0)).toBe(before + (native ? 0 : 1))
    expect(modules(join(root, 'dist/server'))).toEqual(
      native ? [] : [expect.stringMatching(/^fyrqo-duo-lib-prices-\w+\.wasm$/)],
    )
    expect(existsSync(join(root, 'dist/server/fyrqo-duoryn'))).toBe(native)
    expect(modules(join(root, 'dist/client'))).toEqual([])
    expect(readFileSync(join(root, '.fyrqo/types/duo.d.ts'), 'utf8')).toContain(
      'export function total(a: number, b: number): Promise<number>',
    )
  })

  test('a visitor sees nothing of a stop, and the log has it', async () => {
    const result = await buildApp(create({}))
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const [status, body] = await ask(result, -9)
      expect(status).toBe(500)
      expect(body).not.toContain('below zero')
      expect(log.mock.calls.flat().map(String).join('\n')).toContain(
        'prices.duo:1: a sum below zero',
      )
    } finally {
      log.mockRestore()
    }
  })

  test('arguments that JSON has no form for are an error', async () => {
    const root = create({
      'src/routes/api/total/+server.ts': ROUTE.replace(', 2)', ', new Map())'),
    })
    const result = await buildApp(root)
    const log = spyOn(console, 'error').mockImplementation(() => {})
    await ask(result, 1)
    expect(log.mock.calls.flat().map(String).join('\n')).toContain(
      'cannot go to Duoryn: pass plain data',
    )
    log.mockRestore()
  })

  test('that imports a function and never calls it has no module', async () => {
    const root = create({
      'src/routes/api/total/+server.ts': `import { total } from 'duo:lib/prices'\nexport const GET = () => new Response('none')`,
    })
    const { serverEntry } = await buildApp(root)
    expect(modules(join(root, 'dist'))).toEqual([])
    expect(existsSync(join(root, 'dist/server/fyrqo-duoryn'))).toBe(false)
    const code = readFileSync(join(serverEntry, '../app.js'), 'utf8')
    expect(code).not.toContain('WebAssembly')
    expect(code).not.toContain('fyrqo-duoryn')
  })
})

describe('a server', () => {
  test('without a `duo:` import asks for no compiler and writes nothing', async () => {
    const root = createApp({
      'fyrqo.config.ts': "export default { duoryn: { compiler: 'no.mjs' } }",
      'src/lib/prices.duo': PRICES,
      'src/routes/+page.tsx': 'export default function Home() { return <p>Hi</p> }',
    })
    expect(await buildError(root)).toBe('')
    expect(existsSync(join(root, '.fyrqo/types/duo.d.ts'))).toBe(false)
    expect(existsSync(join(root, '.fyrqo/cache/duo'))).toBe(false)
  })

  for (const [name, adapter, out] of [
    ['Lambda: the module is a file', awsLambdaAdapter(), 'dist/lambda'],
    ['a Worker: the module is imported', cloudflareAdapter(), 'dist/cloudflare/worker'],
  ] as const)
    test(`${name} next to the output of the adapter`, async () => {
      const root = createApp(APP)
      const { outDir } = await load(root)
      const result = await build({ ...(await load(root)), adapter })
      const { clientDir, serverEntry } = result
      await adapter.build({ root, outDir, clientDir, serverEntry, prerendered: [], log: () => {} })
      const [file = ''] = modules(join(root, out))
      expect(file).toMatch(/^fyrqo-duo-lib-prices-\w+\.wasm$/)
      const code = readFileSync(
        join(root, out, out.endsWith('worker') ? 'index.js' : 'index.mjs'),
        'utf8',
      )
      expect(code).toContain(`./${file}`)
      expect(new RegExp(`from\\s*"\\./${file}"`).test(code)).toBe(out.endsWith('worker'))
    })
})

test('Node: the program is next to the output of the adapter, and can be started', async () => {
  if (thisSystem() !== 'linux-x64') return
  const root = createApp(APP)
  const adapter = nodeAdapter()
  const { outDir } = await load(root)
  const { clientDir, serverEntry } = await build({ ...(await load(root)), adapter })
  await adapter.build({ root, outDir, clientDir, serverEntry, prerendered: [], log: () => {} })
  expect(statSync(join(root, 'dist/node/fyrqo-duoryn')).mode & 0o100).toBe(0o100)
  expect(modules(join(root, 'dist/node'))).toEqual([])
  expect(readFileSync(join(root, 'dist/node/index.js'), 'utf8')).toContain('./fyrqo-duoryn')
})

describe('a Rust server', () => {
  const rust = (more = ''): string =>
    `export default { backend: { runtime: 'rust', system: 'linux-x64'${more} }, duoryn: { compiler: ${JSON.stringify(COMPILER)}, processes: 2 } }`
  const files = {
    ...APP,
    'src/routes/+page.tsx': 'export default () => <p>Shop</p>',
    'src/lib/own.duo': PRICES,
  }

  test('calls the program itself, which has the files of its code and of the JavaScript beside it', async () => {
    const both = `import { json } from 'fyrqo/server'
import { total } from 'duo:lib/own'
import { shout } from 'shout'
export const GET = async (ctx) => shout(ctx.request, await total(3, 2))
`
    const config = await load(
      createApp({
        ...files,
        'fyrqo.config.ts': rust(),
        'node_modules/shout/index.js':
          "exports.shout = async (request, n) => new Response(new URL(request.url).pathname + n + '!')",
        'src/routes/api/both/+server.ts': both,
      }),
    )
    const program = await programOf(config)
    if (!program) throw new Error('no program')
    const { root, srcDir } = config
    const app = await compileRustApp({ root, srcDir, beside: true, program: program.options })
    expect(app.called).toEqual(['duo:lib/prices'])
    expect(app.code).toContain('processes: Some(2), shared: true, time_limit: 30000 })')
    await buildBeside(config, app.staying, () => {}, program)
    const dir = join(config.outDir, 'server')
    expect(existsSync(join(dir, 'fyrqo-duoryn'))).toBe(false)
    expect(await program.build(app.called, dir)).toEqual([
      'lib/own.duo: program (linux-x64)',
      'lib/prices.duo: program (linux-x64)',
    ])
    expect(existsSync(join(dir, 'fyrqo-duoryn'))).toBe(true)
    expect(modules(dir)).toEqual([])
    // Without one the program of an earlier build goes.
    const without = await programOf(config)
    expect(await without?.build([], dir)).toEqual([])
    expect(existsSync(join(dir, 'fyrqo-duoryn'))).toBe(false)
  })

  test('leaves the functions to JavaScript where Duoryn has no native form', async () => {
    const other = rust().replace('linux-x64', 'macos-arm64')
    const config = await load(createApp({ ...files, 'fyrqo.config.ts': other }))
    const program = await programOf(config)
    // The compiler of these tests writes no library that could be a part of the server.
    const found = await program?.options.functions('duo:lib/own', join(config.srcDir, 'x.ts'))
    expect(found?.get('total')?.at).toBe('none')
    const { root, srcDir } = config
    const options = { root, srcDir, beside: true, program: program?.options }
    const app = await compileRustApp(options)
    expect(app.called).toEqual([])
    expect(app.staying?.units.size).toBeGreaterThan(0)
    expect(await program?.build(app.called, join(config.outDir, 'server'))).toEqual([])
  })

  test('is what `portable` asks about on every machine', async () => {
    const root = createApp({
      ...files,
      'fyrqo.config.ts': CONFIG.replace('{ ', '{ portable: true, '),
    })
    const config = await load(root)
    expect(await checkPortable(config)).toBeNull()
  })
})

describe('what a function may use', () => {
  const FILES =
    'fn total(a: Int, b: Int) -> Int uses files { return a + b }\nfn other(a: Int, b: Int) -> Int { return a + b }\n'
  const withFiles = (config: string, route = ROUTE): Record<string, string> => ({
    ...APP,
    'fyrqo.config.ts': CONFIG.replace('{ ', `{ ${config}`),
    'src/lib/prices.duo': FILES,
    'src/routes/api/total/+server.ts': route,
  })
  const REASON =
    "src/routes/api/total/+server.ts: `total` of src/lib/prices.duo can't run on a host of another adapter. It needs files, which WebAssembly does not have."

  test('is what the form on the target has', async () => {
    expect(await buildError(createApp(withFiles(OWN)))).toBe(REASON)
    if (thisSystem() !== 'linux-x64') return
    const result = await buildApp(createApp(withFiles('')))
    expect(await ask(result, 1)).toEqual([200, '3'])
  })

  test('is asked of the functions that are imported', async () => {
    const other = ROUTE.replace('{ total }', '{ other as total }')
    expect(await buildError(createApp(withFiles(OWN, other)))).toBe('')
    const all = ROUTE.replace('{ total }', '* as prices').replace('total(N', 'prices.total(N')
    expect(await buildError(createApp(withFiles(OWN, all)))).toBe(REASON)
    const later = `export const GET = async () => Response.json(await (await import('duo:lib/prices')).total(1, 2))`
    expect(await buildError(createApp(withFiles(OWN, later)))).toBe(REASON)
    expect(
      await buildError(createApp(withFiles(OWN, `export { total as GET } from 'duo:lib/prices'`))),
    ).toBe(REASON)
  })

  test('is never more than WebAssembly has in an island', async () => {
    const root = createApp({
      ...withFiles(''),
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island("import { total } from 'duo:lib/prices'", '').replace(
        '() => {}',
        '() => total(1, 2)',
      ),
    })
    expect(await buildError(root)).toContain(
      "src/components/Cart.tsx: `total` of src/lib/prices.duo can't run in the browser. It needs files, which WebAssembly does not have.",
    )
  })
})

describe('an island', () => {
  const files = {
    ...APP,
    'src/routes/+page.tsx': PAGE,
    'src/components/Cart.tsx': island("import { total } from 'duo:lib/prices'", '').replace(
      '() => {}',
      '() => total(1, 2)',
    ),
  }

  test('fetches the module from an address made of its content', async () => {
    const root = createApp({
      ...files,
      'src/routes/api/total/+server.ts': 'export const GET = () => new Response()',
    })
    const { clientDir } = await buildApp(root)
    const [file = '', ...more] = modules(clientDir)
    expect(more).toEqual([])
    const scripts = readdirSync(clientDir, { recursive: true })
      .map(String)
      .filter((name) => name.endsWith('.js'))
    const having = scripts.filter((name) =>
      readFileSync(join(clientDir, name), 'utf8').includes(`"/${file}"`),
    )
    // Not in the island itself: the first call loads it.
    expect(having).toHaveLength(1)
    expect(having[0]).not.toContain('Cart')
  })

  test('may not have a .server.duo file', async () => {
    const root = createApp({
      ...files,
      'src/lib/prices.server.duo': PRICES,
      'src/components/Cart.tsx': files['src/components/Cart.tsx'].replace(
        'lib/prices',
        'lib/prices.server',
      ),
    })
    expect(await buildError(root)).toContain('src/lib/prices.server.duo is server-only')
  })
})

test('the dev server takes a change of a .duo file, also of one that is only used', async () => {
  const root = createApp({ ...APP, 'src/routes/+page.tsx': 'export default () => <p>Home</p>' })
  const app = await devApp({ root, overrides: {} })
  const get = async () => {
    const response = await app.fetch(total(1), { upgrade: () => false, timeout: () => {} })
    return response?.text()
  }
  const edit = (file: string, text: string): Promise<string> => {
    const { promise, resolve } = Promise.withResolvers<string>()
    app.publish = resolve
    writeFileSync(join(root, file), text)
    return promise
  }
  try {
    expect(await get()).toBe('4')
    await edit('src/lib/tax.duo', '// plus 10\n')
    expect(await get()).toBe('13')
    expect(await edit('src/lib/prices.duo', `${PRICES}BAD\n`)).toContain('src/lib/prices.duo:5:1')
    await edit('src/lib/prices.duo', `${PRICES}// plus 20\n`)
    expect(await get()).toBe('33')
  } finally {
    await app.stop()
  }
}, 25_000)

test('the dev server has a function that only the server can run, and its call says so', async () => {
  // A program of another system does not start here, so the functions are WebAssembly.
  const system = thisSystem() === 'linux-x64-musl' ? 'linux-x64' : 'linux-x64-musl'
  const root = createApp({
    ...APP,
    'src/lib/prices.duo': PRICES.replace('-> Int', '-> Int uses files'),
    'src/routes/+page.tsx': 'export default () => <p>Home</p>',
  })
  const app = await devApp({ root, overrides: { system } })
  try {
    const get = (path: string) =>
      app.fetch(new Request(`http://localhost${path}`), { upgrade: () => false, timeout: () => {} })
    expect((await get('/'))?.status).toBe(200)
    const failed = await get('/api/total?n=1')
    expect(failed?.status).toBe(500)
    expect(await failed?.text()).toContain("total can't run here: it needs files")
  } finally {
    await app.stop()
  }
}, 25_000)

test('the test kit calls the functions', async () => {
  const app = await loadApp(createApp(APP))
  expect(await (await app(total(4))).text()).toBe('7')
})

describe('the types', () => {
  /** What Duoryn 0.8.0 writes, and the file it is of. */
  const REAL = `// Types of prices.js, written by the Duoryn compiler.

export interface Order {
  cents: number[];
  percent: number;
}

export interface OrderInput {
  cents: number[];
  percent?: number;
}

export type Kind = { kind: "Small" } | { kind: "Big"; value: number };

export class DuorynError extends Error {
  readonly failed: boolean;
}

export default function load(module: WebAssembly.Module): {
  /** \`fn total(order: Order) -> Result<Int>\` */
  total(order: OrderInput): number;
  /** \`fn delete(function: Int) -> Kind\` */
  delete(function_: number): Kind;
};
`
  const SOURCE = `/// An order.
record Order { cents: List<Int>, percent: Int = 19 }

enum Kind { Small, Big(value: Int) }

/// Adds up an order.
/// It ends */ here.
fn total(order: Order) -> Result<Int> { return Ok(1) }
fn delete(function: Int) -> Kind { return Kind.Small }
`
  test('are those of the compiler, with promises and the comments of the file', () => {
    expect(duoModule({ name: 'lib/prices', types: REAL }, SOURCE)).toMatchSnapshot()
  })

  test('of all files come from sync, and stay as they are without a compiler', async () => {
    const root = createApp({ ...APP, 'src/main.duo': 'fn main() {}' })
    const file = join(root, '.fyrqo/types/duo.d.ts')
    const said: string[] = []
    const sync = async (config = CONFIG) => {
      writeFileSync(join(root, 'fyrqo.config.ts'), config)
      const app = await load(root)
      const compiler = config === CONFIG ? COMPILER : 'no.mjs'
      return syncDuoTypes(app.workDir, [{ ...app, duoryn: { compiler } }], (m) => said.push(m))
    }
    expect(await sync()).toBe(2)
    const text = readFileSync(file, 'utf8')
    expect(text).toContain("declare module 'duo:lib/prices' {")
    expect(text).toContain("declare module 'duo:lib/tax' {")
    expect(said).toEqual([])
    await sync('export default {}')
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(said).toEqual([expect.stringContaining('.fyrqo/types/duo.d.ts is as it was')])
    // One with a mistake keeps its types. The files that use it say nothing more.
    said.length = 0
    writeFileSync(join(root, 'src/lib/tax.duo'), 'BAD')
    expect(await sync()).toBe(2)
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(said.filter((m) => m.includes('src/lib/tax.duo:1:1'))).toHaveLength(1)
    expect(said).toHaveLength(1)
    // A module that is gone has no types.
    mkdirSync(join(root, 'away'))
    for (const name of ['prices', 'tax'])
      renameSync(join(root, `src/lib/${name}.duo`), join(root, `away/${name}.duo`))
    expect(await sync()).toBe(0)
    expect(existsSync(file)).toBe(false)
  })
})
