import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  compileRustApp,
  emitModule,
  PortableError,
  scanModule,
} from '../../src/compiler/rust/index.ts'

const ID = 'src/lib/plans.ts'
const emit = (source: string, id = ID, dev = false): string =>
  emitModule(scanModule(`/app/${id}`, id, source), { resolve: () => undefined, dev })

/** The refusal of `source`, or a failed test. */
function refusal(run: () => unknown): PortableError {
  try {
    run()
  } catch (e) {
    if (e instanceof PortableError) return e
    throw e
  }
  throw new Error('It was compiled')
}

const HEAD = `import { error } from 'fyrqo/server'
import dayjs from 'dayjs'
const ALL = [3, 1, 2]
let count = 0
function setup() { count = 5 }
`
const TOP =
  'Only imports, exports, types and declarations are portable at the top level of a module'

describe('what a module would run when it is loaded stops the build', () => {
  const statements: Record<string, [code: string, hint: string]> = {
    'a call': ['setup()', 'Call it in `onStart` of src/hooks.ts'],
    'an awaited call': ['await setup()', 'Call it in `onStart` of src/hooks.ts'],
    'a method that changes a constant': ['ALL.sort()', 'Give a constant its whole value'],
    'a method that changes it, returning it too': ['ALL.reverse()', 'Give a constant'],
    'a call of a global': ['Object.assign(ALL, { a: 1 })', 'Give a constant its whole value'],
    'a call of a package': ["dayjs.extend('utc')", 'Give a constant its whole value'],
    'a log of what a function gives': ['console.log(setup())', 'Give a constant its whole value'],
    'a log that counts': ['console.log(count++)', 'Give a constant its whole value'],
    'a branch for servers': ["typeof window === 'undefined' && setup()", 'Give a constant'],
    'a branch the build always takes': ["if ('a' === 'a') setup()", 'Give a constant'],
    'an assignment': ['count = 7', 'Give a constant its whole value'],
    'an assignment to a member': ['ALL[0] = 7', 'Give a constant its whole value'],
    'an increment': ['count++', 'Give a constant its whole value'],
    'a deletion': ['delete ALL[0]', 'Give a constant its whole value'],
    'a condition': ['if (ALL.length > 2) setup()', 'Give a constant its whole value'],
    'a condition with another branch': ['if (false) { } else setup()', 'Give a constant'],
    'a check': ["if (!ALL[0]) throw error(500, 'No plans')", 'Give a constant'],
    'a thrown error': ["throw new Error('No plans')", 'Check it in `onStart` of src/hooks.ts'],
    'a try': ['try { setup() } catch {}', 'Check it in `onStart` of src/hooks.ts'],
    'a for…of': ['for (const plan of ALL) count += plan', 'Give a constant its whole value'],
    'a for…in': ['for (const key in ALL) count++', 'Give a constant its whole value'],
    'a for': ['for (let i = 0; i < 3; i++) count += i', 'Give a constant its whole value'],
    'a while': ['while (count < 3) count++', 'Give a constant its whole value'],
    'a do…while': ['do count++; while (count < 3)', 'Give a constant its whole value'],
    'a switch': ['switch (count) { case 0: setup() }', 'Give a constant its whole value'],
    'a block': ['{ setup() }', 'Give a constant its whole value'],
    'a label': ['again: for (;;) break again', 'Give a constant its whole value'],
    'a namespace with code': ['namespace Plans { setup() }', 'Give a constant its whole value'],
    'a namespace with a value': ['namespace Plans { export const free = 1 }', 'Give a constant'],
    'a resource that is let go of': ['using file = open()', 'Give a constant its whole value'],
    'an import by require': ["import fs = require('fs')", 'Give a constant its whole value'],
    'an export by assignment': ['export = ALL', 'Give a constant its whole value'],
    'a debugger': ['debugger', 'Give a constant its whole value'],
  }
  for (const [name, [code, hint]] of Object.entries(statements))
    test(name, () => {
      const e = refusal(() => emit(HEAD + code))
      expect(e.message).toContain(TOP)
      expect(e.message).toContain(hint)
      expect([e.line, e.column]).toEqual([6, 1])
      expect(e.message).toContain(`>    6 | ${code}`)
    })

  test('in any kind of module', () => {
    for (const id of ['src/routes/+page.tsx', 'src/routes/api/+server.ts', 'src/hooks.ts'])
      expect(refusal(() => emit(`${HEAD}setup()`, id)).message).toContain(TOP)
  })
})

