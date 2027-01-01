/**
 * `livePages()` (RFC 0059) in a built app, on Bun and in a Worker with Workers KV: a text that was written after the
 * build is shown at once, and translated from the next visit on by a server the app reaches by `MOZILLA_URL`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { freePort } from '../scripts/local-server.ts'
import { ensureTools, tools, wranglerDev } from './runtimes/tools.ts'

const root = join(import.meta.dir, '..')
const key = 'a key of this test'
/** What the translation server was asked for. */
const asked: { key: string | null; to: string; texts: string[] }[] = []
const translator = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request) {
    const { to, texts } = (await request.json()) as { to: string; texts: string[] }
    asked.push({ key: request.headers.get('authorization'), to, texts })
    return Response.json({ texts: texts.map((t) => t.toUpperCase()) })
  },
})
afterAll(() => translator.stop(true))

const files = (adapter: string, hook: string): Record<string, string> => ({
  'package.json': '{"name":"live-pages","type":"module","private":true}',
  'tsconfig.json': JSON.stringify({ extends: join(root, 'tsconfig.json'), include: ['src'] }),
  'fyrqo.config.ts': `import { ${adapter}Adapter } from 'fyrqo/adapters/${adapter}'
export default {
  adapter: ${adapter}Adapter(),
  ${adapter === 'cloudflare' ? "data: { kv: { driver: 'cloudflare-kv', binding: 'KV' } }," : ''}
  i18n: { source: 'en', locales: ['en', 'de'] },
}
`,
  'wrangler.jsonc': JSON.stringify({
    name: 'live-pages',
    vars: { MOZILLA_URL: translator.url.href, MOZILLA_KEY: key },
    kv_namespaces: [{ binding: 'KV', id: 'local' }],
  }),
  ...(hook === 'handle'
    ? {
        'src/hooks.ts': `import { livePages, mozilla } from 'fyrqo/i18n'
export const handle = livePages({ translator: mozilla(), pages: ['/news/[slug]'], from: 'en' })
`,
      }
    : {
        'src/routes/news/+layout.tsx': `import { livePages, mozilla } from 'fyrqo/i18n'
import type { LayoutProps } from 'fyrqo'
export const after = [livePages({ translator: mozilla(), from: 'en' })]
export default ({ children }: LayoutProps<'/news'>) => children
`,
      }),
  'src/routes/+page.tsx': 'export default () => <h1>News</h1>\n',
  'src/routes/news/[slug]/+page.tsx': `import type { PageProps, RequestContext } from 'fyrqo'
export const loader = async ({ kv, params }: RequestContext<'/news/[slug]'>) =>
  (await kv.get<string>('post:' + params.slug)) ?? 'Nothing yet'
export default ({ data }: PageProps<'/news/[slug]'>) => (
  <article><h1>{data}</h1><p>Read <a href="/">all the news</a> here. <code>bun dev</code></p></article>
)
`,
  'src/routes/write/[slug]/+server.ts': `import type { RequestContext } from 'fyrqo'
export const POST = async ({ kv, params, request }: RequestContext<'/write/[slug]'>) => {
  await kv.set('post:' + params.slug, await request.text())
  return new Response('ok')
}
`,
})

describe.each([
  ['bun', 'handle'],
  ['bun', 'after'],
  ['cloudflare', 'handle'],
  ['cloudflare', 'after'],
])('on %s, as `%s`', (target, hook) => {
  const port = freePort()
  const origin = `http://127.0.0.1:${port}`
  let server: ReturnType<typeof Bun.spawn> | undefined

  beforeAll(async () => {
    ensureTools()
    const app = join(tools, `live-pages-${target}-${hook}`)
    rmSync(app, { recursive: true, force: true })
    for (const [name, text] of Object.entries(files(target, hook))) {
      mkdirSync(dirname(join(app, name)), { recursive: true })
      writeFileSync(join(app, name), text)
    }
    mkdirSync(join(app, 'node_modules'))
    symlinkSync(join(root, 'packages', 'fyrqo'), join(app, 'node_modules', 'fyrqo'), 'dir')
    const build = Bun.spawnSync(
      [process.execPath, join(root, 'packages/fyrqo/bin/fyrqo.ts'), 'build'],
      { cwd: app, stdout: 'pipe', stderr: 'pipe' },
    )
    if (build.exitCode) throw new Error(build.stdout.toString() + build.stderr.toString())
    const dist = join(app, 'dist')
    server = Bun.spawn(
      target === 'bun' ? [process.execPath, join(dist, 'index.js')] : wranglerDev(dist, port),
      {
        cwd: app,
        env: {
          ...process.env,
          CI: '1',
          WRANGLER_SEND_METRICS: 'false',
          PORT: String(port),
          FYRQO_WORKERS: '1',
          MOZILLA_URL: translator.url.href,
          MOZILLA_KEY: key,
        },
        stdout: 'ignore',
        stderr: 'inherit',
      },
    )
    for (let i = 0; i < 300; i++) {
      if (
        await fetch(origin).then(
          (r) => r.ok,
          () => false,
        )
      )
        return
      await Bun.sleep(100)
    }
    throw new Error(`The ${target} build did not start`)
  }, 120_000)
  afterAll(async () => {
    server?.kill()
    await server?.exited
  })

  const write = (text: string) =>
    fetch(`${origin}/write/a`, { method: 'POST', body: text, headers: { origin } })
  const read = async (path: string) => {
    const response = await fetch(origin + path)
    return { html: await response.text(), robots: response.headers.get('x-robots-tag') }
  }
  /** The page once it holds `text`. */
  const until = async (path: string, text: string) => {
    for (let i = 0; i < 100; i++) {
      const page = await read(path)
      if (page.html.includes(text)) return page
      await Bun.sleep(50)
    }
    throw new Error(`${path} never showed ${text}`)
  }

  test('a new text is there at once, and translated for the next visitor', async () => {
    asked.length = 0
    expect((await write('Fresh bread')).status).toBe(200)
    const first = await read('/de/news/a')
    expect(first.html).toContain('<h1>Fresh bread</h1>')
    expect(first.html).toContain('<html lang="en"')
    const next = await until('/de/news/a', '<h1>FRESH BREAD</h1>')
    expect(next.html).toContain('<html lang="de"')
    expect(next.html).toMatch(
      /<p>READ <a href="\/de">ALL THE NEWS<\/a> HERE. <code>bun dev<\/code><\/p>/,
    )
    expect(next.robots).toBe('noindex')
    // The text of a reader of English is nobody's work.
    expect((await read('/news/a')).html).toContain('<h1>Fresh bread</h1>')
    expect(new Set(asked.map((a) => `${a.key} ${a.to}`))).toEqual(new Set([`Bearer ${key} de`]))
    expect(asked.flatMap((a) => a.texts)).toEqual(['Fresh bread', 'Read <0>all the news</0> here.'])
  }, 30_000)

  test('after an edit only the new text goes to the translator', async () => {
    asked.length = 0
    await write('Old bread')
    const edited = await until('/de/news/a', 'Old bread')
    expect(edited.html).toContain('ALL THE NEWS')
    await until('/de/news/a', '<h1>OLD BREAD</h1>')
    expect(asked.flatMap((a) => a.texts)).toEqual(['Old bread'])
  }, 30_000)
})
