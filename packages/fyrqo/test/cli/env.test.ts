import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import {
  appEnv,
  dotenvNames,
  envTypes,
  findSecrets,
  missingEnv,
  publicEnv,
  resolveEnvConfig,
  secrets,
  secretsMessage,
  writeEnvTypes,
} from '../../src/cli/env.ts'
import { checkPortable, writeRustCrate } from '../../src/cli/rust.ts'
import { buildApp, buildError, island, PAGE, projects, TSCONFIG } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** Every file under `dir`, as one text. */
function textOf(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), 'utf8'))
    .join('\n')
}

describe('env in the config', () => {
  test('defaults: the FYRQO_PUBLIC_ prefix, nothing declared, the scan on', () => {
    expect(resolveEnvConfig()).toEqual({
      publicPrefix: 'FYRQO_PUBLIC_',
      public: {},
      server: {},
      scan: true,
      scanMinLength: 8,
    })
  })

  test('declared variables are resolved, each on its side of the prefix', () => {
    const env = resolveEnvConfig({
      publicPrefix: 'PUBLIC_',
      public: { PUBLIC_API_URL: { required: true }, PUBLIC_ID: {} },
      server: { DATABASE_URL: { required: true }, SENTRY_DSN: {} },
      scan: false,
    })
    expect(env.public).toEqual({
      PUBLIC_API_URL: { required: true },
      PUBLIC_ID: { required: false },
    })
    expect(env.server).toEqual({
      DATABASE_URL: { required: true },
      SENTRY_DSN: { required: false },
    })
    expect(env.scan).toBe(false)
    expect(() => resolveEnvConfig({ public: { API_URL: {} } })).toThrow(
      '[fyrqo] env: public.API_URL: a public variable\'s name starts with "FYRQO_PUBLIC_". Rename it FYRQO_PUBLIC_API_URL, or declare it in env.server.',
    )
    expect(() => resolveEnvConfig({ server: { FYRQO_PUBLIC_KEY: {} } })).toThrow(
      'server.FYRQO_PUBLIC_KEY: names starting with "FYRQO_PUBLIC_" are public',
    )
    // An empty prefix would make every variable public.
    expect(() => resolveEnvConfig({ publicPrefix: '' })).toThrow('publicPrefix "" must be a name')
    expect(() => resolveEnvConfig({ server: { 'MY-KEY': {} } })).toThrow(
      '"MY-KEY" is not a variable name',
    )
    // An empty value would be found in every file.
    expect(() => resolveEnvConfig({ scanMinLength: 0 })).toThrow(
      '[fyrqo] env: scanMinLength must be a whole number, 1 or more. `scan: false` turns the scan off.',
    )
  })

  test('fyrqo.config.ts: `env` and `serverOnly` are validated and resolved', async () => {
    const root = create({
      'fyrqo.config.ts':
        "export default { env: { server: { DATABASE_URL: { required: true } } }, serverOnly: { dirs: ['src/backend', 'lib/private'] } }",
    })
    const config = await loadConfig(root)
    expect(config.env.server).toEqual({ DATABASE_URL: { required: true } })
    expect(config.app.islands).toBeUndefined()
    expect(config.serverOnly.dirs).toEqual([join(root, 'src/backend'), join(root, 'lib/private')])
    // The default folder follows `srcDir`.
    const moved = await loadConfig(
      create({ 'fyrqo.config.ts': "export default { srcDir: 'app' }" }),
    )
    expect(moved.serverOnly.dirs).toEqual([join(moved.root, 'app/server')])
    // The size of island props that gets a warning in dev reaches both runtimes with the app options.
    const quiet = await loadConfig(
      create({
        'fyrqo.config.ts':
          'export default { app: { islands: { propsWarn: 0 } }, env: { scanMinLength: 12 } }',
      }),
    )
    expect(quiet.app.islands).toEqual({ propsWarn: 0 })
    expect(quiet.env.scanMinLength).toBe(12)
    const bad = create({
      'fyrqo.config.ts':
        'export default { env: { public: { FYRQO_PUBLIC_X: { require: true } } } }',
    })
    expect(loadConfig(bad)).rejects.toThrow(
      'env.public.FYRQO_PUBLIC_X.require: unknown option (did you mean "required"?)',
    )
  })
})

