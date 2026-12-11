import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { prerenderPages } from '../../src/cli/prerender.ts'
import { compileRustApp } from '../../src/compiler/rust/app.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** An app that keeps nothing where Fyrqo would look by default (RFC 0020: conventions are defaults). */
const RENAMED = `export default {
  srcDir: 'app',
  routesDir: 'pages',
  channelsDir: 'sockets',
  hooksFile: 'middleware',
  publicDir: 'static',
  workDir: '.work',
  outDir: 'out',
}
`
const FILES = {
  'fyrqo.config.ts': RENAMED,
  'app/pages/+page.tsx':
    'export const prerender = true\nexport default function Home() {\n  return <h1>Renamed</h1>\n}\n',
  'app/pages/api/+server.ts':
    "import { json } from 'fyrqo/server'\nexport function GET() {\n  return json({ ok: true })\n}\n",
  'app/middleware.ts':
    "export const handle = async ({ ctx, resolve }) => {\n  const res = await resolve(ctx)\n  res.headers.set('x-middleware', 'ran')\n  return res\n}\n",
  'app/sockets/chat.ts': 'export function join() {}\n',
  // The default names, in the same app: with the folders renamed they are ordinary files.
  'app/hooks.ts': "export const handle = () => new Response('the default hooks file ran')\n",
  'app/channels/old.ts': 'export function join() {}\n',
  'static/robots.txt': 'User-agent: *\n',
}

describe('conventions are defaults: every folder Fyrqo reads or writes can be renamed', () => {
  test('the defaults', async () => {
    const config = await loadConfig(create({}))
    expect(config.routesDir).toBe(join(config.root, 'src', 'routes'))
    expect(config.channelsDir).toBe(join(config.root, 'src', 'channels'))
    expect(config.hooksFile).toBe(join(config.root, 'src', 'hooks'))
  })

  test('a place outside srcDir is refused', async () => {
    for (const value of ['../routes', '/routes', '.'])
      await expect(
        loadConfig(create({ 'fyrqo.config.ts': `export default { routesDir: '${value}' }` })),
      ).rejects.toThrow('routesDir is a path inside srcDir')
  })

  test('the TS build of an app with every convention renamed', async () => {
    const root = create(FILES)
    const result = await buildApp(root)
    expect(result.clientDir.startsWith(join(root, 'out'))).toBe(true)
    await prerenderPages(result.serverEntry, result.clientDir, () => {})
    // The page from `app/pages`, the file from `static`.
    expect(readFileSync(join(result.clientDir, 'index.html'), 'utf8')).toContain('<h1>Renamed</h1>')
    expect(existsSync(join(result.clientDir, 'robots.txt'))).toBe(true)
    // The types in `.work`, with the routes and the channel that were found.
    const types = readFileSync(join(root, '.work', 'types', 'routes.d.ts'), 'utf8')
    expect(types).toContain('"/api"')
    expect(types).toContain('app/pages/')
    expect(types).toContain('chat')
    expect(types).not.toContain('old')
    // Nothing was written where the defaults point.
    for (const dir of ['.fyrqo', 'dist', 'src', 'public'])
      expect(existsSync(join(root, dir))).toBe(false)

    // The server runs `app/middleware.ts`, not `app/hooks.ts`.
    const server: { default: { fetch(request: Request): Promise<Response> } } = await import(
      result.serverEntry
    )
    const res = await server.default.fetch(new Request('http://localhost/api'))
    expect(res.headers.get('x-middleware')).toBe('ran')
    expect(await res.json()).toEqual({ ok: true })
  }, 90_000)

  test('the Rust compiler reads the same places', async () => {
    const root = create({
      ...FILES,
      'app/middleware.ts': 'export const handle = async ({ ctx, resolve }) => resolve(ctx)\n',
    })
    const config = await loadConfig(root)
    const app = await compileRustApp({
      root,
      srcDir: config.srcDir,
      routesDir: config.routesDir,
      hooksFile: `${config.hooksFile}.ts`,
      channelsDir: config.channelsDir,
    })
    expect(app.code).toContain('fyrqo::Route::new("/api")')
    expect(app.code).toContain('b.hooks(fyrqo::app::hook_fn(')
    // The middleware from `app/middleware.ts` and one channel, from `app/sockets`: the files with the default
    // names are not read.
    const files = app.files.map((f) => relative(root, f).split(sep).join('/')).sort()
    expect(files).toEqual([
      'app/middleware.ts',
      'app/pages/+page.tsx',
      'app/pages/api/+server.ts',
      'app/sockets/chat.ts',
    ])
  })
})
