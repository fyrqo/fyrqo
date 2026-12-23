import { afterAll, describe, expect, test } from 'bun:test'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BuildConfig } from 'bun'
import { nodeAdapter } from '../../src/adapters/node/index.ts'
import { staticAdapter } from '../../src/adapters/static/index.ts'
import { bundleServerPackages, packageNotes } from '../../src/cli/server-packages.ts'
import { loadApp } from '../../src/cli/testing/app.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
const moved = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-moved-')))
afterAll(() => {
  remove()
  rmSync(moved, { recursive: true, force: true })
})

type Files = Record<string, string>
type Options = {
  inProcess?: boolean
  dev?: boolean
  adapter?: { name: string; serverTarget: 'node' }
  /** Links below `node_modules`, each with its target. */
  links?: Files
}

/** One installed package: its package.json, its `index.js` and other files. */
const pkg = (name: string, code: string, json: object = {}, more: Files = {}): Files => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', ...json }),
  [`node_modules/${name}/index.js`]: code,
  ...Object.fromEntries(
    Object.entries(more).map(([file, text]) => [`node_modules/${name}/${file}`, text]),
  ),
})
const module = { type: 'module' }
const readsText = `const { readFileSync } = require('node:fs')
exports.text = () => readFileSync(__dirname + '/text.txt', 'utf8')`

/** Bundles `app` with the installed `files` as the build does, and shows what is in the output. */
async function bundle(
  app: string,
  files: Files,
  { adapter, links = {}, ...options }: Options = {},
) {
  const root = create({ ...files, 'app.js': app })
  for (const [link, to] of Object.entries(links)) symlinkSync(to, join(root, 'node_modules', link))
  const outDir = join(root, 'dist')
  const config: BuildConfig = {
    entrypoints: [join(root, 'app.js')],
    outdir: join(outDir, 'server'),
    naming: 'app.js',
    target: 'node',
    format: 'esm',
    minify: true,
    metafile: true,
  }
  const plain = await Bun.build({ ...config, outdir: join(root, 'plain') })
  const { server, packages } = await bundleServerPackages(
    config,
    { root, adapter, backend: { runtime: 'ts' } },
    { outDir, ...options },
  )
  expect(server.success).toBe(true)
  const copies = join(outDir, 'node_modules')
  return {
    root,
    outDir,
    copies,
    packages,
    text: readFileSync(join(outDir, 'server/app.js'), 'utf8'),
    plain: await plain.outputs[0]?.text(),
    /** Every package in the output, as `path@version`. */
    installed: existsSync(copies)
      ? [...new Bun.Glob('**/package.json').scanSync(copies)]
          .map((file) => {
            const { version } = JSON.parse(readFileSync(join(copies, file), 'utf8'))
            return `${file.replaceAll('\\', '/').replace('/package.json', '')}@${version}`
          })
          .sort()
      : [],
    /** The output's exports, after it was moved away from the project and its `node_modules`. */
    async run(): Promise<Record<string, unknown>> {
      const to = mkdtempSync(join(moved, 'app-'))
      cpSync(outDir, to, { recursive: true, verbatimSymlinks: true })
      rmSync(root, { recursive: true })
      return import(join(to, 'server/app.js'))
    },
  }
}

