import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { listsPlugins, readPlugins } from '../../src/cli/plugin-source.ts'
import { writePluginsModule } from '../../src/cli/plugins.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** Plugins that show their options. The two real files below are for state that a config may set. */
const FILES = {
  'src/guard.ts': `export const guard = (options = {}) => ({ name: 'guard', options })
export const other = (options = {}) => ({ name: 'other', options })
export const plugins = [guard({ mode: 'shared' })]
export default plugins
`,
  'src/options.ts': "export const options = { mode: 'report' }\n",
  'src/policy.ts': `const policy = { mode: 'report' }
export const setPolicy = (mode) => { policy.mode = mode }
export const mode = () => policy.mode
`,
  'src/by-policy.ts': `import { mode } from './policy.ts'
export const byPolicy = () => ({ name: 'policy', get options() { return mode() } })
`,
  'src/strict.ts':
    "import { options } from './options.ts'\noptions.mode = 'enforce'\nexport const port = 3000\n",
  'src/setup.ts': `import { setPolicy } from './policy.ts'
export const setup = () => ['enforce'].forEach(setPolicy)
`,
  'src/start.ts': "import { setup } from './setup.ts'\nsetup()\n",
  'src/rules.ts': `export const rules = {
  denied: [],
  deny(path) { this.denied.push(path); return this },
}
export const harden = (options) => { options.mode = 'enforce' }
export const load = async (options) => harden(options)
export const check = (mode) => { if (!mode) throw new Error('Set GUARD_MODE') }
export const byRules = () => ({ name: 'rules', options: rules.denied })
`,
  'src/by-env.ts': `const mode = () => process.env.GUARD_MODE
export const byEnv = () => ({ name: 'env', get options() { return mode() } })
`,
  'node_modules/kit/package.json': '{ "name": "kit", "main": "index.js", "type": "module" }',
  'node_modules/kit/index.js': `let mode = 'report'
export const merge = (to, from) => Object.assign(to, from)
export const setMode = (to) => { mode = to }
export const byKit = () => ({ name: 'kit', options: mode })
`,
  'node_modules/kit/enforce.js': "import { setMode } from './index.js'\nsetMode('enforce')\n",
  'src/mode.txt': 'enforce',
}
const HEAD = `import { defineConfig } from 'fyrqo/config'
import { guard, other } from './src/guard.ts'
`
/** `options`, and the config that gives them to a plugin. The changes go between the two. */
const options = (changes: string): string => `const options = { mode: 'report' }
${changes}
export default defineConfig({ plugins: [guard(options)] })
`

const app = (config: string): string => linkFyrqo(create({ ...FILES, 'fyrqo.config.ts': config }))

/** Runs `code` with `env` set, and puts the environment back, whatever the code did to it. */
async function inEnv<T>(env: Record<string, string>, code: () => Promise<T>): Promise<T> {
  const before = { ...process.env }
  Object.assign(process.env, env)
  try {
    return await code()
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name]
    Object.assign(process.env, before)
  }
}

/** The list as the config gives it, and as the module for the server does. Each has files of its own, so shares no state. */
async function lists(
  config: string,
  { build = {}, start = build }: { build?: Record<string, string>; start?: typeof build } = {},
): Promise<{ config: unknown; server: unknown }> {
  const plain = (list: unknown): unknown => JSON.parse(JSON.stringify(list))
  const given = await inEnv(build, async () =>
    plain((await import(join(app(config), 'fyrqo.config.ts'))).default.plugins),
  )
  const root = app(config)
  const generated = join(root, '.fyrqo', 'generated')
  mkdirSync(generated, { recursive: true })
  const code = await inEnv(
    build,
    async () => readPlugins(join(root, 'fyrqo.config.ts'), generated)?.code,
  )
  writeFileSync(join(generated, 'plugins.ts'), code ?? '')
  const server = await inEnv(start, async () =>
    plain((await import(join(generated, 'plugins.ts'))).plugins),
  )
  return { config: given, server }
}

