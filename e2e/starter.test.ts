/**
 * End-to-end: an app as `bun create fyrqo` makes it, built for production by its own command and opened in a real
 * browser. The strict security headers every starter has must let its extras work: an element of the design system in
 * an island (the guide's own example), and the service worker of `pwa`.
 */
import { afterAll, expect, test } from 'bun:test'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { freePort } from '../scripts/local-server.ts'

const repo = join(import.meta.dir, '..')
const work = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-starter-e2e-')))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const run = (cwd: string, ...cmd: string[]) => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })
  return { code: r.exitCode, out: `${r.stdout.toString()}${r.stderr.toString()}` }
}

/**
 * Stands in for the packages a starter installs. Its element is made as Lit makes one: a policy named `lit-html` when
 * the module loads, and one of the design system's own.
 */
const ELEMENTS = {
  'package.json': JSON.stringify({
    name: '@prismora/elements',
    type: 'module',
    exports: { './button': './button.js', './css/theme.css': './theme.css' },
  }),
  'theme.css': ':root { --pm-color-fg: #111 }',
  'button.js': `const make = (name) => globalThis.trustedTypes?.createPolicy(name, { createHTML: (s) => s })
const lit = make('lit-html')
make('prismora')
// The server imports the island's module too.
if (globalThis.customElements) {
  const template = document.createElement('template')
  const html = '<button part="base"><slot></slot></button>'
  template.innerHTML = lit ? lit.createHTML(html) : html
  customElements.define('pm-button', class extends HTMLElement {
    constructor() {
      super()
      this.attachShadow({ mode: 'open' }).append(template.content.cloneNode(true))
    }
  })
}
`,
}

/** The island of the styling guide, as written there. */
function guideIsland(): string {
  const guide = readFileSync(join(repo, 'docs/guide/styling.md'), 'utf8')
  const code = /```tsx\n('use island'\n[\s\S]*?)```/.exec(guide)?.[1]
  if (!code) throw new Error('The styling guide has no island with an element')
  return code
}

test('a starter with `prismora` and `pwa`: its element counts, and it opens offline', async () => {
  const app = join(work, 'app')
  const create = join(repo, 'packages/create-fyrqo/src/index.ts')
  const flags = ['--yes', '--no-install', '--no-git', '--kind', 'app', '--with', 'prismora,pwa']
  expect(run(work, 'bun', create, 'app', ...flags).code).toBe(0)
  const modules = join(app, 'node_modules')
  for (const [file, text] of Object.entries(ELEMENTS)) {
    const path = join(modules, '@prismora/elements', file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  mkdirSync(join(modules, '@resvg'))
  symlinkSync(join(repo, 'packages/fyrqo'), join(modules, 'fyrqo'), 'dir')
  symlinkSync(
    join(repo, 'packages/fyrqo/node_modules/@resvg/resvg-wasm'),
    join(modules, '@resvg/resvg-wasm'),
    'dir',
  )
  writeFileSync(join(app, 'src/components/Counter.tsx'), guideIsland())
  const page = join(app, 'src/routes/+page.tsx')
  writeFileSync(page, readFileSync(page, 'utf8').replace('<Counter />', '<Counter client:load />'))

  const built = run(app, 'bun', join(modules, 'fyrqo/bin/fyrqo.ts'), 'build')
  expect(built.code, built.out).toBe(0)
  expect(built.out).not.toContain('Trusted Types')
  const port = freePort()
  const origin = `http://localhost:${port}`
  const server = Bun.spawn(['bun', join(app, 'dist/index.js')], {
    env: { ...process.env, PORT: String(port), FYRQO_WORKERS: '1' },
    stdout: 'ignore',
  })
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
  try {
    for (let i = 0; i < 100 && !(await fetch(origin).catch(() => null)); i++) await Bun.sleep(100)
    const context = await browser.newContext()
    const tab = await context.newPage()
    const problems: string[] = []
    tab.on('pageerror', (e) => problems.push(e.message))
    tab.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text())
    })
    const response = await tab.goto(origin)
    expect(response?.headers()['content-security-policy']).toContain(
      "require-trusted-types-for 'script'",
    )
    await tab.waitForSelector('pm-button:defined', { timeout: 10_000 })
    for (const count of [1, 2, 3]) {
      await tab.click('pm-button')
      await tab.waitForSelector(`pm-button:text-is("Count ${count}")`, { timeout: 5_000 })
    }
    // The icon comes with the option: without one, a browser does not offer to install the app.
    const manifest = await (await fetch(`${origin}/manifest.webmanifest`)).json()
    expect(manifest.icons.length).toBeGreaterThan(0)
    await tab.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await context.setOffline(true)
    await tab.reload()
    expect(await tab.textContent('h1')).toBe('Welcome to Fyrqo')
    await tab.waitForSelector('pm-button:defined', { timeout: 10_000 })
    expect(problems).toEqual([])
  } finally {
    await browser.close()
    server.kill()
  }
}, 120_000)