describe('which packages a bundle cannot hold', () => {
  const use = "import * as pkg from 'pkg'\nexport const out = pkg"
  const native = { optionalDependencies: { 'pkg-native': '1.0.0' } }

  test.each<[string, Files]>([
    ['__dirname', pkg('pkg', readsText)],
    ['__filename', pkg('pkg', "exports.dir = require('node:path').dirname(__filename)")],
    ['import.meta.url', pkg('pkg', 'export const at = new URL("./a", import.meta.url)', module)],
    ['import.meta.dirname', pkg('pkg', 'export const at = import.meta.dirname + "/a"', module)],
    [
      'a path for require put together',
      pkg('pkg', "exports.load = (name) => require('./lang/' + name)"),
    ],
    [
      'a path for import() put together',
      pkg('pkg', `export const load = (name) => import(\`./lang/\${name}.js\`)`, module),
    ],
    [
      'the path of its own file',
      pkg('pkg', "exports.worker = require.resolve('./worker.js')", {}, { 'worker.js': '' }),
    ],
    ['a native addon', pkg('pkg', "module.exports = require('./a.node')", {}, { 'a.node': '' })],
    [
      'an addon compiled on install',
      pkg('pkg', "exports.load = (find) => find('pkg')", {}, { 'binding.gyp': '{}' }),
    ],
    [
      'a native part in a package per platform',
      {
        ...pkg('pkg', "exports.load = () => require('pkg-' + 'native')", native),
        ...pkg('pkg-native', '', { os: [process.platform], cpu: [process.arch] }),
      },
    ],
  ])('%s: it stays an import and is copied', async (_, files) => {
    const { text, packages, installed } = await bundle(use, files)
    expect(packages?.copied).toEqual(['pkg'])
    expect(packages?.left).toEqual([])
    expect(installed).toContain('pkg@1.0.0')
    expect(text).toMatch(/(?:from\s*|\)\()"pkg"/)
  })

  test.each<[string, Files]>([
    ['ordinary code', pkg('pkg', "exports.greet = () => require('node:path').sep")],
    [
      'names in text and comments',
      pkg('pkg', 'exports.a = "__dirname, (__filename) and import.meta.url" // __dirname'),
    ],
    [
      'its folder handed on to shorten a stack trace',
      pkg('pkg', 'exports.a = (fail, error) => fail(error, error.stack, __dirname)'),
    ],
    [
      'a file name that is only asked for',
      pkg('pkg', "exports.a = typeof __filename !== 'undefined' ? __filename : undefined"),
    ],
    [
      'import.meta for other things',
      pkg('pkg', 'export const a = import.meta.hot, b = import.meta.env', module),
    ],
    [
      'a file it names in full',
      pkg('pkg', "exports.a = require('./lang/en.js')", {}, { 'lang/en.js': 'exports.hi = 1' }),
    ],
    [
      'code that is not used',
      pkg(
        'pkg',
        "export * from './used.js'\nexport * from './unused.js'",
        { ...module, sideEffects: false },
        {
          'used.js': 'export const used = 1',
          'unused.js': 'export const unused = () => import.meta.url',
        },
      ),
    ],
  ])('%s: the bundle is the one it always was', async (name, files) => {
    const app = name.includes('not used')
      ? "import { used } from 'pkg'\nexport const out = used"
      : use
    const { text, plain, packages, installed } = await bundle(app, files)
    expect(packages).toBeUndefined()
    expect(installed).toEqual([])
    expect(text).toBe(plain ?? '')
  })

  test("the app's own require.resolve() of a package", async () => {
    const files = pkg('pkg', 'exports.a = 1', {}, { 'worker.js': 'exports.b = 2' })
    const { run, packages } = await bundle(
      "export const at = require.resolve('pkg/worker.js')",
      files,
    )
    expect(packages?.copied).toEqual(['pkg'])
    const { at } = await run()
    expect(at).toStartWith(moved)
    expect(readFileSync(String(at), 'utf8')).toBe('exports.b = 2')
  })
})