describe('the server gets the plugins and the options that the config gives', () => {
  const guard = (mode: string) => [{ name: 'guard', options: { mode } }]
  const shapes: Record<string, [string, unknown]> = {
    'a list in a constant': [
      "const plugins = [guard({ mode: 'enforce' })]\nexport default defineConfig({ plugins })",
      guard('enforce'),
    ],
    'an imported list': [
      "import { plugins } from './src/guard.ts'\nexport default defineConfig({ plugins })",
      guard('shared'),
    ],
    'an imported list with one more': [
      "import shared from './src/guard.ts'\nexport default defineConfig({ plugins: [...shared, other()] })",
      [...guard('shared'), { name: 'other', options: {} }],
    ],
    'a list after a spread': [
      "const base = { plugins: [other()] }\nexport default defineConfig({ ...base, plugins: [guard({ mode: 'enforce' })] })",
      guard('enforce'),
    ],
    'a spread after a list': [
      "const production = { plugins: [guard({ mode: 'enforce' })] }\nexport default defineConfig({ plugins: [guard({ mode: 'report' })], ...production })",
      guard('enforce'),
    ],
    'a config in a constant, exported by name': [
      "const config = defineConfig({ plugins: [guard({ mode: 'enforce' })] })\nconfig.port = 3000\nexport { config as default }",
      guard('enforce'),
    ],
    'a list that uses the constant with the other options': [
      'const base = defineConfig({ port: 3000 })\nexport default defineConfig({ ...base, plugins: [guard({ mode: String(base.port) })] })',
      guard('3000'),
    ],
    'an enum, a class, a destructured constant and a text file': [
      `import text from './src/mode.txt' with { type: 'text' }
enum Mode { Enforce = 'enforce' }
class Policy { mode = Mode.Enforce }
const { mode } = new Policy()
export default defineConfig({ plugins: [guard({ mode: mode === text ? mode : 'differs' })] })`,
      guard('enforce'),
    ],
    'a variable set later': [
      "let mode = 'report'\nif (process.env.HOME !== 'nobody') mode = 'enforce'\nexport default defineConfig({ plugins: [guard({ mode })] })",
      guard('enforce'),
    ],
    'a variable changed after the list was made': [
      "let mode = 'enforce'\nconst config = defineConfig({ plugins: [guard({ mode })] })\nmode = 'report'\nexport default config",
      guard('enforce'),
    ],
    'options set by a statement': [options("options.mode = 'enforce'"), guard('enforce')],
    'options set in a block, a loop and a try': [
      options(
        "{ options.mode = 'a' }\nfor (const o of [options]) o.mode += 'b'\ntry { options.mode += 'c' } catch {}",
      ),
      guard('abc'),
    ],
    'options set through another name': [
      options("const same = options\nsame.mode = 'enforce'"),
      guard('enforce'),
    ],
    'options set by Object.assign': [
      options("Object.assign(options, { mode: 'enforce' })"),
      guard('enforce'),
    ],
    'options set by a function without arguments': [
      options("function strict() { options.mode = 'enforce' }\nstrict()"),
      guard('enforce'),
    ],
    'options set by a function whose result is used': [
      options(
        "const strict = (o) => { o.mode = 'enforce'; return true }\nexport const done = strict(options)",
      ),
      guard('enforce'),
    ],
    'options set by a constructor': [
      options(
        "class Policy { constructor(o) { o.mode = 'enforce' } }\nexport const policy = new Policy(options)",
      ),
      guard('enforce'),
    ],
    'options set by a template tag': [
      options(`const strict = (_, o) => { o.mode = 'enforce' }\nstrict\`\${options}\``),
      guard('enforce'),
    ],
    'an element of the list replaced': [
      "const list = [guard({ mode: 'report' })]\nlist[0] = guard({ mode: 'enforce' })\nexport default defineConfig({ plugins: list })",
      guard('enforce'),
    ],
    'an environment variable with a default': [
      "process.env.GUARD_MODE ??= 'enforce'\nexport default defineConfig({ plugins: [guard({ mode: process.env.GUARD_MODE })] })",
      guard('enforce'),
    ],
    'a setter of a file that a plugin loads': [
      "import { byPolicy } from './src/by-policy.ts'\nimport { setPolicy } from './src/policy.ts'\nsetPolicy('enforce')\nexport default defineConfig({ plugins: [byPolicy()] })",
      [{ name: 'policy', options: 'enforce' }],
    ],
    'a chain of calls': [
      "import { byRules, rules } from './src/rules.ts'\nrules.deny('/admin').deny('/internal')\nexport default defineConfig({ plugins: [byRules()] })",
      [{ name: 'rules', options: ['/admin', '/internal'] }],
    ],
    'a call for each of a list': [
      "import { byRules, rules } from './src/rules.ts'\nconst paths = ['/admin', '/internal']\npaths.forEach((path) => rules.deny(path))\nexport default defineConfig({ plugins: [byRules()] })",
      [{ name: 'rules', options: ['/admin', '/internal'] }],
    ],
    'options set by a function that calls another': [
      `import { harden } from './src/rules.ts'\n${options('const strict = () => harden(options)\nstrict()')}`,
      guard('enforce'),
    ],
    'options loaded by a promise': [
      `import { load } from './src/rules.ts'\n${options('await load(options).catch(() => {})')}`,
      guard('enforce'),
    ],
    'options loaded beside others': [
      `import { load } from './src/rules.ts'\n${options('await Promise.all([load({}), load(options)])')}`,
      guard('enforce'),
    ],
    'options given to a package, whose result the config uses': [
      `import { merge } from 'kit'\n${options("const all = merge(options, { mode: 'enforce' })\nexport const names = Object.keys(all)")}`,
      guard('enforce'),
    ],
    'the setting of a package': [
      "import { byKit, setMode } from 'kit'\nsetMode('enforce')\nexport default defineConfig({ plugins: [byKit()] })",
      [{ name: 'kit', options: 'enforce' }],
    ],
    'a package that is only imported for what it does': [
      "import 'kit/enforce.js'\nimport { byKit } from 'kit'\nexport default defineConfig({ plugins: [byKit()] })",
      [{ name: 'kit', options: 'enforce' }],
    ],
    'a variable that only the plugin reads': [
      "import { byEnv } from './src/by-env.ts'\nprocess.env.GUARD_MODE = 'enforce'\nexport default defineConfig({ plugins: [byEnv()] })",
      [{ name: 'env', options: 'enforce' }],
    ],
    'more variables that only the plugin reads': [
      "import { env } from 'node:process'\nimport { byEnv } from './src/by-env.ts'\nObject.assign(env, { GUARD_MODE: 'enforce' })\nexport default defineConfig({ plugins: [byEnv()] })",
      [{ name: 'env', options: 'enforce' }],
    ],
    'a file that sets up another one': [
      "import { byPolicy } from './src/by-policy.ts'\nimport { setup } from './src/setup.ts'\nsetup()\nexport default defineConfig({ plugins: [byPolicy()] })",
      [{ name: 'policy', options: 'enforce' }],
    ],
    'a file that is only imported for what it sets up': [
      "import { byPolicy } from './src/by-policy.ts'\nimport './src/start.ts'\nexport default defineConfig({ plugins: [byPolicy()] })",
      [{ name: 'policy', options: 'enforce' }],
    ],
    'a file with a value for the config, which also changes the options': [
      "import { options } from './src/options.ts'\nimport { port } from './src/strict.ts'\nexport default defineConfig({ port, plugins: [guard(options)] })",
      guard('enforce'),
    ],
  }
  for (const [name, [config, expected]] of Object.entries(shapes))
    test(name, async () => {
      const found = await lists(HEAD + config)
      expect(found.config).toEqual(expected)
      expect(found.server).toEqual(expected)
    })

  test('what the list does not use stays out: other constants, prints, calls with a fixed text', () => {
    const root = app(`${HEAD}import { writeFileSync } from 'node:fs'
import { cloudflare } from 'fyrqo/adapters/cloudflare'
import { icons } from './icons.ts'
import { port } from './src/strict.ts'
const site = 'https://example.com'
const unused = [other()]
console.log('reading', site)
icons(site)
writeFileSync('public/site.txt', site)
const adapter = cloudflare({ site })
export default defineConfig({ port, adapter, plugins: [guard({ mode: site })] })
`)
    const code = readPlugins(join(root, 'fyrqo.config.ts'), join(root, 'gen'))?.code
    expect(code?.split('\n').slice(1)).toEqual([
      'import { guard } from "../src/guard.ts";',
      "const site = 'https://example.com';",
      'export const plugins = [guard({ mode: site })];',
      '',
    ])
  })
})