describe('public variables', () => {
  const config = resolveEnvConfig({
    public: { FYRQO_PUBLIC_API_URL: { required: true }, FYRQO_PUBLIC_ID: {} },
    server: { DATABASE_URL: { required: true }, STRIPE_KEY: { required: true }, SENTRY_DSN: {} },
  })

  test('only variables with the prefix are public', () => {
    expect(
      publicEnv(config, { FYRQO_PUBLIC_API_URL: '/api', FYRQO_MODE: 'api', DATABASE_URL: 'x' }),
    ).toEqual({ publicPrefix: 'FYRQO_PUBLIC_', values: { FYRQO_PUBLIC_API_URL: '/api' } })
  })

  test('a required variable is missing when it is unset or empty', () => {
    expect(missingEnv(config.public, { FYRQO_PUBLIC_API_URL: '' })).toEqual([
      'FYRQO_PUBLIC_API_URL',
    ])
    expect(missingEnv(config.public, { FYRQO_PUBLIC_API_URL: '/api' })).toEqual([])
    expect(missingEnv(config.server, { STRIPE_KEY: 'sk' })).toEqual(['DATABASE_URL'])
  })

  test('`fyrqo sync` types the declared ones on import.meta.env', () => {
    expect(
      envTypes(config),
    ).toBe(`// Written by fyrqo build/dev/sync from \`env.public\` in fyrqo.config.ts. Do not edit.
interface ImportMetaEnv {
  /** Required: the build fails when it is not set. */
  readonly FYRQO_PUBLIC_API_URL: string
  readonly FYRQO_PUBLIC_ID?: string
}
`)
    const root = create({})
    const file = join(root, '.fyrqo', 'types', 'env.d.ts')
    expect(writeEnvTypes(join(root, '.fyrqo'), config)).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('readonly FYRQO_PUBLIC_API_URL: string')
    // Unchanged: left alone, so the TypeScript server does not check again.
    expect(writeEnvTypes(join(root, '.fyrqo'), config)).toBe(false)
    // Nothing declared any more: no stale types.
    expect(writeEnvTypes(join(root, '.fyrqo'), resolveEnvConfig())).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  test('the build inlines them into browser and server code, and unset ones are undefined', async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': `import { api } from '../lib/config.ts'
export function Cart() {
  const region = import.meta.env.FYRQO_PUBLIC_REGION ?? 'no-region-set'
  return (
    <button onClick={() => {}}>
      {api} {region} {String(import.meta.env.DEV)} {process.env.NODE_ENV}
    </button>
  )
}
`,
      'src/lib/config.ts': 'export const api = import.meta.env.FYRQO_PUBLIC_API_URL',
    })
    await buildApp(root, { FYRQO_PUBLIC_API_URL: 'https://api.example.test/v1' })
    const client = textOf(join(root, 'dist', 'client'))
    expect(client).toContain('https://api.example.test/v1')
    expect(client).toContain('no-region-set')
    expect(client).not.toContain('import.meta.env')
    expect(client).not.toContain('process.env')
    expect(readFileSync(join(root, 'dist', 'server', 'app.js'), 'utf8')).toContain(
      'https://api.example.test/v1',
    )
  })

  test('a required public variable that is not set fails the build', async () => {
    const root = create({
      'fyrqo.config.ts':
        'export default { env: { public: { FYRQO_PUBLIC_API_URL: { required: true }, FYRQO_PUBLIC_SITE: { required: true }, FYRQO_PUBLIC_ID: {} } } }',
      'src/routes/+page.tsx': 'export default () => <p>{import.meta.env.FYRQO_PUBLIC_API_URL}</p>',
    })
    expect(await buildError(root, { FYRQO_PUBLIC_SITE: '' })).toBe(
      'Missing required public environment variables: FYRQO_PUBLIC_API_URL, FYRQO_PUBLIC_SITE. Their values are inlined into the build: set them when you run the build, or remove `required` from `env.public` in fyrqo.config.ts.',
    )
    expect(
      await buildError(root, { FYRQO_PUBLIC_API_URL: '/api', FYRQO_PUBLIC_SITE: 'https://x.test' }),
    ).toBe('')
    // The build wrote the types of what the config declares.
    expect(readFileSync(join(root, '.fyrqo', 'types', 'env.d.ts'), 'utf8')).toContain(
      'readonly FYRQO_PUBLIC_ID?: string',
    )
  })
})

describe('public variables on the Rust runtime', () => {
  const files = {
    'src/routes/+page.tsx': `export default function Home() {
  return (
    <p>
      {import.meta.env.FYRQO_PUBLIC_API_URL} {import.meta.env.FYRQO_PUBLIC_REGION ?? 'no-region-set'}
    </p>
  )
}
`,
  }

  test('the generated Rust has the same values inlined, so both runtimes send the same HTML', async () => {
    const root = create(files)
    const config = await loadConfig(root)
    const dir = await writeRustCrate(config, () => {}, {
      FYRQO_PUBLIC_API_URL: 'https://api.example.test/v1',
    })
    const rust = readFileSync(join(dir, 'src', 'app.rs'), 'utf8')
    expect(rust).toContain('https://api.example.test/v1')
    expect(rust).toContain('no-region-set')
  })

  test('reading one keeps the app portable', async () => {
    expect(await checkPortable(await loadConfig(create(files)), {})).toBeNull()
  })
})

describe('the build flags in portable code', () => {
  // The guide: `import.meta.env.DEV` and `process.env.NODE_ENV` stay available everywhere.
  const files = {
    'fyrqo.config.ts': 'export default {portable:true}',
    'src/routes/+page.tsx': `export function loader() {
  return { stage: process.env.NODE_ENV, dev: import.meta.env.DEV }
}

export default function Home(props: { data: ReturnType<typeof loader> }) {
  return (
    <p>
      {import.meta.env.DEV ? 'the dev server' : 'a build'} in {process.env.NODE_ENV} {props.data.stage}
    </p>
  )
}
`,
  }

  test('a page that reads them is portable, in a build and in dev', async () => {
    const config = await loadConfig(create(files))
    expect(await checkPortable(config, {})).toBeNull()
    expect(await checkPortable(config, {}, true)).toBeNull()
  })

  test('the generated Rust has the values the production bundle defines', async () => {
    const dir = await writeRustCrate(await loadConfig(create(files)), () => {}, {})
    const rust = readFileSync(join(dir, 'src', 'app.rs'), 'utf8')
    expect(rust).toContain('fyrqo::Value::str("production")')
    expect(rust).toContain('if fyrqo::Value::Bool(false).truthy()')
    expect(rust).not.toContain('development')
  })

  test('the TS bundle of the same build has the same values', async () => {
    const root = create(files)
    await buildApp(root)
    const server = textOf(join(root, 'dist', 'server'))
    expect(server).toContain('production')
    expect(server).not.toContain('import.meta.env.DEV')
    expect(server).not.toContain('process.env.NODE_ENV')
  })

  test('any other read of them names the way that is portable', async () => {
    const page = (read: string): Record<string, string> => ({
      'fyrqo.config.ts': files['fyrqo.config.ts'],
      'src/routes/+page.tsx': `export function loader() {\n  return { v: ${read} }\n}\nexport default function Home() {\n  return <p />\n}\n`,
    })
    const problem = async (read: string): Promise<string> =>
      (await checkPortable(await loadConfig(create(page(read))), {})) ?? ''
    expect(await problem('process.env.DATABASE_URL')).toBe('')
    expect(await problem('Object.keys(process.env)')).toContain(
      'Read a server variable as `process.env.NAME` or `ctx.platform.env.NAME`',
    )
    expect(await problem('import.meta.env.MODE')).toContain(
      '`import.meta` is not portable, except `import.meta.env.DEV`, `import.meta.env.FORM` and the public variables',
    )
  })
})

describe('server variables in browser code', () => {
  test('reading one fails the build, naming the variable and the file', async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import { key } from '../lib/pay.ts'",
        'export const all = [key, import.meta.env.MODE]',
      ),
      'src/lib/pay.ts':
        "export const key = process.env.STRIPE_KEY ?? process.env['STRIPE_FALLBACK']",
    })
    expect(await buildError(root, { STRIPE_KEY: 'sk_live_1234567890' })).toBe(
      `✖ src/components/Cart.tsx reads import.meta.env.MODE, but this code runs in the browser, where server variables do not exist.
✖ src/lib/pay.ts reads process.env.STRIPE_KEY, process.env.STRIPE_FALLBACK, but this code runs in the browser, where server variables do not exist.
  Browser code reads only public variables, as import.meta.env.FYRQO_PUBLIC_…: their values are inlined at build time.
  Read any other variable in a loader, an action or an endpoint, and pass what the page needs as data.`,
    )
    expect(existsSync(join(root, 'dist', 'client'))).toBe(false)
  })

  test('a loader in a page with an island reads what it likes; a package’s own reads are not the app’s', async () => {
    const root = create({
      'node_modules/pkg/package.json': '{"name":"pkg","main":"index.js"}',
      'node_modules/pkg/index.js':
        'export const debug = typeof process !== "undefined" && process.env.PKG_DEBUG',
      'src/routes/+page.tsx': `import { debug } from 'pkg'
export const loader = () => ({ db: process.env.DATABASE_URL ?? '' })
export default function Home(props: { data: { db: string } }) {
  return <button onClick={() => {}}>{props.data.db}{String(debug)}</button>
}
`,
    })
    expect(await buildError(root, { DATABASE_URL: 'postgres://user:pw@db/app' })).toBe('')
  })

  test('the public prefix is the configured one', async () => {
    const root = create({
      'fyrqo.config.ts': "export default { env: { publicPrefix: 'PUBLIC_' } }",
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        '',
        'export const all = [import.meta.env.PUBLIC_SITE, import.meta.env.FYRQO_PUBLIC_SITE]',
      ),
    })
    const message = await buildError(root, { PUBLIC_SITE: 'https://site.test' })
    expect(message).toContain('src/components/Cart.tsx reads import.meta.env.FYRQO_PUBLIC_SITE,')
    expect(message).toContain('as import.meta.env.PUBLIC_…')
  })
})

describe('the secret scan', () => {
  const config = resolveEnvConfig({ server: { STRIPE_KEY: {}, SHORT: {}, API_HOST: {} } })

  test('reads the names the .env files define', () => {
    const root = create({
      '.env':
        '# comment\nDATABASE_URL=postgres://x\nexport SESSION_SECRET="abc"\n  SPACED = 1\nnot a line\n',
      '.env.production.local': 'STRIPE_KEY=sk_live\n',
      '.envrc': 'IGNORED=1\n',
      'env.txt': 'ALSO_IGNORED=1\n',
    })
    expect(dotenvNames(root).sort()).toEqual([
      'DATABASE_URL',
      'SESSION_SECRET',
      'SPACED',
      'STRIPE_KEY',
    ])
    expect(dotenvNames(join(root, 'missing'))).toEqual([])
  })

  test('searches for the app’s server variables: declared or in .env, set, and 8 characters or longer', () => {
    const root = create({
      '.env': 'SESSION_SECRET=x\nFYRQO_PUBLIC_SITE=x\nNODE_ENV=x\nFYRQO_ENV=x\nUNSET_ONE=x\n',
    })
    const found = secrets(config, root, {
      STRIPE_KEY: 'sk_live_1234567890',
      SHORT: '1234567',
      SESSION_SECRET: 'a-long-session-secret',
      // Public by its name, or part of a value that is public: nothing to hide.
      FYRQO_PUBLIC_SITE: 'https://api.example.test',
      API_HOST: 'api.example.test',
      // Fyrqo's own switches, which every bundle may name.
      NODE_ENV: 'production',
      FYRQO_ENV: 'production',
      // Set by the machine, not by the app: not the app's secrets.
      HOME: '/home/someone',
      GITHUB_SERVER_URL: 'https://github.com',
    })
    expect(found).toEqual([
      { name: 'STRIPE_KEY', value: 'sk_live_1234567890' },
      { name: 'SESSION_SECRET', value: 'a-long-session-secret' },
    ])
    // `env.scanMinLength` moves the line.
    const shorter = resolveEnvConfig({ server: { SHORT: {}, PIN: {} }, scanMinLength: 4 })
    expect(secrets(shorter, root, { SHORT: '1234567', PIN: '123' })).toEqual([
      { name: 'SHORT', value: '1234567' },
    ])
  })

  test('finds a value as written or as JavaScript escapes it, and the message never shows it', () => {
    const list = [
      { name: 'STRIPE_KEY', value: 'sk_live_1234567890' },
      { name: 'QUOTED', value: 'pass"word\\1' },
      { name: 'ABSENT', value: 'not-in-any-file' },
    ]
    const found = findSecrets(
      [
        { file: '_fyrqo/a.js', text: 'var k="sk_live_1234567890"' },
        { file: '_fyrqo/b.js', text: 'var q="pass\\"word\\\\1"' },
        { file: '_fyrqo/c.js', text: 'var none=1' },
      ],
      list,
    )
    expect(found).toEqual([
      { name: 'STRIPE_KEY', file: '_fyrqo/a.js' },
      { name: 'QUOTED', file: '_fyrqo/b.js' },
    ])
    const message = secretsMessage(found, 'FYRQO_PUBLIC_')
    expect(message).toContain(
      '✖ The value of STRIPE_KEY, a server variable, is in the browser build: _fyrqo/a.js',
    )
    expect(message).toContain('If a credential matches public text')
    for (const { value } of list) expect(message).not.toContain(value)
  })

  const leak = {
    'fyrqo.config.ts': 'export default { env: { server: { STRIPE_KEY: { required: true } } } }',
    'src/routes/+page.tsx': PAGE,
    // The import check cannot see this one: the value was copied into a JSON file an island imports.
    'src/components/Cart.tsx': island(
      "import settings from '../settings.json'",
      'export const s = settings',
    ),
    'src/settings.json': '{"stripe":"sk_live_1234567890abcdef"}',
  }

  test('a server variable’s value in the browser build fails the build', async () => {
    const root = create(leak)
    const message = await buildError(root, { STRIPE_KEY: 'sk_live_1234567890abcdef' })
    expect(message).toMatch(
      /^✖ The value of STRIPE_KEY, a server variable, is in the browser build: _fyrqo\/src\/components\/Cart-\w+\.js\n/,
    )
    expect(message).not.toContain('sk_live')
    expect(existsSync(join(root, 'dist', 'client'))).toBe(false)
    // Another value: nothing to find.
    expect(await buildError(root, { STRIPE_KEY: 'sk_live_another_value' })).toBe('')
  })

  test('a variable from the app’s .env file is searched for without being declared', async () => {
    const root = create({
      ...leak,
      'fyrqo.config.ts': 'export default {}',
      '.env': 'STRIPE_KEY=x\n',
    })
    expect(await buildError(root, { STRIPE_KEY: 'sk_live_1234567890abcdef' })).toContain(
      'The value of STRIPE_KEY, a server variable, is in the browser build',
    )
  })

  test('`env.scan: false` turns it off', async () => {
    const root = create({
      ...leak,
      'fyrqo.config.ts': 'export default { env: { scan: false, server: { STRIPE_KEY: {} } } }',
    })
    expect(await buildError(root, { STRIPE_KEY: 'sk_live_1234567890abcdef' })).toBe('')
    expect(textOf(join(root, 'dist', 'client'))).toContain('sk_live_1234567890abcdef')
  })
})

describe('required server variables', () => {
  test('the build writes them into serve.json, for the server to check when it starts', async () => {
    const root = create({
      'fyrqo.config.ts':
        'export default { env: { server: { DATABASE_URL: { required: true }, STRIPE_KEY: { required: true }, SENTRY_DSN: {} } } }',
      'src/routes/+page.tsx': 'export default () => <p>hi</p>',
    })
    // Not needed to build: the server checks them, where they are set.
    await buildApp(root)
    const serve: unknown = JSON.parse(
      readFileSync(join(root, 'dist', 'server', 'serve.json'), 'utf8'),
    )
    expect(serve).toMatchObject({ requiredEnv: ['DATABASE_URL', 'STRIPE_KEY'] })
    expect(readFileSync(join(root, 'dist', 'server', 'entry.js'), 'utf8')).toContain(
      '"requiredEnv":["DATABASE_URL","STRIPE_KEY"]',
    )
  })
})

describe("--root: the `.env` files read are the app's, wherever the command is run", () => {
  const cli = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')
  /** A workspace folder with the app in `app/`: its `.env` holds a public label the build requires. */
  const workspace = (files: Record<string, string> = {}): string =>
    create({
      'app/tsconfig.json': TSCONFIG,
      'app/fyrqo.config.ts':
        'export default { env: { public: { FYRQO_PUBLIC_LABEL: { required: true } } } }',
      'app/src/routes/+page.tsx':
        "export default () => <p>{import.meta.env.FYRQO_PUBLIC_LABEL}/{import.meta.env.FYRQO_PUBLIC_EXTRA ?? 'none'}</p>",
      'app/.env': 'FYRQO_PUBLIC_LABEL=FyrqoCedar\n',
      ...files,
    })
  /** The variables of this test run, without any a fixture sets, and without the test runner's `NODE_ENV=test` (Bun skips `.env.local` under it). */
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(FYRQO_PUBLIC_|STRIPE_|NODE_ENV$)/.test(name),
    ),
  )
  /** `fyrqo build` run in `cwd`: its exit code and errors, and the page the built server renders. */
  const built = async (
    root: string,
    cwd: string,
    args: string[],
    env: Record<string, string> = {},
  ): Promise<{ code: number; stderr: string; page: string }> => {
    const run = Bun.spawnSync([process.execPath, cli, 'build', ...args], {
      cwd,
      env: { ...clean, ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    let page = ''
    if (run.exitCode === 0) {
      // In a process of its own: this one keeps the modules of the build before.
      const entry = join(root, 'app', 'dist', 'server', 'entry.js')
      const html = Bun.spawnSync(
        [
          process.execPath,
          '-e',
          `const server = await import(${JSON.stringify(entry)})
const response = await server.default.fetch(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
process.stdout.write(await response.text())`,
        ],
        { cwd: root, env: clean, stdout: 'pipe', stderr: 'pipe' },
      ).stdout.toString()
      page = /<p>(.*?)<\/p>/.exec(html)?.[1] ?? html
    }
    return { code: run.exitCode ?? 1, stderr: run.stderr.toString(), page }
  }
  const ok = (page: string) => ({ code: 0, stderr: '', page })

  test('a build from the parent folder with --root is the build from the app folder', async () => {
    const root = workspace()
    const app = join(root, 'app')
    expect(await built(root, app, [])).toEqual(ok('FyrqoCedar/none'))
    expect(await built(root, root, ['--root', 'app'])).toEqual(ok('FyrqoCedar/none'))
    expect(await built(root, root, ['--root', app])).toEqual(ok('FyrqoCedar/none'))
  }, 120_000)

  test('a variable set in the environment wins over the file, from either folder', async () => {
    const root = workspace()
    const env = { FYRQO_PUBLIC_LABEL: 'FromTheShell' }
    expect(await built(root, join(root, 'app'), [], env)).toEqual(ok('FromTheShell/none'))
    expect(await built(root, root, ['--root', 'app'], env)).toEqual(ok('FromTheShell/none'))
  }, 120_000)

  test("the `.env` files of the folder the command runs in are not the app's", async () => {
    const root = workspace({
      '.env': 'FYRQO_PUBLIC_LABEL=Workspace\nFYRQO_PUBLIC_EXTRA=workspace-only\n',
      'app/.env.local': 'FYRQO_PUBLIC_EXTRA=app-local\n',
    })
    const expected = ok('FyrqoCedar/app-local')
    expect(await built(root, join(root, 'app'), [])).toEqual(expected)
    expect(await built(root, root, ['--root', 'app'])).toEqual(expected)
    // The environment itself still wins, also when a file of that folder names the variable too.
    const env = { FYRQO_PUBLIC_LABEL: 'FromTheShell' }
    expect(await built(root, root, ['--root', 'app'], env)).toEqual(ok('FromTheShell/app-local'))
  }, 120_000)

  test("a secret of the app's .env file is searched for in the browser build from the parent folder too", async () => {
    const root = workspace({
      'app/.env': 'FYRQO_PUBLIC_LABEL=FyrqoCedar\nSTRIPE_KEY=sk_live_1234567890abcdef\n',
      'app/src/routes/+page.tsx': PAGE,
      'app/src/components/Cart.tsx': island('', "export const key = 'sk_live_1234567890abcdef'"),
    })
    for (const [cwd, args] of [
      [join(root, 'app'), []],
      [root, ['--root', 'app']],
    ] as const) {
      const run = await built(root, cwd, [...args])
      expect(run.code).toBe(1)
      expect(run.stderr).toContain('The value of STRIPE_KEY, a server variable, is in the browser')
    }
  }, 120_000)

  test('appEnv: what changes in the environment', () => {
    const root = workspace({
      '.env': 'SHARED=workspace\nONLY_HERE=1\nKEPT=same\n',
      'app/.env': 'SHARED=app\nAPP_ONLY=$SHARED-2\n',
    })
    const app = join(root, 'app')
    const none = { set: { NODE_ENV: 'production' }, mode: 'production', files: [], outside: [] }
    expect(
      appEnv({ root: join(root, 'missing'), cwd: app, env: {}, mode: 'production' }),
    ).toMatchObject({ remove: [], ...none })
    // As Bun leaves it for a process started in `root`: its files' variables are set.
    const env = { PATH: '/bin', SHARED: 'workspace', ONLY_HERE: '1', KEPT: 'from the shell' }
    const command = { root: app, cwd: root, mode: 'development' } as const
    const read = { mode: 'development', files: ['.env'] }
    expect(appEnv({ ...command, env })).toEqual({
      remove: ['SHARED', 'ONLY_HERE'],
      set: { NODE_ENV: 'development', SHARED: 'app', APP_ONLY: 'app-2' },
      outside: [],
      ...read,
    })
    // Set in the environment itself (another value than the file's): it stays, and wins.
    const shell = { ...env, SHARED: 'shell' }
    const kept = { set: { NODE_ENV: 'development', APP_ONLY: 'shell-2' }, outside: ['SHARED'] }
    expect(appEnv({ ...command, env: shell })).toEqual({ remove: ['ONLY_HERE'], ...kept, ...read })
    // The same value as the file's: known where the process can say what it was started with.
    const started = { PATH: '/bin', SHARED: 'workspace', KEPT: 'from the shell' }
    expect(appEnv({ ...command, env, started })).toEqual({
      remove: ['ONLY_HERE'],
      set: { NODE_ENV: 'development', APP_ONLY: 'workspace-2' },
      outside: ['SHARED'],
      ...read,
    })
  })
})

test('mixed escapes in single-quoted and template literals are checked without executing the file', () => {
  const list = [{ name: 'KEY', value: 'abc"def\\ghi\njk!' }]
  const files = [
    { file: 'a.js', text: "const a='abc\"def\\\\ghi\\njk\\x21'" },
    { file: 'b.js', text: 'throw `abc\\u0022def\\\\ghi\\njk\\u{21}`' },
    { file: 'c.js', text: 'unrelated abcdefghijk!' },
  ]
  expect(findSecrets(files, list)).toEqual([
    { name: 'KEY', file: 'a.js' },
    { name: 'KEY', file: 'b.js' },
  ])
})

test('a key is found however its line breaks are written, and in a JSON value by its own', () => {
  const root = create({ '.env': 'KEY=x\nACCOUNT=x\n' })
  const config = resolveEnvConfig({})
  const LINES = ['-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADAN', '-----END PRIVATE KEY-----']
  const account = JSON.stringify({
    type: 'service_account',
    project_id: 'my-project',
    private_key: `${LINES.join('\n')}\n`,
    token_uri: 'https://oauth2.example.org/token',
  })
  /** The names found in a script that has `key` as a constant, with `KEY` and `ACCOUNT` as they are set. */
  const found = (key: string, env: Record<string, string>): string[] =>
    findSecrets(
      [{ file: 'a.js', text: `const k=${JSON.stringify(key)}` }],
      secrets(config, root, env),
    ).map(({ name }) => name)
  const breaks = {
    'a line break': '\n',
    'Windows line breaks': '\r\n',
    'a backslash and an n': '\\n',
  }
  for (const [set, one] of Object.entries(breaks))
    for (const [written, other] of Object.entries(breaks))
      for (const end of ['', one])
        expect([set, written, found(LINES.join(other), { KEY: LINES.join(one) + end })]).toEqual([
          set,
          written,
          ['KEY'],
        ])
  expect(found(LINES.join('\n'), { ACCOUNT: account })).toEqual(['ACCOUNT'])
  // The rest of such a value is in honest code too.
  for (const text of ['my-project', 'service_account', 'https://oauth2.example.org/token'])
    expect(found(text, { ACCOUNT: account })).toEqual([])
  // A part with such a name can be made of words, which are in honest code too.
  const plain = {
    credentials: 'same-origin',
    tokenType: 'Bearer token',
    token_endpoint_auth_method: 'client_secret_basic',
    tokenField: 'accessToken',
    tokenHeader: 'X-CSRF-TOKEN',
    tokenPath: '/oauth2/token',
  }
  for (const text of Object.values(plain))
    expect([text, found(text, { ACCOUNT: JSON.stringify(plain) })]).toEqual([text, []])
  const keys = {
    password: 'summer2026',
    clientSecret: 'dGhpcyBpcyBhIGtleQ',
    apiToken: '/kQ4zR+vT8mW2x',
    secret: 'xkcd=horse!',
    privateKeys: { old: 'words', privateKey: 'A1B2C3D4E5F6' },
  }
  const values = [
    'summer2026',
    'dGhpcyBpcyBhIGtleQ',
    '/kQ4zR+vT8mW2x',
    'xkcd=horse!',
    'A1B2C3D4E5F6',
  ]
  for (const text of values)
    expect([text, found(text, { ACCOUNT: JSON.stringify(keys) })]).toEqual([text, ['ACCOUNT']])
})
