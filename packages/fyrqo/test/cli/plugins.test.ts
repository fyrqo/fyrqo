import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { readPlugins } from '../../src/cli/plugin-source.ts'
import {
  checkPlugins,
  hasLifecycle,
  pluginTypes,
  rustPlugins,
  verifyServerPlugins,
  writePluginFiles,
  writePluginTypes,
} from '../../src/cli/plugins.ts'
import { RustHalfError } from '../../src/cli/rust-plugins.ts'
import { pluginConformance } from '../../src/cli/testing/plugin.ts'
import { s } from '../../src/openapi/schema.ts'
import { definePlugin, type Plugin } from '../../src/server/plugins.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'fyrqo-plugins-'))

describe('the plugins module (the config is JSON on the server; plugins are code)', () => {
  test('takes the plugins expression, the imports and declarations it uses, and nothing else', () => {
    const root = tmp()
    const config = join(root, 'fyrqo.config.ts')
    writeFileSync(
      config,
      `import { defineConfig } from 'fyrqo/config'
import { rustAdapter } from 'fyrqo/adapters/rust'
import type { Plugin } from 'fyrqo/server'
import { tenant as makeTenant, other } from './src/tenant.ts'
import * as ns from '@acme/plugins'

const header = 'x-tenant'
function options() { return { header } }
const unused = 1

export default defineConfig({
  adapter: rustAdapter(),
  plugins: [makeTenant(options()), ns.audit, { name: 'inline' } satisfies Plugin],
})
`,
    )
    const out = readPlugins(config, join(root, '.fyrqo', 'gen'))?.code
    expect(out).toContain('import { tenant as makeTenant } from "../../src/tenant.ts"')
    expect(out).toContain('import * as ns from "@acme/plugins"')
    expect(out).toContain("const header = 'x-tenant'")
    expect(out).toContain('function options() { return { header } }')
    expect(out).toContain(
      "export const plugins = [makeTenant(options()), ns.audit, { name: 'inline' } satisfies Plugin]",
    )
    for (const left of ['rustAdapter', 'defineConfig', 'unused', 'other', 'Plugin }'])
      expect(out).not.toContain(left)
    rmSync(root, { recursive: true, force: true })
  })

  test('a config held in a constant, or without plugins', () => {
    const root = tmp()
    const config = join(root, 'fyrqo.config.ts')
    writeFileSync(config, `const config = { plugins: [] }\nexport default config\n`)
    expect(readPlugins(config, root)?.code).toContain('export const plugins = []')
    writeFileSync(config, `export default { port: 3000 }\n`)
    expect(readPlugins(config, root)).toBeUndefined()
    rmSync(root, { recursive: true, force: true })
  })
})

test('server plugin order must match the evaluated configuration after service selection', () => {
  const custom = [{ name: 'first' }, { name: 'second' }]
  expect(() => verifyServerPlugins(custom, undefined)).toThrow('first, second')
  expect(() => verifyServerPlugins(custom, [custom[0]])).toThrow('second')
  expect(() => verifyServerPlugins(custom, [...custom].reverse())).toThrow('Plugin mismatch')
  verifyServerPlugins(custom, [{ name: 'cors' }, ...custom])
})

describe('checkPlugins', () => {
  test('a list of plugins; validate warns with what it returns, and stops on a throw', () => {
    const warned: unknown[] = []
    const warn = console.warn
    console.warn = (m: unknown) => void warned.push(m)
    try {
      const p = definePlugin({
        name: 'checker',
        validate: (config) => (config.port === 1 ? ['port 1 is odd'] : undefined),
      })
      expect(checkPlugins({ port: 1, plugins: [p] })).toEqual([p])
      expect(warned).toEqual(['[fyrqo] plugin checker: port 1 is odd'])
    } finally {
      console.warn = warn
    }
    expect(checkPlugins({})).toEqual([])
    expect(() => checkPlugins({ plugins: {} })).toThrow('is a list of plugins')
    expect(() => checkPlugins({ plugins: [1] })).toThrow('`plugins[0]` is not a plugin')
    const strict = definePlugin({
      name: 'strict',
      validate: () => {
        throw new Error('needs a session secret')
      },
    })
    expect(() => checkPlugins({ plugins: [strict] })).toThrow(
      '[fyrqo] plugin strict: needs a session secret',
    )
  })
})