test('the list of the project and that of a named app share what the config runs, once', async () => {
  const root = app(`${HEAD}import { options } from './src/options.ts'
options.mode += '!'
export default defineConfig({
  services: { own: { plugins: [other(options)] }, web: {} },
  plugins: [guard(options)],
})
`)
  const generated = join(root, '.fyrqo', 'generated')
  expect(writePluginsModule(root, generated, { own: [['services', 'own', 'plugins']] })).toBe(
    './plugins.ts',
  )
  expect((await import(join(generated, 'plugins.ts'))).plugins).toEqual([
    { name: 'guard', options: { mode: 'report!' } },
    { name: 'other', options: { mode: 'report!' } },
  ])
})

describe('the environment of the list', () => {
  const guard = (mode: string) => [{ name: 'guard', options: { mode } }]

  test('is the one the server starts in', async () => {
    const config = `${HEAD}export default defineConfig({ plugins: [guard({ mode: process.env.GUARD_MODE })] })`
    const found = await lists(config, {
      build: { GUARD_MODE: 'report' },
      start: { GUARD_MODE: 'enforce' },
    })
    expect(found).toEqual({ config: guard('report'), server: guard('enforce') })
  })

  test('except NODE_ENV: it stays what it was in the build, however the list reads it', async () => {
    const reads = {
      'process.env.NODE_ENV': '',
      "process.env['NODE_ENV']": '',
      'process.env?.NODE_ENV': '',
      'import.meta.env.NODE_ENV': '',
      'Bun.env.NODE_ENV': '',
      NODE_ENV: 'const { NODE_ENV } = process.env',
      'env.NODE_ENV': "import { env } from 'node:process'",
      'all.NODE_ENV': 'const all = process.env',
      'pick(process.env)': 'const pick = (env) => env.NODE_ENV',
    }
    for (const [read, before] of Object.entries(reads)) {
      const config = `${HEAD}${before}\nexport default defineConfig({ plugins: [guard({ mode: ${read} })] })`
      const found = await lists(config, {
        build: { NODE_ENV: 'production' },
        start: { NODE_ENV: 'development' },
      })
      expect([read, found]).toEqual([
        read,
        { config: guard('production'), server: guard('production') },
      ])
    }
  })

  test('is checked by the config’s own statements there too', async () => {
    for (const check of ["if (!mode) throw new Error('Set GUARD_MODE')", 'check(mode)']) {
      const config = `${HEAD}import { check } from './src/rules.ts'
const mode = process.env.GUARD_MODE
${check}
export default defineConfig({ plugins: [guard({ mode })] })`
      const found = lists(config, { build: { GUARD_MODE: 'enforce' }, start: {} })
      await expect(found).rejects.toThrow('Set GUARD_MODE')
    }
  })
})