describe('what adds nothing to run stays', () => {
  const plain = emit(HEAD)
  const allowed: Record<string, string> = {
    'an empty statement': ';;',
    'a directive': "'use strict'",
    types: 'type A = string\ninterface B { a: A }\nexport type C = B',
    'the types of an overload': 'function setup(): void',
    'a declared value': 'declare const VERSION: string\ndeclare let build: number',
    'a declared function, class and enum':
      'declare function f(): void\ndeclare class K {}\ndeclare enum E { A }\nexport declare const Z: 1',
    'declared modules':
      "declare module 'x' { export const y: number }\ndeclare global { var z: 1 }",
    'a namespace of types': 'namespace T { export type Q = 1; export interface R { q: Q } }',
    'an import of types by require': "import type P = require('p')",
    'an enum with values that code works out': 'enum Level { Low = "low".length, High }',
    'a branch for browsers': "if (typeof window !== 'undefined') setup()",
    'one written the other way round': "if ('undefined' != typeof document) { setup() }",
    'one with more to ask': "if (!(typeof window === 'undefined') && ALL.length) setup()",
    'a branch for the dev stage of a build': 'if (false) setup()',
    'one for all but production, inlined': "if ('production' !== 'production') setup()",
    'a branch for browsers as one expression': "typeof window !== 'undefined' && setup()",
    'one a server never takes': "typeof window === 'undefined' || setup()",
    'the hot reload of a dev server': 'if (import.meta.hot) import.meta.hot.accept()',
    'the same as a chain': 'import.meta.hot?.dispose(() => setup())',
    'a line for the log': "console.log('loaded', ALL.length, new Date().toISOString())",
    'one that a package colours': 'console.info(dayjs().format(), JSON.stringify(ALL, null, 2))',
  }
  for (const [name, code] of Object.entries(allowed))
    test(name, () => {
      const source = name === 'a directive' ? `${code}\n${HEAD}` : HEAD + code
      expect(emit(source)).toBe(plain)
    })

  test('a default export, by its name or in place', () => {
    const page = 'src/routes/+page.tsx'
    const code = emit('const Page = () => <p>1</p>\nexport default Page', page)
    expect(code).toContain('c_Page')
    expect(emit('export default () => <p>1</p>', page)).toContain('<p>1</p>')
    const job = "import { job } from 'fyrqo/jobs'\nexport default job({ run: () => 1 })"
    expect(emit(job, 'src/jobs/mail.ts')).toContain('fyrqo::Value::Number(1.0)')
    expect(refusal(() => emit(`${HEAD}export default setup()`)).message).toContain(
      'This default export is not portable',
    )
  })

  test('a check beside a dev bundle, where a branch for the dev stage does run', () => {
    expect(emit(`${HEAD}if (true) setup()`, ID, true)).toBe(plain)
    expect(emit(`${HEAD}if ('development' !== 'production') setup()`, ID, true)).toBe(plain)
    expect(emit(`${HEAD}true && setup()`, ID, true)).toBe(plain)
    expect(refusal(() => emit(`${HEAD}if (true) setup()`)).message).toContain(TOP)
    expect(refusal(() => emit(`${HEAD}if (count) setup()`, ID, true)).message).toContain(TOP)
  })

  test('a branch for browsers asks for a name no server has, and the module does not declare', () => {
    const refused = (code: string) =>
      expect(refusal(() => emit(HEAD + code)).message).toContain(TOP)
    refused("if (typeof window === 'undefined') setup()")
    refused("if (typeof navigator !== 'undefined') setup()")
    refused("if (typeof fetch !== 'undefined') setup()")
    refused("const window = 1\nif (typeof window !== 'undefined') setup()")
    refused("if (setup() && typeof window !== 'undefined') setup()")
  })
})

describe('an import that names nothing', () => {
  const page = 'export default function P() { return <p>1</p> }'
  const island =
    "'use island'\nimport { Chart } from 'chart.js'\nimport { signal } from 'fyrqo'\nexport function Sales() { const n = signal(1); return <button onClick={() => n.value++}>{n.value}</button> }"
  const PAGE = 'src/routes/+page.tsx'
  const ISLAND = 'src/components/Sales.tsx'

  test('of a module of the app stops the build', () => {
    for (const from of ['./setup.ts', '../lib/setup', '/src/setup.ts']) {
      const e = refusal(() => emit(`${page}\nimport '${from}'`, PAGE))
      expect(e.message).toContain(`\`import '${from}'\` is there for what the module does`)
      expect(e.message).toContain('Export a function from it')
      expect([e.line, e.column]).toEqual([2, 1])
    }
    expect(refusal(() => emit(`import {} from './setup.ts'`)).message).toContain('Export a')
    expect(refusal(() => emit(`import './setup.ts'\n${island}`, ISLAND)).message).toContain(
      'Export a function from it',
    )
  })

  test('of a package stops it too, except next to an island: that is for the browser', () => {
    const e = refusal(() => emit(`import 'dotenv/config'\n${page}`, PAGE))
    expect(e.message).toContain("`import 'dotenv/config'` is there for what the package does")
    const code = emit(`import 'chartjs-adapter-dayjs'\n${island}`, ISLAND)
    expect(code).toBe(emit(island, ISLAND))
  })

  test('of a style sheet, of types or of Fyrqo has nothing to run', () => {
    const plain = emit(page, PAGE)
    for (const code of [
      "import './page.css'",
      "import './page.css?inline'",
      "import '@fontsource/inter/400.css'",
      "import 'fyrqo/server-only'",
      "import type { Plan } from './plans'",
      "import { type Plan } from './plans'",
    ])
      expect(emit(`${page}\n${code}`, PAGE)).toBe(plain)
  })

  test('a module with an island may set up a package for the browser, and nothing portable', () => {
    const plain = emit(island, ISLAND)
    expect(emit(`${island}\nChart.register(Chart.Bar)`, ISLAND)).toBe(plain)
    expect(emit(`${island}\nwindow.charts = new Map()`, ISLAND)).toBe(plain)
    const own = 'let shown = 1\n'
    expect(refusal(() => emit(`${island}\n${own}shown = 2`, ISLAND)).message).toContain(TOP)
    expect(refusal(() => emit(`${island}\nChart.register(signal)`, ISLAND)).message).toContain(TOP)
  })
})

