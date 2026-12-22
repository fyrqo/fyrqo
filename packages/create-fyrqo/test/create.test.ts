import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { wranglerStarter as addStarter } from '../../fyrqo/src/cli/add.ts'
import {
  askMissing,
  crateName,
  parseArgs,
  scaffold,
  workerName,
  wranglerStarter,
} from '../src/index.ts'
import { FYRQO_VERSION } from '../src/versions.ts'

test('parses flags; the rust backend defaults to the rust adapter', () => {
  expect(parseArgs(['my-app'])).toEqual({ name: 'my-app', adapter: 'bun', backend: 'ts' })
  expect(parseArgs(['--backend', 'rust', 'svc'])).toEqual({
    name: 'svc',
    adapter: 'rust',
    backend: 'rust',
  })
  expect(parseArgs(['x', '--backend', 'rust', '--adapter', 'static'])).toMatchObject({
    adapter: 'static',
  })
  expect(parseArgs(['x', '--backend', 'go'])).toContain('--backend')
  expect(parseArgs(['x', '--backend', 'rust', '--adapter', 'bun'])).toContain('rust')
  expect(parseArgs(['x', '--adapter', 'rust'])).toContain('--backend rust')
})

test('crate names are valid Cargo package names', () => {
  expect(crateName('My App')).toBe('my-app-server')
  expect(crateName('2fast')).toBe('fast-server')
  expect(crateName('---')).toBe('app-server')
  expect(crateName('a--b..--')).toBe('a--b-server')
  expect(workerName('--My  App__')).toBe('my-app')
  expect(workerName('***')).toBe('fyrqo-app')
  // Was quadratic in a run of dashes.
  const start = performance.now()
  expect(crateName(`a${'-'.repeat(100_000)}b`)).toBe(`a${'-'.repeat(100_000)}b-server`)
  expect(workerName(`a${'-'.repeat(100_000)}b`)).toBe(`a${'-'.repeat(62)}`)
  expect(performance.now() - start).toBeLessThan(250)
})

test('the app-only starter keeps the template config including strict security headers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-fyrqo-'))
  scaffold({ name: 'shop', kind: 'app', adapter: 'bun', backend: 'ts' }, dir, '0.1.0')
  const config = readFileSync(join(dir, 'fyrqo.config.ts'), 'utf8')
  expect(config).toEqual(readFileSync(join(import.meta.dir, '../template/fyrqo.config.ts'), 'utf8'))
  expect(config).toContain("securityHeaders({ preset: 'strict' })")
})

test('a Rust-backend app gets a server crate, a rust: route and the rust adapter', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'create-fyrqo-')), 'shop')
  scaffold({ name: 'shop', adapter: 'rust', backend: 'rust' }, dir, '0.1.0')
  const config = readFileSync(join(dir, 'fyrqo.config.ts'), 'utf8')
  expect(config).toContain("securityHeaders({ preset: 'strict' })")
  expect(config).toContain("backend: { runtime: 'rust' }")
  expect(config).toContain('adapter: rustAdapter()')
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  expect(config).toContain("import { rustAdapter } from 'fyrqo/adapters/rust'")
  // The adapters are part of fyrqo: one dependency.
  expect(pkg.dependencies).toEqual({ fyrqo: '^0.1.0' })
  expect(readFileSync(join(dir, 'server', 'Cargo.toml'), 'utf8')).toContain('name = "shop-server"')
  expect(readFileSync(join(dir, 'src/routes/api/hello/+server.ts'), 'utf8')).toContain(
    "from 'rust:shop_server'",
  )
  expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('target')
})

test('a TS app has no crate', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'create-fyrqo-')), 'site')
  scaffold({ name: 'site', adapter: 'static', backend: 'ts' }, dir, '0.0.0')
  expect(existsSync(join(dir, 'server'))).toBe(false)
  expect(readFileSync(join(dir, 'fyrqo.config.ts'), 'utf8')).toContain('staticAdapter()')
  expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies.fyrqo).toBe(
    'latest',
  )
})

test("new apps depend on fyrqo's version, not create-fyrqo's", async () => {
  const fyrqo = await Bun.file(new URL('../../fyrqo/package.json', import.meta.url)).json()
  expect(FYRQO_VERSION).toBe(fyrqo.version)
})

test('new apps get the toolchain versions the repo is checked with', async () => {
  const { DEV_DEPENDENCIES } = await import('../src/index.ts')
  const root = await Bun.file(new URL('../../../package.json', import.meta.url)).json()
  for (const [name, range] of Object.entries(DEV_DEPENDENCIES))
    expect(root.devDependencies[name]).toBe(range)
})

test('every app gets an AGENTS.md for its adapter and backend, and a CLAUDE.md that imports it', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'create-fyrqo-')), 'shop')
  scaffold({ name: 'shop', adapter: 'rust', backend: 'rust' }, dir, '0.1.0')
  const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
  expect(agents).not.toContain('<!-- this app -->')
  expect(agents).toContain("'rust:shop_server'")
  expect(agents).toContain('https://www.fyrqo.com/llms.txt')
  expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8').trim()).toBe('@AGENTS.md')

  const site = join(mkdtempSync(join(tmpdir(), 'create-fyrqo-')), 'site')
  scaffold({ name: 'site', adapter: 'static', backend: 'ts' }, site, '0.1.0')
  const staticAgents = readFileSync(join(site, 'AGENTS.md'), 'utf8')
  expect(staticAgents).toContain('fyrqo/adapters/static')
  expect(staticAgents).not.toContain('#[fyrqo::export]')
})