describe('a list the build can’t follow stops it: the line, the reason, what to write', () => {
  const FORM =
    'Write the final list in the object that is exported, after any spread: `{ …, plugins: [ … ] }`.'
  /** The error for the config that starts with `HEAD`, without what every one starts with. */
  const refusal = (config: string): string => {
    const root = app(HEAD + config)
    try {
      readPlugins(join(root, 'fyrqo.config.ts'), join(root, 'gen'))
      return ''
    } catch (e) {
      return e instanceof Error
        ? e.message.replace("the build can't tell which plugins the server gets: ", '')
        : String(e)
    }
  }
  const at = (line: number, why: string, instead = FORM): string =>
    `[fyrqo] fyrqo.config.ts:${line}: ${why}. ${instead}`

  test('a function that gives the config', () => {
    const helper = 'const strict = (c) => ({ ...c, plugins: [guard()] })\n'
    expect(refusal(`${helper}export default strict(defineConfig({ plugins: [] }))`)).toBe(
      at(4, '`strict(…)` may change them'),
    )
    expect(refusal('export default defineConfig({ ...presets.strict })')).toBe(
      at(3, '`presets.strict` is no object written out here'),
    )
  })

  test('an object of another file, after the list', () => {
    const shared = "import { options as shared } from './src/options.ts'\n"
    const list = 'plugins: [guard()]'
    expect(refusal(`${shared}export default defineConfig({ ${list}, ...shared })`)).toBe(
      at(4, '`shared` comes from another file'),
    )
    expect(refusal(`${shared}export default defineConfig({ ...shared, ${list} })`)).toBe('')
  })

  test('a condition around the list, but not one in it', () => {
    const around = '...(process.env.GUARD ? { plugins: [guard()] } : {})'
    expect(refusal(`export default defineConfig({ ${around} })`)).toBe(
      at(
        3,
        'a condition decides whether it has `plugins`',
        'Put the condition in the list: `plugins: ready ? [ … ] : []`.',
      ),
    )
    const within = 'plugins: process.env.GUARD ? [guard()] : []'
    const elsewhere = '...(process.env.PORT ? { port: 1 } : {})'
    expect(refusal(`export default defineConfig({ ${within}, ${elsewhere} })`)).toBe('')
  })

  test('a list that is set after the config was made', () => {
    const changes = [
      'config.plugins = [guard()]',
      'config.plugins.push(guard())',
      "Object.defineProperty(config, 'plugins', { value: [guard()] })",
      'delete config.plugins',
      'strict(config)',
    ]
    for (const change of changes) {
      const config = `const config = defineConfig({ plugins: [other()] })\n${change}\nexport default config`
      expect(refusal(config)).toBe(
        at(
          4,
          'this may change the `plugins` of `config`',
          `${FORM} Give other code only what it reads: \`config.port\`.`,
        ),
      )
    }
    // Also in an object that had no list when it was written.
    const base = 'const base = { port: 3000 }\nbase.plugins = [guard()]\n'
    expect(refusal(`${base}export default defineConfig({ plugins: [], ...base })`)).toContain(
      'fyrqo.config.ts:4: this may change the `plugins` of `base`',
    )
  })

  test('options that change while the config is made', () => {
    const config =
      "defineConfig({ port: ((options.mode = 'enforce'), 3000), plugins: [guard(options)] })"
    expect(refusal(`const options = { mode: 'report' }\nexport default ${config}`)).toBe(
      at(
        4,
        'making the config changes what the list uses',
        'Make that change in a statement of its own, above the config.',
      ),
    )
  })

  test('a path that is another one on the server, and a file by a made name', () => {
    expect(
      refusal('export default defineConfig({ plugins: [guard({ mode: import.meta.dir })] })'),
    ).toBe(
      at(
        3,
        '`import.meta.dir` is another place in the built server',
        'Take the path from an environment variable, or write it from the folder the server is started in.',
      ),
    )
    const load = 'import(name)'
    expect(
      refusal(`const { plugins } = await ${load}\nexport default defineConfig({ plugins })`),
    ).toBe(
      at(
        3,
        `\`${load}\` loads a file by a name that is made here`,
        "Write the name: `import('./tenant.ts')`.",
      ),
    )
  })

  test('a list a named app takes a part of, when it is not written out', () => {
    const root = app(
      `${HEAD}const list = [guard(), ...more]\nexport default defineConfig({ plugins: list, services: { admin: {} } })`,
    )
    const part = { indices: [0], total: 2, custom: true, off: false }
    expect(() =>
      readPlugins(join(root, 'fyrqo.config.ts'), join(root, 'gen'), {
        lists: [{ selection: part }],
      }),
    ).toThrow(
      "fyrqo.config.ts:4: the build can't tell which plugins the server gets: an app replaces or excludes some of these, so the list must be written out. Write each plugin as an element of its own: `plugins: [first(), second()]`.",
    )
  })

  test('for the types it counts as none', () => {
    const file = (config: string) => join(app(HEAD + config), 'fyrqo.config.ts')
    expect(listsPlugins(file('export default defineConfig({ plugins: [guard()] })'))).toBe(true)
    expect(listsPlugins(file('export default defineConfig({ port: 3000 })'))).toBe(false)
    expect(listsPlugins(file('export default defineConfig({ plugins: undefined })'))).toBe(false)
    expect(listsPlugins(file('export default strict({ plugins: [guard()] })'))).toBe(false)
  })
})