describe('build steps', () => {
  test('files go into the client output, never outside it', async () => {
    const dir = tmp()
    const info = { root: dir, runtime: 'ts' as const, dev: false }
    const p = definePlugin({
      name: 'wk',
      build: { files: ({ runtime }) => ({ '.well-known/x.json': `{"runtime":"${runtime}"}` }) },
    })
    expect(await writePluginFiles([p], dir, info)).toEqual(['.well-known/x.json'])
    expect(readFileSync(join(dir, '.well-known/x.json'), 'utf8')).toBe('{"runtime":"ts"}')
    const out = definePlugin({ name: 'out', build: { files: () => ({ '../x': '' }) } })
    await expect(writePluginFiles([out], dir, info)).rejects.toThrow('outside the client output')
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('plugins.d.ts', () => {
  test('reads the config’s plugins through typeof import; nothing without plugins', () => {
    expect(pluginTypes('/app/.fyrqo/types', '/app/fyrqo.config.ts', false)).not.toContain(
      'PluginRegistry',
    )
    expect(pluginTypes('/app/.fyrqo/types', '/app/fyrqo.config.ts', true)).toContain(
      `plugins: NonNullable<(typeof import("../../fyrqo.config.ts"))['default']['plugins']>`,
    )
  })

  test('types ctx and rules with the installed plugins (tsc)', () => {
    const app = join(import.meta.dir, 'fixtures', 'plugin-app')
    rmSync(join(app, '.fyrqo'), { recursive: true, force: true })
    writePluginTypes(join(app, '.fyrqo'), app, [definePlugin({ name: 'tenant' })])
    const tsc = join(dirname(Bun.resolveSync('typescript/package.json', app)), 'bin', 'tsc')
    const proc = Bun.spawnSync([process.execPath, tsc, '-p', join(app, 'tsconfig.json')])
    expect(proc.stdout.toString() + proc.stderr.toString()).toBe('')
    expect(proc.exitCode).toBe(0)
  }, 120_000)
})

test("a plugin's own key in the config's rules; one no listed plugin has is refused with the keys there are", async () => {
  const root = tmp()
  const config = (rules: string) =>
    writeFileSync(
      join(root, 'fyrqo.config.ts'),
      `export default { plugins: [{ name: 'tenant' }], rules: { '/api/*': ${rules} } }`,
    )
  config('{ tenant: { required: true }, bodyLimit: 10 }')
  expect((await loadConfig(root)).app.rules).toEqual([
    {
      path: '/api/*',
      rules: expect.objectContaining({ bodyLimit: 10, plugins: { tenant: { required: true } } }),
    },
  ])
  config('{ tenat: { required: true } }')
  await expect(loadConfig(root, 'production')).rejects.toThrow(
    /`rules\.tenat` is not a rule \(cache, .*, tenant\)/,
  )
  rmSync(root, { recursive: true, force: true })
})

describe('Rust halves', () => {
  const crates = [{ plugins: [{ maker: 'my_crate::__fyrqo_export_tenant', methods: ['name'] }] }]
  test('the maker and options of each; a plugin without one is a warning naming it', () => {
    const warned: string[] = []
    const withRust = definePlugin({
      name: 'tenant',
      rust: { plugin: 'my_crate::tenant', options: { header: 'x' } },
    })
    const tsOnly = definePlugin({ name: 'ts_only' })
    const quiet = definePlugin({ name: 'quiet', rust: false })
    expect(rustPlugins([withRust, tsOnly, quiet], crates, (m) => warned.push(m))).toEqual([
      { name: 'tenant', maker: 'my_crate::__fyrqo_export_tenant', options: '{"header":"x"}' },
    ])
    expect(warned).toEqual([
      'plugin ts_only has no Rust half (`rust` in definePlugin): the Rust server runs without it',
    ])
  })

  test('a plugin that can refuse requests and has none stops the build, unless it says that this is meant', () => {
    const warned: string[] = []
    const build = (p: Plugin) => rustPlugins([p], crates, (m) => warned.push(m))
    const gate = definePlugin({ name: 'gate', before: () => new Response('', { status: 403 }) })
    expect(() => build(gate)).toThrow(
      'plugin gate has no Rust half (`rust` in definePlugin): the Rust server would let through what its `before` refuses',
    )
    expect(() => build(gate)).toThrow(RustHalfError)
    expect(warned).toEqual([])
    expect(build({ ...gate, rust: false })).toEqual([])
    expect(warned).toEqual([
      'plugin gate has no Rust half (`rust` in definePlugin): the Rust server runs without it, and lets through what its `before` refuses',
    ])
  })

  test('a Rust half no linked crate has is an error', () => {
    const p = definePlugin({ name: 'x', rust: { plugin: 'nope::x' } })
    expect(() => rustPlugins([p], crates, () => {})).toThrow('no linked crate has')
  })
})

describe('pluginConformance (fyrqo/test)', () => {
  const tenant = definePlugin({
    name: 'tenant',
    rules: s.object({ required: s.boolean() }),
    derive: (ctx) => ({ tenant: ctx.request.headers.get('x-tenant') ?? 'public' }),
    before: (ctx, rule) =>
      rule?.required && ctx.tenant === 'public' ? new Response('', { status: 400 }) : undefined,
    after: ({ ctx, response }) => void response.headers.set('x-tenant', ctx.tenant),
    onStart: () => {},
    onStop: () => {},
  })

  test('a plugin that keeps the API’s promises passes every check', async () => {
    const checks = pluginConformance(tenant, {
      request: { headers: { 'x-tenant': 'acme' } },
      rule: { required: true },
      invalidRule: { required: 'yes' },
    })
    expect(checks.map((c) => c.name)).toEqual([
      'plugin tenant: order',
      'plugin tenant: derive',
      'plugin tenant: no rule',
      'plugin tenant: null turns it off',
      'plugin tenant: rules',
      'plugin tenant: a rule its schema refuses',
      'plugin tenant: lifecycle',
    ])
    for (const c of checks) await c.run()
  })

  test('a check that fails says which plugin and what', async () => {
    const plain = definePlugin({ name: 'plain', onStart: () => {} })
    const refused = pluginConformance(plain, { invalidRule: 1 }).find((c) =>
      c.name.endsWith('a rule its schema refuses'),
    )
    await expect(Promise.resolve(refused?.run())).rejects.toThrow(
      'plugin plain: rules: it has no `rules` schema to refuse the value',
    )
    for (const c of pluginConformance(plain)) await c.run()
  })
})

describe('hasLifecycle: the server entry carries onStart / onStop only for an app that has them', () => {
  test('read from src/hooks.ts', () => {
    const dir = tmp()
    const file = join(dir, 'hooks.ts')
    const has = (code: string) => {
      writeFileSync(file, code)
      return hasLifecycle(file)
    }
    expect(has('export const before = []\nexport function handle() {}')).toBe(false)
    expect(has('export async function onStart() {}')).toBe(true)
    expect(has('const onStop = () => {}\nexport { onStop }')).toBe(true)
    // It might: counted as one.
    expect(has("export * from './more.ts'")).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })
})
