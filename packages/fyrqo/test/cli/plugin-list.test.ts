import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { buildError, linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** An app with a plugin that refuses every request, unless its mode is `report`. */
const app = (config: string): string =>
  linkFyrqo(
    create({
      'fyrqo.config.ts': `import { guard, other } from './src/guard.ts'\n${config}`,
      'src/guard.ts': `import { definePlugin } from 'fyrqo/server'
export const guard = (mode = 'enforce') => definePlugin({
  name: 'guard',
  before: () => mode === 'report' ? undefined : new Response('refused', { status: 403 }),
})
export const other = () => definePlugin({ name: 'other' })
`,
      'src/routes/+page.tsx': 'export default () => <p>the page</p>\n',
    }),
  )

/** Builds the app with `env` set, as `fyrqo build` in that environment does; the server's file. */
async function built(root: string, env: Record<string, string> = {}, service?: string) {
  Object.assign(process.env, env)
  try {
    return (await build(await loadConfig(root, 'production', {}, service), { env: {} })).serverEntry
  } finally {
    for (const name of Object.keys(env)) delete process.env[name]
  }
}
/** The status of `/`, from a server started in this process' environment. */
const status = async (serverEntry: string): Promise<number> =>
  (await (await import(serverEntry)).handler(new Request('http://x.test/'))).status

describe('the built server runs the plugins of the config', () => {
  test('with the options of the list that counts, and those a statement sets', async () => {
    const spread = app(
      "const strict = { plugins: [guard()] }\nexport default { plugins: [guard('report')], ...strict }",
    )
    expect(await status(await built(spread))).toBe(403)
    const statement = app(
      "let mode = 'report'\nif (process.env.HOME !== 'nobody') mode = 'enforce'\nexport default { plugins: [guard(mode)] }",
    )
    expect(await status(await built(statement))).toBe(403)
    const later = app(
      "const config = { plugins: [guard('report')] }\nconfig.plugins = [guard()]\nexport default config",
    )
    expect(await buildError(later)).toStartWith(
      "[fyrqo] fyrqo.config.ts:3: the build can't tell which plugins the server gets: this may change the `plugins` of `config`.",
    )
  })

  test('a named app has its own list and options', async () => {
    const root = app(`const strict = { plugins: [guard()] }
export default {
  plugins: [guard('report'), other()],
  services: { admin: { plugins: [guard('report')], ...strict }, shop: {} },
}`)
    expect(await status(await built(root, {}, 'admin'))).toBe(403)
    expect(await status(await built(root, {}, 'shop'))).toBe(200)
    const helper = app(
      'const strict = (app) => ({ ...app, plugins: [guard()] })\nexport default { services: { admin: strict({}) } }',
    )
    await expect(built(helper, {}, 'admin')).rejects.toThrow(
      'after any spread: `{ …, services: { admin: { …, plugins: [ … ] } } }`.',
    )
  })

  test('and starts only with the list it was built with', async () => {
    /** What a process with `env` says when it loads the server. */
    const start = (serverEntry: string, env: Record<string, string>): string =>
      Bun.spawnSync([process.execPath, '-e', `await import('${serverEntry}')`], {
        env: { ...process.env, ...env },
        stderr: 'pipe',
      }).stderr.toString()
    const root = app('export default { plugins: process.env.TEST_GUARD ? [guard()] : [] }')
    const withGuard = await built(root, { TEST_GUARD: '1' })
    expect(start(withGuard, { TEST_GUARD: '1' })).toBe('')
    expect(start(withGuard, {})).toContain(
      '`plugins` in fyrqo.config.ts gives another list here than in the build: without guard.',
    )
    // The other way round too: a build that found no plugin leaves none out unsaid.
    const without = await built(root)
    expect(start(without, {})).toBe('')
    expect(start(without, { TEST_GUARD: '1' })).toContain(
      'with guard, which the build did not have',
    )
  }, 60_000)
})

describe('a config whose list is empty in this build', () => {
  test('and can’t be followed: a warning, when the environment may decide about it', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const said = async (config: string): Promise<string> => {
        warn.mockClear()
        expect(await status(await built(app(config)))).toBe(200)
        return warn.mock.calls.flat().join('\n')
      }
      const around = '...(process.env.TEST_GUARD ? { plugins: [guard()] } : {})'
      expect(await said(`export default { ${around} }`)).toContain(
        "fyrqo.config.ts:2: the build can't tell which plugins the server gets: a condition decides whether it has `plugins`. Put the condition in the list: `plugins: ready ? [ … ] : []`. This build found no plugin of your own, so the server has none.",
      )
      const mode = "...(process.env.NODE_ENV === 'none' ? { plugins: [guard()] } : {})"
      expect(await said(`export default { ${mode} }`)).not.toContain("can't tell")
      expect(await said('const port = (c) => c\nexport default port({ port: 1 })')).toBe('')
    } finally {
      warn.mockRestore()
    }
  })

  test('or has only built-in plugins: the server needs none of its code', async () => {
    const root = app('export default { plugins: [cors({ origins: [] })] }')
    await Bun.write(
      join(root, 'fyrqo.config.ts'),
      "import { cors } from 'fyrqo/plugins'\nexport default { plugins: [cors({ origins: ['https://a.example'] })] }\n",
    )
    expect(await status(await built(root))).toBe(200)
    expect(existsSync(join(root, '.fyrqo', 'generated', 'plugins.ts'))).toBe(false)
  })
})

test('a config file without a default export stops: none of its options would count', async () => {
  const text =
    'has no default export, so none of its options count: write `export default defineConfig({ … })`.'
  expect(await buildError(app('export const config = { plugins: [guard()] }'))).toContain(text)
  const empty = create({
    'fyrqo.config.ts': '// Options: see the guide.\n/* none yet */\n',
    'src/routes/+page.tsx': 'export default () => <p>the page</p>\n',
  })
  expect(await buildError(empty)).toBe('')
})