test('a Cloudflare app gets wrangler.jsonc, the adapter and wrangler, on either backend', () => {
  expect(parseArgs(['x', '--adapter', 'cloudflare', '--backend', 'rust'])).toMatchObject({
    adapter: 'cloudflare',
    backend: 'rust',
  })
  const dir = join(mkdtempSync(join(tmpdir(), 'create-fyrqo-')), 'Edge App')
  scaffold({ name: 'Edge App', adapter: 'cloudflare', backend: 'ts' }, dir, '0.1.0')
  expect(readFileSync(join(dir, 'fyrqo.config.ts'), 'utf8')).toContain(
    'adapter: cloudflareAdapter()',
  )
  expect(readFileSync(join(dir, 'wrangler.jsonc'), 'utf8')).toContain('"name": "edge-app"')
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  expect(pkg.dependencies).toEqual({ fyrqo: '^0.1.0' })
  expect(Object.keys(pkg.devDependencies)).toContain('wrangler')
  expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe(
    'node_modules\ndist\n.fyrqo\n.env*\n!.env.example\n.wrangler\n.dev.vars\n.dev.vars.*\n',
  )
  expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toContain('src/worker.ts')
  // `fyrqo add cloudflare` writes the same file.
  expect(wranglerStarter('a')).toBe(addStarter('a'))
})

test('--include and --exclude choose the routes the app serves (backend.routes)', () => {
  expect(parseArgs(['api', '--include', '/api,health', '--exclude', '/api/internal'])).toEqual({
    name: 'api',
    adapter: 'bun',
    backend: 'ts',
    routes: { include: ['/api', '/health'], exclude: ['/api/internal'] },
  })
  const dir = join(mkdtempSync(join(tmpdir(), 'create-fyrqo-')), 'api')
  scaffold(
    { name: 'api', adapter: 'rust', backend: 'rust', routes: { include: ['/api'] } },
    dir,
    '0.1.0',
  )
  const config = readFileSync(join(dir, 'fyrqo.config.ts'), 'utf8')
  expect(config).toContain("securityHeaders({ preset: 'strict' })")
  expect(config).toContain("backend: { runtime: 'rust', routes: { include: ['/api'] } },")
})

test('in a terminal, what the flags left out is asked; a flag given is not asked again', async () => {
  const answers = (list: string[]) => {
    const asked: string[] = []
    return {
      asked,
      ask: async (q: string) => {
        asked.push(q.split('\n')[0] ?? q)
        return list.shift() ?? ''
      },
    }
  }
  // Everything asked: a Rust API server deployed as the native binary, serving /api only.
  const all = answers(['api', 'api', '', '', '', '', 'rust', 'rust', '', 'include', '/api'])
  expect(parseArgs(await askMissing([], all.ask))).toEqual({
    name: 'api',
    kind: 'api',
    layout: 'single',
    types: 'contracts',
    schema: 'fyrqo',
    apiDir: 'api',
    backend: 'rust',
    adapter: 'rust',
    routes: { include: ['/api'] },
  })
  expect(all.asked).toHaveLength(13)
  // Empty answers take the defaults.
  const none = answers([])
  expect(parseArgs(await askMissing([], none.ask))).toEqual({
    name: 'fyrqo-app',
    kind: 'app-api',
    layout: 'single',
    types: 'contracts',
    schema: 'fyrqo',
    apiDir: 'api',
    backend: 'ts',
    adapter: 'bun',
  })
  // Flags are not asked again; an adapter is offered only among those that run the backend.
  const some = answers(['3'])
  expect(
    parseArgs(await askMissing(['site', '--backend', 'ts', '--include', '/'], some.ask)),
  ).toEqual({ name: 'site', backend: 'ts', adapter: 'cloudflare', routes: { include: ['/'] } })
  expect(some.asked).toEqual(['Deploy to'])
})

test('parses by position and refuses ambiguous input before scaffolding', async () => {
  for (const args of [
    ['--adapter'],
    ['--include', '--backend', 'rust'],
    ['app', '--unknown'],
    ['one', 'two'],
    ['--exclude', ','],
    ['--backend', 'rust', '--backend', 'ts'],
    ['--kind', 'api', '--adapter', 'static'],
    ['--kind', 'static', '--adapter', 'bun'],
  ])
    expect(typeof parseArgs(args)).toBe('string')
  expect(parseArgs(['--backend', 'ts', 'ts'])).toMatchObject({ name: 'ts' })
  expect(parseArgs(['--kind', 'api', 'shop'])).toMatchObject({ name: 'shop', kind: 'api' })
  const given = ['bun', '--adapter', 'bun', '--backend', 'ts', '--include', '/']
  expect(
    await askMissing(given, async () => {
      throw new Error('unexpected prompt')
    }),
  ).toEqual(given)
})

test('init previews, keeps existing files and can be repeated', async () => {
  const { setup } = await import('../src/index.ts')
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-init-test-'))
  const args = ['--yes', '--kind', 'api']
  await setup([...args, '--dry-run'], root)
  expect(existsSync(join(root, 'src'))).toBe(false)
  const notes = join(root, 'AGENTS.md')
  await Bun.write(notes, 'my rules')
  await setup(args, root)
  await setup(args, root)
  expect(readFileSync(notes, 'utf8')).toBe('my rules')
  expect(existsSync(join(root, 'src/routes/+page.tsx'))).toBe(false)
  expect(existsSync(join(root, 'src/routes/api/hello/+server.ts'))).toBe(true)
})
