import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { describeImage } from '../../src/cli/images/index.ts'
import { prerenderPages } from '../../src/cli/prerender.ts'
import { compileRustApp } from '../../src/compiler/rust/app.ts'
import { ASSETS_PREFIX } from '../../src/config/defaults/assets.ts'
import { CACHE_IMMUTABLE, CHANNEL_PREFIX } from '../../src/config/defaults.ts'
import { bunFiles } from '../../src/serve/hosts/bun.ts'
import { serveStatic } from '../../src/serve/static.ts'
import type { ClientManifest } from '../../src/server/index.ts'
import type { StaticOptions } from '../../src/spec/types.ts'
import { buildApp, island, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/**
 * An app that keeps nothing where Fyrqo would look by default (RFC 0020: conventions are defaults), `more` options
 * included.
 */
const renamed = (more = ''): string => `export default {
  srcDir: 'app',
  routesDir: 'pages',
  channelsDir: 'sockets',
  hooksFile: 'middleware',
  publicDir: 'static',
  workDir: '.work',
  outDir: 'out',
  assetsPrefix: '/assets/',
  // A stylesheet of any size is a file, so the test sees where it is served.
  inlineCssLimit: 0,
${more}}
`
/** A file of the build that is too large to stay inside the stylesheet (`cssAssetInlineLimit`). */
const FONT = 'f'.repeat(4096)
const FILES = {
  'fyrqo.config.ts': renamed(),
  // An island, an image and a stylesheet with a font: everything the build writes under `assetsPrefix`.
  'app/pages/+page.tsx': `import { Image } from 'fyrqo/image'
import { Cart } from '../components/Cart.tsx'
import logo from '../logo.svg'
export const prerender = true
export default function Home() {
  return (
    <main>
      <h1>Renamed</h1>
      <Image src={logo} alt="Logo" />
      <Cart />
    </main>
  )
}
`,
  'app/components/Cart.tsx': island(),
  'app/logo.svg':
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40"/></svg>\n',
  'app/app.css':
    '@font-face {\n  font-family: Test;\n  src: url(./test.woff2);\n}\nbody {\n  font-family: Test;\n}\n' +
    // Syntax every supported browser reads (Baseline Widely available): served as written.
    '.card {\n  color: light-dark(#111, #eee);\n  & :is(h2, h3) {\n    margin: 0;\n  }\n}\n',
  'app/test.woff2': FONT,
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

/** Every file under `dir`, relative to it. */
const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8', withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => relative(dir, join(f.parentPath, f.name)).split(sep).join('/'))

/** The URLs under `prefix` that `text` names. */
const urlsUnder = (text: string, prefix: string): string[] => [
  ...new Set(text.match(new RegExp(`${prefix}[\\w./~-]+`, 'g')) ?? []),
]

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

    // The page names the stylesheet, the image and the island under `assetsPrefix`, and each is a file in the
    // folder of the same name.
    const html = readFileSync(join(result.clientDir, 'index.html'), 'utf8')
    expect(html).toMatch(/<link rel="stylesheet" href="\/assets\/styles-\w+\.css">/)
    expect(html).toMatch(/<img src="\/assets\/img\/logo\.\w+\.svg"/)
    expect(html).toMatch(/data-c="\/assets\/app\/components\/Cart-\w+\.js"/)
    const urls = urlsUnder(html, '/assets/')
    expect(urls.length).toBe(3)
    // The font left the stylesheet for a file beside it.
    const sheet = urls.find((u) => u.endsWith('.css')) ?? ''
    const font = urlsUnder(readFileSync(join(result.clientDir, sheet), 'utf8'), '/assets/')
    expect(font).toEqual([expect.stringMatching(/^\/assets\/a-\w+\.woff2$/)])
    // Modern CSS as written, minified: not rewritten for browsers older than Fyrqo supports.
    expect(readFileSync(join(result.clientDir, sheet), 'utf8')).toContain(
      '.card{color:light-dark(#111,#eee);& :is(h2,h3){margin:0}}',
    )
    for (const url of [...urls, ...font]) expect(existsSync(join(result.clientDir, url))).toBe(true)
    expect(existsSync(join(result.clientDir, ASSETS_PREFIX))).toBe(false)

    // What both runtimes read: the manifest has the same URLs, and `serve.json` tells the file server (the TS one
    // here, `fyrqo-server` in Rust) which files never change.
    const serverDir = join(root, 'out', 'server')
    const manifest: ClientManifest = JSON.parse(
      readFileSync(join(serverDir, 'manifest.json'), 'utf8'),
    )
    expect(Object.values(manifest.islands).every((u) => urls.includes(u))).toBe(true)
    expect(manifest.css).toEqual({ href: sheet })
    const serve: { static: StaticOptions } = JSON.parse(
      readFileSync(join(serverDir, 'serve.json'), 'utf8'),
    )
    expect(serve.static.immutablePrefix).toBe('/assets/')
    const file = (path: string): Promise<Response | null> =>
      serveStatic(
        new Request(`http://localhost${path}`),
        { ...serve.static, dir: result.clientDir },
        bunFiles,
      )
    for (const url of [...urls, ...font])
      expect((await file(url))?.headers.get('cache-control')).toBe(CACHE_IMMUTABLE)
    expect((await file('/robots.txt'))?.headers.get('cache-control')).not.toBe(CACHE_IMMUTABLE)

    // Nothing in the output names the default folder. The one `/_fyrqo/` left is the realtime endpoint in the
    // server bundle (`/_fyrqo/ch/<name>`): clients built elsewhere connect to it, so it is fixed by design. No visitor
    // can ask for the name a Worker has for its Durable Objects (`ctx.channels`).
    const named: string[] = []
    const channels: string[] = []
    for (const name of filesIn(join(root, 'out'))) {
      const written = readFileSync(join(root, 'out', name), 'utf8')
      const text = written.replaceAll('https://fyrqo.internal/_fyrqo/channels', '')
      if (text.includes(CHANNEL_PREFIX)) channels.push(name)
      if (text.replaceAll(CHANNEL_PREFIX, '').includes(ASSETS_PREFIX.slice(1))) named.push(name)
    }
    expect(named).toEqual([])
    expect(channels).toEqual(['server/app.js'])
  }, 90_000)

  test('the client router, the service worker and the catalog chunks follow assetsPrefix', async () => {
    const root = create({
      ...FILES,
      'fyrqo.config.ts': renamed(
        "  navigation: 'client',\n  pwa: { name: 'Renamed' },\n  i18n: { source: 'en', locales: ['en', 'es'], dir: 'app/locales' },\n",
      ),
      'app/pages/+loading.tsx': 'export default function Loading() {\n  return <p>Loading</p>\n}\n',
      // The island's one message, translated: its catalog chunk is a build file too.
      'app/locales/es.po':
        'msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Language: es\\n"\n\nmsgid "Add"\nmsgstr "Añadir"\n',
    })
    const result = await buildApp(root)
    const serverDir = join(root, 'out', 'server')
    const manifest: ClientManifest = JSON.parse(
      readFileSync(join(serverDir, 'manifest.json'), 'utf8'),
    )
    expect(manifest.router).toMatch(/^\/assets\/fyrqo-router-\w+\.js$/)
    expect(manifest.loading).toMatch(/^\/assets\/loading-\w+\.json$/)
    const chunk = manifest.i18n?.['app/components/Cart.tsx']?.es ?? ''
    expect(chunk).toMatch(/^\/assets\/i18n\/es\/Cart-\w+\.js$/)
    for (const url of [manifest.router, manifest.loading, chunk])
      expect(existsSync(join(result.clientDir, url ?? 'missing'))).toBe(true)
    // The service worker caches the build's files by their prefix.
    expect(readFileSync(join(result.clientDir, 'sw.js'), 'utf8')).toContain('"/assets/"')
    expect(existsSync(join(result.clientDir, ASSETS_PREFIX))).toBe(false)
    // The Spanish page loads the same files: a file keeps its URL in every locale, in any folder.
    const server: { default: { fetch(request: Request): Promise<Response> } } = await import(
      result.serverEntry
    )
    const es = await (
      await server.default.fetch(
        new Request('http://localhost/es', { headers: { accept: 'text/html' } }),
      )
    ).text()
    expect(es).toContain(`data-l="${chunk}"`)
    expect(es).toContain(`src="${manifest.router}"`)
    expect(es).not.toContain('/es/assets/')
  }, 90_000)

  test('fyrqo build hands the prefix to the adapter: a static host caches its folder for good', () => {
    const fyrqo = join(import.meta.dir, '..', '..')
    const adapter = join(fyrqo, 'src', 'adapters', 'static', 'index.ts')
    const root = create({
      'fyrqo.config.ts': `import { staticAdapter } from ${JSON.stringify(adapter)}\n${renamed('  adapter: staticAdapter(),\n')}`,
      'app/pages/+page.tsx': FILES['app/pages/+page.tsx'],
      'app/components/Cart.tsx': FILES['app/components/Cart.tsx'],
      'app/logo.svg': FILES['app/logo.svg'],
    })
    const run = Bun.spawnSync(
      [process.execPath, join(fyrqo, 'bin', 'fyrqo.ts'), 'build', '--root', root],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    expect({ code: run.exitCode, stderr: run.stderr.toString() }).toEqual({ code: 0, stderr: '' })
    // The `_headers` file of the static output (Cloudflare Pages, Netlify): the first rule is the build's files.
    const site = join(root, 'out', 'static')
    const headers = readFileSync(join(site, '_headers'), 'utf8')
    expect(headers.startsWith(`/assets/*\n  Cache-Control: ${CACHE_IMMUTABLE}\n`)).toBe(true)
    expect(headers).not.toContain(ASSETS_PREFIX)
    const island = /data-c="([^"]+)"/.exec(readFileSync(join(site, 'index.html'), 'utf8'))?.[1]
    expect(island).toMatch(/^\/assets\/app\/components\/Cart-\w+\.js$/)
    expect(existsSync(join(site, island ?? 'missing'))).toBe(true)
  }, 90_000)

  test('assetsPrefix is a URL path with a slash at both ends', async () => {
    const load = (value: string) =>
      loadConfig(
        create({ 'fyrqo.config.ts': `export default { assetsPrefix: ${JSON.stringify(value)} }` }),
      )
    expect((await loadConfig(create({}))).assetsPrefix).toBe(ASSETS_PREFIX)
    expect((await load('/static/v2/')).assetsPrefix).toBe('/static/v2/')
    for (const value of [
      '/',
      '',
      'assets/',
      '/assets',
      '//',
      '/a//b/',
      '/../up/',
      '/.hidden/',
      '/two words/',
      '/a?b/',
      'https://cdn.example.com/assets/',
    ])
      await expect(load(value)).rejects.toThrow('assetsPrefix is a URL path')
    // The realtime endpoint keeps its place, so build files can't take it.
    await expect(load(CHANNEL_PREFIX)).rejects.toThrow('realtime channels')
  })

  test('the folders inside the prefix keep their names', async () => {
    expect((await loadConfig(create({}))).images.prefix).toBe('/_fyrqo/img/')
    const moved = await loadConfig(create({ 'fyrqo.config.ts': renamed() }))
    expect(moved.images.prefix).toBe('/assets/img/')
  })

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
      // As the Rust build does: the image's source is the one the TS build gave it.
      image: (file) => describeImage(file, readFileSync(file), config.images).source,
    })
    expect(app.code).toContain('fyrqo::Route::new("/api")')
    expect(app.code).toContain('b.hooks(fyrqo::app::hook_fn(')
    // The image is compiled in with its URL under `assetsPrefix`; the generated Rust names no build folder itself.
    expect(app.code).toMatch(/\/assets\/img\/logo\.\w+\.svg/)
    expect(app.code).not.toContain(ASSETS_PREFIX)
    // The middleware from `app/middleware.ts` and one channel, from `app/sockets`: the files with the default
    // names are not read.
    const files = app.files.map((f) => relative(root, f).split(sep).join('/')).sort()
    expect(files).toEqual([
      'app/components/Cart.tsx',
      'app/middleware.ts',
      'app/pages/+page.tsx',
      'app/pages/api/+server.ts',
      'app/sockets/chat.ts',
    ])
  })
})
