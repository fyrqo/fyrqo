import { afterAll, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { prerenderPages } from '../../src/cli/prerender.ts'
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

/** The script elements of `html` that are code: every one whose type is not a data block. */
function scripts(html: string): string[] {
  const found: string[] = []
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
    const type = /\btype="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? ''
    if (!(type in DATA_BLOCKS)) found.push(m[0])
  }
  return found
}

const CONFIG = `export default {
  app: { isr: { serveStale: true } },
  i18n: { source: 'en', locales: ['en', 'es'], site: 'https://acme.test' },
  security: { csp: true },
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
  ).toEqual(['<script type="module">', '<script>'])
})

test('server-side features send no JavaScript: pages without islands have no script that is code', async () => {
  const root = create({
    'fyrqo.config.ts': CONFIG,
    'src/routes/+layout.tsx': LAYOUT,
    // Prerendered, in both locales.
    'src/routes/+page.tsx':
      "export const prerender = true\nexport const head = { title: 'Home', description: 'The home page' }\nexport default function Home() {\n  return <h1>Home</h1>\n}\n",
    // Rendered by the server, with data, cached (ISR).
    'src/routes/news/+page.tsx':
      "export const revalidate = 60\nexport function loader() {\n  return { items: ['a', 'b'] }\n}\nexport default function News(props: { data: { items: string[] } }) {\n  return <ul>{props.data.items.map((i) => <li>{i}</li>)}</ul>\n}\n",
    // A form: posts work without JavaScript.
    'src/routes/contact/+page.tsx':
      'export async function action() {\n  return { sent: true }\n}\nexport default function Contact() {\n  return <form method="post"><input name="email" /><button>Send</button></form>\n}\n',
    'src/routes/api/ping/+server.ts':
      "import { json } from 'fyrqo/server'\nexport function GET() {\n  return json({ ok: true })\n}\n",
  })
  const result = await buildApp(root)
  await prerenderPages(result.serverEntry, result.clientDir, () => {})

  // No island, so no island code was built.
  const built = readdirSync(result.clientDir, { recursive: true, encoding: 'utf8' })
  expect(built.filter((f) => f.endsWith('.js'))).toEqual([])

  const pages: Record<string, string> = {}
  for (const file of built.filter((f) => f.endsWith('.html')))
    pages[file] = readFileSync(join(result.clientDir, file), 'utf8')
  expect(Object.keys(pages).sort()).toEqual(['es.html', 'index.html'])

  const server: { default: { fetch(request: Request): Promise<Response> } } = await import(
    result.serverEntry
  )
  for (const path of ['/news', '/es/news', '/contact', '/missing']) {
    const res = await server.default.fetch(
      new Request(`http://localhost${path}`, {
        headers: { accept: 'text/html', 'accept-language': 'en' },
      }),
    )
    pages[path] = await res.text()
  }
  expect(pages['/news']).toContain('<li>a</li>')
  for (const [page, html] of Object.entries(pages))
    expect({ page, scripts: scripts(html) }).toEqual({ page, scripts: [] })
}, 90_000)
