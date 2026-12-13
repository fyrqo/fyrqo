import '../dom/setup.ts'

import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { prerenderPages } from '../../src/cli/prerender.ts'
import { buildApp, buildError, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** Reads the saved prefs store, sets `data-mode`, and has text that must not end its `<script>`. */
const MODE = `import { beforePaint, root, store } from 'fyrqo/before-paint'
export default beforePaint(() => {
  const mode = store('prefs')?.mode
  root().dataset.mode = typeof mode === 'string' ? mode : 'light'
  root().dataset.note = '</script><!--'
})
`
const SECOND = `import { beforePaint, root } from 'fyrqo/before-paint'
export default beforePaint(() => {
  root().dataset.second = root().dataset.mode ?? 'none'
})
`
const config = (extra = '') =>
  `export default { app: { beforePaint: ['./src/before-paint.ts', './src/second.ts']${extra} } }\n`

/** Runs before-paint scripts as the browser does, on the test DOM with `saved` as the saved copy of `prefs`. */
function paint(scripts: readonly string[], saved: unknown): HTMLElement {
  const html = document.documentElement
  for (const name of [...html.getAttributeNames()])
    if (name.startsWith('data-')) html.removeAttribute(name)
  localStorage.setItem('fyrqo:prefs', JSON.stringify(saved))
  for (const code of scripts) new Function(code)()
  localStorage.removeItem('fyrqo:prefs')
  return html
}

/** The before-paint scripts in a page's `<head>`, in order. */
const scriptsOf = (html: string, scripts: readonly string[]) =>
  scripts.map((s) => html.indexOf(`<script>${s}</script>`))

describe('before-paint scripts (RFC 0014)', () => {
  test('each module becomes one minified script with no imports, in every page’s head, before any stylesheet', async () => {
    const root = create({
      'fyrqo.config.ts': config(),
      'src/before-paint.ts': MODE,
      'src/second.ts': SECOND,
      'src/app.css': 'body { color: red }\n',
      'src/routes/+page.tsx':
        'export const prerender = true\nexport default function Home() {\n  return <h1>Home</h1>\n}\n',
      'src/routes/live/+page.tsx': 'export default function Live() {\n  return <h1>Live</h1>\n}\n',
    })
    const result = await buildApp(root)
    const manifest: { beforePaint?: string[] } = JSON.parse(
      readFileSync(join(result.serverEntry, '..', 'manifest.json'), 'utf8'),
    )
    const scripts = manifest.beforePaint ?? []
    expect(scripts).toHaveLength(2)
    const [mode = '', second = ''] = scripts
    expect(mode).not.toContain('import')
    expect(mode).not.toContain('</script')
    expect(mode).not.toContain('<!--')
    // Only the helpers it uses: `store` brings the saved-copy reader, `root` alone almost nothing.
    expect(second.length).toBeLessThan(200)

    await prerenderPages(result.serverEntry, result.clientDir, () => {})
    const prerendered = readFileSync(join(result.clientDir, 'index.html'), 'utf8')
    const server: { default: { fetch(request: Request): Promise<Response> } } = await import(
      result.serverEntry
    )
    const live = await (await server.default.fetch(new Request('http://localhost/live'))).text()
    for (const html of [prerendered, live]) {
      const [a = -1, b = -1] = scriptsOf(html, scripts)
      expect(a).toBeGreaterThan(html.indexOf('<meta name="viewport"'))
      expect(b).toBeGreaterThan(a)
      const style = html.search(/<style|<link rel="stylesheet"/)
      if (style >= 0) expect(b).toBeLessThan(style)
    }

    // Run as the browser does, with a saved copy: the first frame has the attributes.
    const html = paint(scripts, { v: 1, f: 1, w: Date.now(), d: [{ mode: 1 }, 'dark'] })
    expect(html.dataset.mode).toBe('dark')
    expect(html.dataset.second).toBe('dark')
    expect(html.dataset.note).toBe('</script><!--')
  })

  test('persist.reflect: the build writes the script for it first, from the saved copy, with no code of the app', async () => {
    const root = create({
      'fyrqo.config.ts': "export default { app: { beforePaint: ['./src/second.ts'] } }\n",
      'src/second.ts': SECOND,
      'src/stores/prefs.ts': `import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const prefs = defineStore('prefs', () => ({ mode: signal('system'), open: signal(false) }), {
  persist: { version: 3, reflect: { mode: { attribute: 'data-mode', omit: ['system'] }, open: 'data-open' } },
})
`,
      'src/components/Toggle.tsx': `import { useStore } from 'fyrqo/store'
import { prefs } from '../stores/prefs.ts'
export function Toggle() {
  const p = useStore(prefs)
  return <button onClick={() => (p.open.value = !p.open.value)}>{p.mode.value}</button>
}
`,
      'src/routes/+page.tsx':
        "import { Toggle } from '../components/Toggle.tsx'\nexport default function Home() {\n  return <Toggle />\n}\n",
    })
    const result = await buildApp(root)
    const { beforePaint = [] }: { beforePaint?: string[] } = JSON.parse(
      readFileSync(join(result.serverEntry, '..', 'manifest.json'), 'utf8'),
    )
    expect(beforePaint).toHaveLength(2)
    const html = paint(beforePaint, {
      v: 3,
      f: 1,
      w: Date.now(),
      d: [{ mode: 1, open: 2 }, 'dark', true],
    })
    expect(html.getAttribute('data-mode')).toBe('dark')
    expect(html.getAttribute('data-open')).toBe('')
    // The app's module runs after, and sees what the reflection set.
    expect(html.dataset.second).toBe('dark')
  })

  test('persist.reflect with storage that is not synchronous fails the build', async () => {
    const root = create({
      'src/stores/prefs.ts': `import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const prefs = defineStore('prefs', () => ({ mode: signal('a') }), {
  persist: { storage: 'indexeddb', reflect: { mode: 'data-mode' } },
})
`,
      'src/routes/+page.tsx':
        "import { prefs } from '../stores/prefs.ts'\nexport default function Home() {\n  return <h1>{prefs.id}</h1>\n}\n",
    })
    expect(await buildError(root)).toBe(
      "store 'prefs': persist.reflect needs local or session storage, which can be read before the first paint",
    )
  })

  test('the build fails on a script over the limit, on import(), and names the module', async () => {
    const big = create({
      'fyrqo.config.ts': config(', beforePaintMaxBytes: 40'),
      'src/before-paint.ts': MODE,
      'src/second.ts': SECOND,
      'src/routes/+page.tsx': 'export default function Home() {\n  return <h1>Home</h1>\n}\n',
    })
    expect(await buildError(big)).toMatch(
      /^app\.beforePaint '\.\/src\/before-paint\.ts' is \d+ bytes once minified, over 40 \(`app\.beforePaintMaxBytes`\)/,
    )
    const lazy = create({
      'fyrqo.config.ts': "export default { app: { beforePaint: ['./src/lazy.ts'] } }\n",
      'src/lazy.ts': "export default () => {\n  void import('https://cdn.example/theme.js')\n}\n",
      'src/routes/+page.tsx': 'export default function Home() {\n  return <h1>Home</h1>\n}\n',
    })
    expect(await buildError(lazy)).toContain(
      "app.beforePaint './src/lazy.ts': `import()` can't load",
    )
    const missing = create({
      'fyrqo.config.ts': "export default { app: { beforePaint: ['./src/none.ts'] } }\n",
      'src/routes/+page.tsx': 'export default function Home() {\n  return <h1>Home</h1>\n}\n',
    })
    expect(await buildError(missing)).toContain("app.beforePaint './src/none.ts'")
  })

  test('a secret in a before-paint script fails the build like one in an island', async () => {
    const root = create({
      'fyrqo.config.ts': "export default { app: { beforePaint: ['./src/leak.ts'] } }\n",
      '.env': 'STRIPE_KEY=sk_live_0123456789abcdef\n',
      'src/leak.ts': "export default () => {\n  document.title = 'sk_live_0123456789abcdef'\n}\n",
      'src/routes/+page.tsx': 'export default function Home() {\n  return <h1>Home</h1>\n}\n',
    })
    expect(await buildError(root, { STRIPE_KEY: 'sk_live_0123456789abcdef' })).toContain(
      "app.beforePaint './src/leak.ts'",
    )
  })
})