describe('the copies', () => {
  test('come with what they need, each version where it is found, without tools', async () => {
    const files = {
      ...pkg(
        'pkg',
        `${readsText}
exports.all = () => [require('dep').shared, require('shared').v, require('@peer/one').v]
exports.dep = require('dep')`,
        {
          dependencies: { dep: '1', shared: '1' },
          optionalDependencies: { extra: '1', missing: '1' },
          peerDependencies: { '@peer/one': '1', tool: '1' },
          peerDependenciesMeta: { tool: { optional: true } },
          devDependencies: { lint: '1' },
        },
        { 'text.txt': 'read' },
      ),
      ...pkg('dep', "exports.shared = require('shared').v", { dependencies: { shared: '2' } }),
      ...pkg('dep/node_modules/shared', 'exports.v = 2', { version: '2.0.0' }),
      ...pkg('shared', 'exports.v = 1'),
      ...pkg('extra', ''),
      ...pkg('@peer/one', "exports.v = 'peer'"),
      ...pkg('tool', ''),
      ...pkg('lint', ''),
      ...pkg('plain', 'exports.v = 3'),
    }
    const app = `import * as pkg from 'pkg'
import * as dep from 'dep'
import { v } from 'plain'
export const out = () => [pkg.text(), ...pkg.all(), v, pkg.dep === dep.default]`
    const { installed, packages, run } = await bundle(app, files)
    expect(installed).toEqual([
      '@peer/one@1.0.0',
      'dep/node_modules/shared@2.0.0',
      'dep@1.0.0',
      'extra@1.0.0',
      'pkg@1.0.0',
      'shared@1.0.0',
    ])
    expect(packages).toMatchObject({ copied: ['pkg'], left: [], native: false })
    const { out } = await run()
    // The app and the copy share one `dep`.
    expect(typeof out === 'function' && out()).toEqual(['read', 2, 1, 'peer', 3, true])
  })

  test('two versions in one app each keep their own files', async () => {
    const files = {
      ...pkg('pkg', readsText, {}, { 'text.txt': 'one' }),
      ...pkg('other', "exports.text = () => require('pkg').text()"),
      ...pkg('other/node_modules/pkg', readsText, { version: '2.0.0' }, { 'text.txt': 'two' }),
    }
    const app = `import * as pkg from 'pkg'
import * as other from 'other'
export const out = [pkg.text(), other.text()]`
    const { installed, run } = await bundle(app, files)
    expect(installed.map((at) => at.split('@')[0])).toEqual(['pkg', 'pkg_'])
    expect(await run()).toMatchObject({ out: ['one', 'two'] })
  })

  test('are imported by names every runtime finds, with all a CommonJS module exports', async () => {
    const files = {
      ...pkg('cjs', `exports['gr' + 'eet'] = () => __dirname`, {}, { 'lib/sub.js': readsText }),
      ...pkg('esm', '', module, { 'lib/sub.js': 'export const at = import.meta.url' }),
      ...pkg('named', 'export const at = import.meta.url', { ...module, exports: './index.js' }),
    }
    const app = `import { greet } from 'cjs'
import { text } from 'cjs/lib/sub'
import { at } from 'esm/lib/sub'
import { at as named } from 'named'
import { version } from 'cjs/package.json'
export { greet, text, at, named, version }`
    const { text, run } = await bundle(app, files)
    expect(text).toMatch(/\)\("cjs"\)/)
    expect(text).toMatch(/\)\("cjs\/lib\/sub\.js"\)/)
    expect(text).toMatch(/from\s*"esm\/lib\/sub\.js"/)
    expect(text).toMatch(/from\s*"named"/)
    expect(text).not.toContain('cjs/package.json')
    const { greet, version } = await run()
    expect(typeof greet === 'function' && greet()).toStartWith(moved)
    expect(version).toBe('1.0.0')
  })

  test('keep a link inside a package as it is', async () => {
    const files = pkg('pkg', readsText, {}, { a: 'a' })
    const links = { 'pkg/link': 'a', 'pkg/tool': '/not/here' }
    const { copies } = await bundle("export { text } from 'pkg'", files, { links })
    for (const [link, to] of Object.entries(links)) {
      expect(lstatSync(join(copies, link)).isSymbolicLink()).toBe(true)
      expect(readlinkSync(join(copies, link))).toBe(to)
    }
  })

  test('come from a store of the package manager, also below a name the app chose', async () => {
    const store = (name: string, code: string, json: object = {}, more: Files = {}): Files =>
      pkg(`.store/${name}/node_modules/${name}`, code, { name, ...json }, more)
    const files = {
      ...store('pkg', "exports.text = require('dep').text", { dependencies: { dep: '1.0.0' } }, {}),
      ...store('dep', readsText, {}, { 'text.txt': 'from the store' }),
    }
    const links = {
      nick: '.store/pkg/node_modules/pkg',
      '.store/pkg/node_modules/dep': '../../dep/node_modules/dep',
    }
    const code = "import { text } from 'nick'\nexport { text }"
    const { packages, installed, run } = await bundle(code, files, { links })
    expect(packages).toMatchObject({ copied: ['dep'], left: [] })
    expect(installed).toEqual(['dep@1.0.0'])
    const { text } = await run()
    expect(typeof text === 'function' && text()).toBe('from the store')
    // The app's own name for it.
    const own = "import { text } from 'nick'\nexport const read = text"
    const direct = { ...links, nick: '.store/dep/node_modules/dep' }
    const result = await bundle(own, files, { links: direct })
    expect(result.packages).toMatchObject({ copied: ['dep'], left: [] })
    const { read } = await result.run()
    expect(typeof read === 'function' && read()).toBe('from the store')
  })
})

