import { afterAll, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { generatePreviews } from '../../src/cli/og.ts'
import { prerenderPages } from '../../src/cli/prerender.ts'
import { SWAP_SCRIPT } from '../../src/server/runtime.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/**
 * RFC 0020 §2: a page sends JavaScript only for a feature that needs it. Script elements that are data, not code,
 * are allowed by their type. A feature that adds a script to these pages fails here until it is listed, with its
 * reason.
 */
const DATA_BLOCKS: Record<string, string> = {
  'application/json': 'Data for the page (loader state).',
  'application/ld+json': 'Structured data for search engines.',
  speculationrules: 'Prefetch hints the browser reads: rules, not code.',
}

/**
 * The scripts that are code on a page without islands: each with the feature that sends it, why it has to, the
 * pages it is on and its size. The test compares whole elements, so a script that changes, grows, appears on
 * another page or stops being sent fails until this list says so. A script that is not here is a finding: it
 * goes to `FINDINGS`, where a test keeps it open, not here.
 */
const EXCEPTIONS: { script: string; bytes: number; pages: string[]; reason: string }[] = [
  {
    script: SWAP_SCRIPT,
    bytes: 280,
    pages: ['/report', '/es/report'],
    reason:
      'Streaming (`<Suspense>`, `defer`): a region that finishes after the first bytes arrives later in the same response, and HTML alone cannot move it into the place of its fallback. This element does that, once per streamed page; a page that waits for nothing does not get it.',
  },
]

/**
 * Findings: scripts these pages send although nothing on them needs it. They are not allowed. They are written
 * down so the check of every other script stays exact, and the last test of this file fails as soon as one is
 * fixed, which is when its entry goes.
 */
const FINDINGS: { script: (loader: string) => string; pages: string[]; finding: string }[] = [
  {
    script: (loader) => `<script type="module" async>${loader}</script>`,
    pages: ['/report', '/es/report'],
    finding:
      'A streamed page gets the island loader whether or not it has an island, on both runtimes (`streamResponse` in src/server/handler.ts, `loader_script(…, true)` in crates/fyrqo/src/app.rs): an island may be in a region that has not arrived when the shell is sent. This app has no island at all, so the loader has nothing to load.',
  },
]

/** The script elements of `html` that are code, whole: every one whose type is not a data block. */
function scripts(html: string): string[] {
  const found: string[] = []
  for (const m of html.matchAll(/<script\b([^>]*)>[\s\S]*?<\/script\b[^>]*>/gi)) {
    const type = /\btype="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? ''
    if (!(type in DATA_BLOCKS)) found.push(m[0])
  }
  return found
}

const CONFIG = `export default {
  app: { isr: { serveStale: true } },
  i18n: { source: 'en', locales: ['en', 'es'], site: 'https://acme.test' },
  security: { csp: true },
  og: true,
  api: { openapi: { enabled: true } },
}
`
const LAYOUT = `import type { Children } from 'fyrqo'
export default function Layout(props: { children: Children }) {
  return (
    <main>
      <nav><a href="/">Home</a> <a href="/news">News</a></nav>
      {props.children}
    </main>
  )
}
`

test('the check tells code from data', () => {
  expect(
    scripts(
      '<script type="application/json" id="fyrqo-state">{}</script><script type="module">x</script><script>y</script>',
    ),
  ).toEqual(['<script type="module">x</script>', '<script>y</script>'])
})

test('every exception says why, and its size is the size of what is sent', () => {
  for (const e of EXCEPTIONS) {
    expect(e.reason.length).toBeGreaterThan(40)
    expect({ script: e.script, bytes: new TextEncoder().encode(e.script).length }).toEqual({
      script: e.script,
      bytes: e.bytes,
    })
  }
})

/** The app, built and prerendered as `fyrqo build` does, and its pages: the files, and what the server answers. */
async function app(): Promise<{
  clientDir: string
  pages: Record<string, string>
  loader: string
  openapi: unknown
}> {
  const root = create({
    'fyrqo.config.ts': CONFIG,
    'src/routes/+layout.tsx': LAYOUT,
    // Prerendered, in both locales, with a responsive image and a link preview.
    'src/routes/+page.tsx':
      "import { Image } from 'fyrqo/image'\nimport logo from '../logo.svg'\nexport const prerender = true\nexport const head = { title: 'Home', description: 'The home page' }\nexport default function Home() {\n  return (\n    <>\n      <h1>Home</h1>\n      <Image src={logo} alt=\"Acme\" />\n    </>\n  )\n}\n",
    'src/logo.svg':
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40"/></svg>\n',
    // Rendered by the server, with data, cached (ISR).
    'src/routes/news/+page.tsx':
      "export const revalidate = 60\nexport function loader() {\n  return { items: ['a', 'b'] }\n}\nexport default function News(props: { data: { items: string[] } }) {\n  return <ul>{props.data.items.map((i) => <li>{i}</li>)}</ul>\n}\n",
    // A form: posts work without JavaScript.
    'src/routes/contact/+page.tsx':
      'export async function action() {\n  return { sent: true }\n}\nexport default function Contact() {\n  return <form method="post"><input name="email" /><button>Send</button></form>\n}\n',
    // Streams: the page is sent with a fallback, and the slow part follows in the same response.
    'src/routes/report/+page.tsx':
      "import { Await, Suspense } from 'fyrqo'\nimport { defer } from 'fyrqo/server'\nexport function loader() {\n  return { total: defer(new Promise<number>((done) => setTimeout(() => done(42), 5))) }\n}\nexport default function Report(props: { data: ReturnType<typeof loader> }) {\n  return (\n    <Suspense fallback={<p>Counting</p>}>\n      <Await value={props.data.total}>{(total) => <p>Total {total}</p>}</Await>\n    </Suspense>\n  )\n}\n",
    // An endpoint the OpenAPI document describes.
    'src/routes/api/ping/+server.ts':
      "import { route, s } from 'fyrqo/openapi'\nimport { json } from 'fyrqo/server'\nexport const GET = route(\n  { summary: 'Ping', responses: { 200: s.object({ ok: s.boolean() }) } },\n  () => json({ ok: true }),\n)\n",
  })
  const result = await buildApp(root)
  const prerendered = await prerenderPages(result.serverEntry, result.clientDir, () => {})
  // Link previews, as `fyrqo build` draws them: an image and its tags for every prerendered page.
  const config = await loadConfig(root, 'production')
  if (!config.og) throw new Error('og is on in the fixture')
  await generatePreviews({
    root,
    workDir: config.workDir,
    clientDir: result.clientDir,
    paths: prerendered,
    options: config.og,
    log: () => {},
  })

  const pages: Record<string, string> = {}
  for (const file of readdirSync(result.clientDir, { recursive: true, encoding: 'utf8' }))
    if (file.endsWith('.html')) pages[file] = readFileSync(join(result.clientDir, file), 'utf8')
  const server: { default: { fetch(request: Request): Promise<Response> } } = await import(
    result.serverEntry
  )
  for (const path of ['/news', '/es/news', '/contact', '/report', '/es/report', '/missing']) {
    const res = await server.default.fetch(
      new Request(`http://localhost${path}`, {
        headers: { accept: 'text/html', 'accept-language': 'en' },
      }),
    )
    pages[path] = await res.text()
  }
  const openapi = await server.default.fetch(new Request('http://localhost/openapi.json'))
  const manifest: { loader: string } = JSON.parse(
    readFileSync(join(dirname(result.serverEntry), 'manifest.json'), 'utf8'),
  )
  return {
    clientDir: result.clientDir,
    pages,
    loader: manifest.loader,
    openapi: await openapi.json(),
  }
}

let built: ReturnType<typeof app> | undefined
/** One build for the tests below. */
const fixture = (): ReturnType<typeof app> => {
  built ??= app()
  return built
}

test('server-side features send no JavaScript: pages without islands have no script that is code', async () => {
  const { clientDir, pages, loader, openapi } = await fixture()
  // No island, so no island code was built.
  const files = readdirSync(clientDir, { recursive: true, encoding: 'utf8' })
  expect(files.filter((f) => f.endsWith('.js'))).toEqual([])
  expect(Object.keys(pages).sort()).toEqual([
    '/contact',
    '/es/news',
    '/es/report',
    '/missing',
    '/news',
    '/report',
    'es.html',
    'index.html',
  ])
  expect(pages['/news']).toContain('<li>a</li>')

  // Each feature is really on these pages: a check of pages that lack them would pass for nothing.
  expect(pages['index.html']).toMatch(/<img src="\/_fyrqo\/img\/logo\.\w+\.svg"/)
  expect(pages['index.html']).toContain(
    '<meta property="og:image" content="https://acme.test/og/index.png">',
  )
  expect(existsSync(join(clientDir, 'og', 'es.png'))).toBe(true)
  const sitemap = readFileSync(join(clientDir, 'sitemap.xml'), 'utf8')
  expect(sitemap).toContain('<loc>https://acme.test/es</loc>')
  expect(openapi).toMatchObject({
    paths: { '/api/ping': { get: { summary: 'Ping' } } },
  })
  // The streamed page arrived whole: the fallback first, then the region that replaces it.
  expect(pages['/report']).toContain('<p>Counting</p>')
  expect(pages['/report']).toContain('<p>Total 42</p>')

  // Every script that is code, on every page: the exceptions, the findings, and nothing else.
  for (const [page, html] of Object.entries(pages)) {
    const allowed = EXCEPTIONS.filter((e) => e.pages.includes(page)).map((e) => e.script)
    const open = FINDINGS.filter((f) => f.pages.includes(page)).map((f) => f.script(loader))
    expect({ page, scripts: scripts(html) }).toEqual({ page, scripts: [...allowed, ...open] })
  }
}, 90_000)

// Fails today, which is what `failing` expects: see FINDINGS. When it passes, Bun reports it, and the entries go.
test.failing('no finding is left: these pages send only the scripts that have a reason', async () => {
  const { pages } = await fixture()
  for (const [page, html] of Object.entries(pages)) {
    const allowed = EXCEPTIONS.filter((e) => e.pages.includes(page)).map((e) => e.script)
    expect({ page, scripts: scripts(html) }).toEqual({ page, scripts: allowed })
  }
}, 90_000)