describe('in an app', () => {
  const folders: string[] = []
  afterAll(() => {
    for (const dir of folders) rmSync(dir, { recursive: true, force: true })
  })
  const compile = (files: Record<string, string>, include = ['/api']) => {
    const root = mkdtempSync(join(tmpdir(), 'fyrqo-top-'))
    folders.push(root)
    for (const [f, s] of Object.entries(files)) {
      mkdirSync(dirname(join(root, f)), { recursive: true })
      writeFileSync(join(root, f), s)
    }
    return compileRustApp({ root, srcDir: join(root, 'src'), routes: { include } })
  }
  const API = {
    'src/routes/api/+server.ts':
      "import { json } from 'fyrqo/server'\nexport const GET = () => json({ ok: true })",
  }

  test('a package that is a style sheet is one, whatever its name', async () => {
    const files = {
      'node_modules/@fontsource/inter/package.json':
        '{ "name": "@fontsource/inter", "main": "index.css" }',
      'node_modules/@fontsource/inter/index.css': '',
      'node_modules/dotenv/package.json': '{ "name": "dotenv", "main": "index.js" }',
      'node_modules/dotenv/index.js': '',
    }
    const endpoint = (from: string) => ({
      'src/routes/api/+server.ts': `import '${from}'\n${API['src/routes/api/+server.ts']}`,
    })
    await compile({ ...files, ...endpoint('@fontsource/inter') })
    await expect(compile({ ...files, ...endpoint('dotenv') })).rejects.toThrow("`import 'dotenv'`")
  })

  test('a layout an endpoint is under counts when its guard or hooks are used, whole', async () => {
    const layout = (code: string) => ({
      ...API,
      'src/routes/+layout.tsx': `${code}\nexport default function L(props) { return <main>{props.children}</main> }`,
      'src/routes/setup.ts': 'export function start() {}\nstart()',
    })
    const guard = "export const guard = (ctx) => ctx.session.has('user')"
    // Only its rules are read: nothing of it is compiled.
    await compile(layout("import './setup'\nconsole.log('site')"))
    await compile(layout(guard))
    await expect(compile(layout(`import './setup'\n${guard}`))).rejects.toThrow(
      'src/routes/setup.ts:2:1: Only imports, exports',
    )
    await expect(compile(layout(`${guard}\nlet n = 1\nn = 2`))).rejects.toThrow(TOP)
  })

  const page = (code: string, more: Record<string, string>) =>
    compile({ 'src/routes/+page.tsx': `${code}\nexport default () => <p>1</p>`, ...more }, ['/**'])

  test('a module imported for what it does is loaded, and its own top level is checked', async () => {
    const setup = "import '../lib/setup'"
    const { code } = await page(setup, {
      'src/lib/setup.ts': "export const at = Date.now()\nif (typeof window !== 'undefined') at()",
    })
    // Its constants are made where JavaScript makes them: before those of the page.
    const own = code.slice(code.indexOf('pub mod m_src_routes_page {')).split('\npub mod ')[0]
    expect(own).toContain('super::m_src_lib_setup::load()?')
    await expect(page(setup, { 'src/lib/setup.ts': 'let n = 0\nn = 1' })).rejects.toThrow(
      'src/lib/setup.ts:2:1: Only imports, exports',
    )
  })

  test('the setup of packages for the browser may be in a file that only islands import', async () => {
    const island = `import { signal } from 'fyrqo'
import '../lib/charts'
export function Sales() { const n = signal(1); return <button onClick={() => n.value++}>{n.value}</button> }`
    const files = {
      'src/lib/charts.ts':
        "import { Chart, registerables } from 'chart.js'\nChart.register(...registerables)",
      'src/components/Sales.tsx': island,
    }
    const shown = "import { Sales } from '../components/Sales'"
    await page(shown, files)
    await expect(
      compile(
        {
          'src/routes/+page.tsx': `${shown}\nexport default () => <Sales />`,
          'src/routes/about/+page.tsx': "import '../../lib/charts'\nexport default () => <p>2</p>",
          ...files,
        },
        ['/**'],
      ),
    ).rejects.toThrow('src/lib/charts.ts:2:1: Only imports, exports')
  })
})