describe('a package that also needs the build', () => {
  test('stays in the bundle as one, and the build says so', async () => {
    const files = pkg('kit', "export { text } from './text.js'\nexport const a = 1", module, {
      'text.js': 'export const text = () => new URL("./text.txt", import.meta.url)',
      'ui.js': "import './ui.jsx'\nexport { text as shown } from './text.js'",
      'ui.jsx': 'globalThis.shown = 1',
    })
    const app =
      "import { text } from 'kit'\nimport { shown } from 'kit/ui.js'\nexport { shown, text }"
    const { packages, installed, run } = await bundle(app, files)
    expect(packages).toMatchObject({ copied: [], left: ['kit'] })
    expect(installed).toEqual([])
    expect(packageNotes(packages)).toEqual([
      expect.stringMatching(/: kit\. Those files must be installed where the server runs$/),
    ])
    const { text, shown } = await run()
    expect(text).toBe(shown)
  })

  test('is one that is linked from another folder too', async () => {
    const lib = create({
      'package.json': '{"name":"@shop/db","type":"module"}',
      'src/index.js': "export const at = new URL('./schema.sql', import.meta.url)",
      'src/plain.js': 'export const one = 1',
      'src/native.cjs': "exports.native = require('./own.node')",
      'src/own.node': '',
    })
    const files = (name: string): Files => ({
      'package.json': '{"name":"shop"}',
      'own.js': 'export const own = import.meta.url',
      'lib.js': `export * from '${join(lib, 'src', name)}'\nexport { own } from './own.js'`,
    })
    const app = "import * as lib from './lib.js'\nexport const out = lib"
    expect((await bundle(app, files('index.js'))).packages).toMatchObject({ left: ['@shop/db'] })
    // Neither one that reads nothing, nor one whose native file the bundler moves along, nor the app itself.
    expect((await bundle(app, files('plain.js'))).packages).toBeUndefined()
    expect((await bundle(app, files('native.cjs'))).packages).toBeUndefined()
  })

  test('is one that an alias of the app reaches into', async () => {
    const files = {
      ...pkg('pkg', '', {}, { 'lib/text.js': readsText }),
      'tsconfig.json': JSON.stringify({
        compilerOptions: { paths: { text: ['./node_modules/pkg/lib/text.js'] } },
      }),
    }
    const { packages } = await bundle("export { text } from 'text'", files)
    expect(packages).toMatchObject({ copied: [], left: ['pkg'] })
  })

  test('for Node that includes imports only a bundler or Bun understands', async () => {
    const files = pkg('pkg', "export { at } from './lib'", module, {
      'lib.js': 'export const at = import.meta.url',
    })
    const app = "export { at } from 'pkg'"
    expect((await bundle(app, files)).packages?.copied).toEqual(['pkg'])
    expect((await bundle(app, files, { adapter: nodeAdapter() })).packages?.left).toEqual(['pkg'])
    const whole = { ...files, 'node_modules/pkg/index.js': "export { at } from './lib.js'" }
    expect((await bundle(app, whole, { adapter: nodeAdapter() })).packages?.copied).toEqual(['pkg'])
  })
})

test('output that only runs here imports the installed packages and copies nothing', async () => {
  const app = "export { text } from 'pkg'"
  const files = pkg('pkg', readsText, {}, { 'text.txt': 'read' })
  for (const options of [{ inProcess: true, dev: true }, { adapter: staticAdapter() }]) {
    const { root, outDir, text, packages, installed } = await bundle(app, files, options)
    expect(packages).toBeUndefined()
    expect(installed).toEqual([])
    expect(text).toContain(join(root, 'node_modules/pkg/index.js'))
    const { text: read } = await import(join(outDir, 'server/app.js'))
    expect(read()).toBe('read')
  }
})

test('what a build says: the names, the size and the kind of machine', () => {
  expect(packageNotes(undefined)).toEqual([])
  expect(
    packageNotes({
      copied: ['a', 'b'],
      folders: [],
      bytes: 3 * 1024 * 1024,
      native: true,
      left: [],
    }),
  ).toEqual([
    'packages copied next to the server, because a bundle cannot hold them: a, b (3.0 MB with what they need)',
    `native parts among them are for ${process.platform} ${process.arch}: build on the kind of machine the server runs on`,
  ])
})

describe('an app with a page that uses such a package', () => {
  const app = {
    ...pkg('pkg', readsText, {}, { 'text.txt': 'from a file' }),
    ...pkg('esm', "export const at = new URL('./here', import.meta.url).pathname", module),
    'src/routes/+page.tsx': `import { text } from 'pkg'
import { at } from 'esm'
export const loader = () => ({ text: text(), at })
export default function Home({ data }: { data: { text: string; at: string } }) {
  return <h1 title={data.at}>{data.text}</h1>
}`,
  }
  const home = async (handler: (r: Request) => Response | Promise<Response>) =>
    (await handler(new Request('https://example.org/'))).text()

  test('answers after its output was moved', async () => {
    const root = create(app)
    const result = await buildApp(root)
    expect(result.packages?.copied).toEqual(['esm', 'pkg'])
    // The rest of the build still knows what the app imports.
    expect(result.inputs).toContain(join(root, 'node_modules/pkg/index.js'))
    const to = join(moved, 'whole')
    cpSync(join(root, 'dist'), to, { recursive: true })
    rmSync(join(root, 'node_modules'), { recursive: true })
    const { handler } = await import(join(to, 'server/entry.js'))
    expect(await home(handler)).toContain(
      `<h1 title="${join(to, 'node_modules/esm/here')}">from a file</h1>`,
    )
  })

  test('is told only about packages, wherever generated code is written', async () => {
    const config = "export default { workDir: 'node_modules/.fyrqo' }"
    const result = await buildApp(create({ ...app, 'fyrqo.config.ts': config }))
    expect(result.packages).toMatchObject({ copied: ['esm', 'pkg'], left: [] })
  })

  test('answers in the test kit', async () => {
    const root = create(app)
    expect(await home(await loadApp(root))).toContain(
      `<h1 title="${join(root, 'node_modules/esm/here')}">from a file</h1>`,
    )
  })
})
