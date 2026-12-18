import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import {
  type CssPlan,
  cssConflicts,
  cssOrder,
  planCss,
  selectors,
} from '../../src/cli/css-split.ts'
import { LoadingReport } from '../../src/cli/loading-report.ts'
import { scriptHash } from '../../src/config/headers.ts'
import type { ClientManifest } from '../../src/server/index.ts'
import type { Css } from '../../src/spec/types.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** A page that imports `css` (paths from `src/routes/<dir>`) and renders `<h1>{title}</h1>`. */
const page = (title: string, ...css: string[]): string =>
  `${css.map((c) => `import '${c}'\n`).join('')}export const prerender = true
export default function Page() {
  return <h1>${title}</h1>
}
`
/** A rule long enough that a sheet holding it is linked, not inlined (`inlineCssLimit: 200` below). */
const long = (selector: string): string =>
  `${selector} { padding: 1px; margin: 2px; color: red; }\n`.repeat(6)

/** Four pages: CSS for all of them (layout), most (`common.css`), two (`card.css`) and one each. */
const FILES = (css: string): Record<string, string> => ({
  'fyrqo.config.ts': `export default { inlineCssLimit: 200, css: ${css} }\n`,
  'src/app.css': long('body'),
  'src/routes/+layout.tsx': `import './layout.css'
export default function Layout(props: { children: unknown }) {
  return <main>{props.children}</main>
}
`,
  'src/routes/layout.css': '.layout { display: grid; }\n',
  'src/components/common.css': '.common { gap: 1rem; }\n',
  'src/components/Card.css': '.card { border: 1px solid; }\n',
  'src/components/Card.tsx': `import './Card.css'
export function Card() {
  return <div class="card" />
}
`,
  'src/routes/+page.tsx': page('Home', '../components/common.css', './home.css'),
  'src/routes/home.css': '.home { color: blue; }\n',
  'src/routes/docs/+page.tsx': page('Docs', '../../components/common.css', './docs.css'),
  'src/routes/docs/docs.css': long('.docs'),
  'src/routes/about/+page.tsx': `import '../../components/common.css'
import { Card } from '../../components/Card.tsx'
export const prerender = true
export default function About() {
  return <Card />
}
`,
  'src/routes/contact/+page.tsx': `import { Card } from '../../components/Card.tsx'
export const prerender = true
export default function Contact() {
  return <Card />
}
`,
})

const manifestOf = (clientDir: string): ClientManifest =>
  JSON.parse(readFileSync(join(clientDir, '..', 'server', 'manifest.json'), 'utf8'))
/** A sheet's text, inlined or linked. */
const textOf = (clientDir: string, css: Css | undefined): string =>
  !css ? '' : 'inline' in css ? css.inline : readFileSync(join(clientDir, css.href), 'utf8')

describe('css.split (RFC 0009)', () => {
  test('report measures the actual shared and route sheets once per matching layout', async () => {
    const root = create({
      'fyrqo.config.ts': 'export default { css: { split: true, shared: 1 }, inlineCssLimit: 60 }',
      'src/app.css': 'body { margin: 0 }',
      'src/routes/+page.tsx': page('Home'),
      'src/routes/(members)/+layout.tsx':
        "import './members.css'; export default function Layout({ children }) { return <section>{children}</section> }",
      'src/routes/(members)/members.css': long('.members'),
      'src/routes/(members)/account/+page.tsx': page('Account'),
      'src/routes/(members)/tasks/+page.tsx': page('Tasks'),
      'src/routes/(members)/history/+page.tsx': page('History', './history.css'),
      'src/routes/(members)/history/history.css': '.history { color: green }',
      'src/routes/staff/+page.tsx': page('Staff', './staff.css'),
      'src/routes/staff/staff.css': '.staff { color: blue }',
    })
    const loading = new LoadingReport()
    const { clientDir } = await build(await loadConfig(root, 'production'), { env: {}, loading })
    const { css, routeCss } = manifestOf(clientDir)
    const account = routeCss?.['/account']?.css
    const history = textOf(clientDir, routeCss?.['/history']?.css)
    expect(textOf(clientDir, css)).not.toContain('.members')
    expect(routeCss?.['/']).toBeUndefined()
    expect(textOf(clientDir, account)).toContain('.members')
    expect(routeCss?.['/tasks']?.css).toEqual(account)
    expect(history).toMatch(/\.members\{.*\.history\{/s)
    expect(history).not.toContain('.staff')
    const bytes = (sheet?: Css) => brotliCompressSync(textOf(clientDir, sheet)).byteLength
    expect(loading.css?.brotli).toEqual({
      shared: bytes(css),
      routes: {
        '/account': bytes(account),
        '/tasks': bytes(account),
        '/history': bytes(routeCss?.['/history']?.css),
        '/staff': bytes(routeCss?.['/staff']?.css),
      },
    })
  })

  test('off (the default): one stylesheet for every page, as before', async () => {
    const root = create(FILES('{}'))
    const loading = new LoadingReport()
    const result = await build(await loadConfig(root, 'production'), { env: {}, loading })
    const manifest = manifestOf(result.clientDir)
    expect(loading.css?.brotli).toEqual({
      shared: brotliCompressSync(textOf(result.clientDir, manifest.css)).byteLength,
      routes: {},
    })
    expect(manifest.routeCss).toBeUndefined()
    const text = textOf(result.clientDir, manifest.css)
    for (const c of ['body', '.layout', '.common', '.card', '.home', '.docs'])
      expect(text).toContain(`${c}{`)
  })

  test('on: a shared sheet, and each route its own, inlined or linked by its size', async () => {
    const root = create(FILES('{ split: true }'))
    const result = await buildApp(root)
    const manifest = manifestOf(result.clientDir)
    const routes = manifest.routeCss ?? {}
    // Shared: app.css, the root layout's and what 3 of the 4 routes import (more than half), once, linked.
    expect(manifest.css && 'href' in manifest.css).toBe(true)
    const shared = textOf(result.clientDir, manifest.css)
    for (const c of ['body', '.layout', '.common']) expect(shared).toContain(`${c}{`)
    for (const c of ['.card', '.home', '.docs']) expect(shared).not.toContain(`${c}{`)
    expect(shared.split('.common{').length).toBe(2)
    // A small sheet is inlined, a large one linked: the rule applies to each sheet.
    expect(routes['/']?.css).toEqual({ inline: '.home{color:blue}' })
    const docs = routes['/docs']?.css
    expect(docs && 'href' in docs && /^\/_fyrqo\/styles-\w+\.css$/.test(docs.href)).toBe(true)
    expect(textOf(result.clientDir, docs)).not.toContain('.common{')
    // Two routes with the same CSS (half of them: not shared) share one sheet.
    expect(routes['/about']?.css).toEqual({ inline: '.card{border:1px solid}' })
    expect(routes['/contact']).toEqual(routes['/about'])

    // The page links the shared sheet, then its own.
    const server: { default: { fetch(request: Request): Promise<Response> } } = await import(
      result.serverEntry
    )
    const html = await (await server.default.fetch(new Request('http://localhost/docs'))).text()
    const href = docs && 'href' in docs ? docs.href : ''
    const sharedHref = manifest.css && 'href' in manifest.css ? manifest.css.href : ''
    expect(html.indexOf(`href="${sharedHref}"`)).toBeGreaterThan(0)
    expect(html.indexOf(`href="${href}"`)).toBeGreaterThan(html.indexOf(`href="${sharedHref}"`))
    const home = await (await server.default.fetch(new Request('http://localhost/'))).text()
    expect(home).toContain('<style>.home{color:blue}</style>')
    expect(home).not.toContain(href)
  })

  test('a policy allowing own styles hashes framework CSS and links per-route sheets', async () => {
    const root = create({
      ...FILES('{ split: true }'),
      'fyrqo.config.ts': `export default {
        app: { navigation: 'client', head: '<style>.untrusted{color:red}</style>' },
        css: { split: true },
        security: { csp: { 'style-src': ["'self'"], 'style-src-attr': ["'unsafe-inline'"] } },
      }`,
    })
    const result = await buildApp(root)
    const server: { default: { fetch(request: Request): Promise<Response> } } = await import(
      result.serverEntry
    )
    for (const page of ['/', '/about', '/docs']) {
      const response = await server.default.fetch(new Request(`http://localhost${page}`))
      const policy = response.headers.get('content-security-policy') ?? ''
      const directive = policy.split('; ').find((s) => s.startsWith('style-src ')) ?? ''
      expect(directive).not.toContain("'unsafe-inline'")
      expect(policy).toContain("style-src-attr 'unsafe-inline'")
      expect(policy).not.toContain(await scriptHash('.untrusted{color:red}'))
      const html = await response.text()
      const styles = [...html.matchAll(/<style>([^<]+)<\/style>/g)].map((m) => m[1] ?? '')
      const layout = styles.find((s) => s.includes('fyrqo-outlet{display:contents}')) ?? ''
      expect(layout.length).toBeGreaterThan(0)
      expect(directive).toContain(await scriptHash(layout))
      expect(styles).toEqual([layout, '.untrusted{color:red}'])
      const own = manifestOf(result.clientDir).routeCss?.[page]?.css
      expect(own && 'href' in own && html.includes(own.href)).toBe(true)
    }
  })

  test('a static client router needs just one inline style hash across every page', async () => {
    const source = join(import.meta.dir, '../../src/adapters/static/index.ts')
    const root = create({
      ...FILES('{ split: true }'),
      'fyrqo.config.ts': `import { staticAdapter } from ${JSON.stringify(source)}
        export default { adapter: staticAdapter(), navigation: { mode: 'client' }, css: { split: true },
          security: { csp: { 'style-src': ["'self'"] } } }`,
    })
    const result = await buildApp(root)
    const policy = result.headers.find((r) => r.set?.['Content-Security-Policy'])?.set?.[
      'Content-Security-Policy'
    ]
    const directive = policy?.split('; ').find((s) => s.startsWith('style-src '))
    expect(directive?.match(/sha256-/g)).toHaveLength(1)
  })

  test('`css.shared` moves the line: 0 shares every file, 1 only what every page has', async () => {
    const all = manifestOf((await buildApp(create(FILES('{ split: true, shared: 0 }')))).clientDir)
    expect(all.routeCss).toBeUndefined()
    const few = await buildApp(create(FILES('{ split: true, shared: 1 }')))
    const manifest = manifestOf(few.clientDir)
    expect(textOf(few.clientDir, manifest.css)).not.toContain('.common{')
    expect(textOf(few.clientDir, manifest.routeCss?.['/about']?.css)).toBe(
      '.common{gap:1rem}.card{border:1px solid}',
    )
  })

  test('a selector two files style in another order than one sheet had them is a warning', async () => {
    const files = FILES('{ split: true }')
    // `/docs` imports home.css after docs.css; the one sheet had home.css first (the home page came first).
    files['src/routes/docs/+page.tsx'] = page('Docs', './docs.css', '../home.css')
    files['src/routes/docs/docs.css'] = `${long('.docs')}.home { color: green; }\n`
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildApp(create(files))
      const said = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('css.split'))
      expect(said).toHaveLength(1)
      expect(said[0]).toContain('`.home`')
      expect(said[0]).toContain('/docs')
      warn.mockClear()
      files['fyrqo.config.ts'] =
        'export default { inlineCssLimit: 200, css: { split: true, warnConflicts: false } }\n'
      await buildApp(create(files))
      expect(warn.mock.calls.some((c) => String(c[0]).includes('css.split'))).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('CSS order', () => {
  /**
   * Two routes; `b` imports a component (whose CSS the bundler meets only after it has loaded the component) before
   * its own CSS, so the order the bundler loads the files in is not the order they are imported in.
   */
  const ORDERED = (css: string): Record<string, string> => ({
    'fyrqo.config.ts': `export default { inlineCssLimit: 0, css: ${css} }\n`,
    'src/app.css': '.app { order: 1; }\n',
    'src/routes/+layout.tsx': `import './layout.css'
export default function Layout(props: { children: unknown }) {
  return <main>{props.children}</main>
}
`,
    'src/routes/layout.css': '.layout { order: 2; }\n',
    'src/routes/b/+page.tsx': `import { Panel } from '../../components/Panel.tsx'
import './b.css'
export default function B() {
  return <Panel />
}
`,
    'src/routes/b/b.css': '.x { color: blue; }\n',
    'src/components/Panel.tsx': `import './panel.css'
export function Panel() {
  return <div class="x" />
}
`,
    'src/components/panel.css': '.x { color: green; }\n',
    'src/routes/a/+page.tsx': page('A', './a.css'),
    'src/routes/a/a.css': '.x { color: red; }\n',
  })

  test('rules come in import order, the same on every build: app.css, the root layout, then routes by id', async () => {
    const sheets: string[] = []
    for (let i = 0; i < 3; i++) {
      const result = await buildApp(create(ORDERED('{}')))
      sheets.push(textOf(result.clientDir, manifestOf(result.clientDir).css))
    }
    // `a` before `b`; in `b`, its component's CSS before its own: `b`'s blue wins, as `b`'s imports read.
    expect(sheets[0]).toBe(
      '.app{order:1}.layout{order:2}.x{color:red}.x{color:green}.x{color:blue}',
    )
    expect(new Set(sheets).size).toBe(1)
  })

  test("with css.split, each route's sheet in its import order too", async () => {
    const result = await buildApp(create(ORDERED('{ split: true, shared: 1 }')))
    const manifest = manifestOf(result.clientDir)
    expect(textOf(result.clientDir, manifest.css)).toBe('.app{order:1}.layout{order:2}')
    expect(textOf(result.clientDir, manifest.routeCss?.['/b']?.css)).toBe(
      '.x{color:green}.x{color:blue}',
    )
  })
})

describe('the client router', () => {
  /** The router chunk of a build of an app with client navigation and `css`. */
  const router = async (css: string): Promise<string> => {
    const result = await buildApp(
      create({
        'fyrqo.config.ts': `export default { app: { navigation: 'client' }, css: ${css} }\n`,
        'src/app.css': 'body { margin: 0; }\n',
        'src/routes/+page.tsx': page('Home'),
      }),
    )
    const url = manifestOf(result.clientDir).router ?? ''
    return readFileSync(join(result.clientDir, url), 'utf8')
  }

  test('ships the code for pages with their own stylesheets only with css.split', async () => {
    expect(await router('{}')).not.toContain('not all')
    expect(await router('{ split: true }')).toContain('not all')
  })
})

describe('css.transpile and css.minify', () => {
  const MODERN = {
    'src/app.css':
      '.card {\n  color: #111;\n  color: light-dark(#111, #eee);\n  /* kept unminified */\n  & :is(h2, h3) {\n    margin: 0;\n  }\n}\n@media (width >= 640px) {.card { padding: 4px; }}\n',
    'src/routes/+page.tsx': page('Home'),
  }
  const sheetOf = async (config: string): Promise<string> => {
    const result = await buildApp(
      create({ ...MODERN, 'fyrqo.config.ts': `export default { css: ${config} }\n` }),
    )
    return textOf(result.clientDir, manifestOf(result.clientDir).css)
  }

  test('by default the CSS is served as written, minified', async () => {
    expect(await sheetOf('{}')).toBe(
      '.card{color:#111;color:light-dark(#111,#eee);& :is(h2,h3){margin:0}}@media (width >= 640px){.card{padding:4px}}',
    )
  })

  test('`transpile: true` keeps the legacy browser targets when Bun changes its defaults', async () => {
    const text = await sheetOf('{ transpile: true }')
    expect(text).toContain('@media (min-width:640px)')
    expect(text).toContain('.card :is(h2,h3){margin:0}')
    expect(text).not.toContain('& :is(')
    // Both bundlers must preserve the fallback. Bun 1.4 rewrites light-dark(), 1.5 keeps it.
    expect(text).toMatch(
      /color:#111;color:(?:light-dark\(#111,#eee\)|var\(--buncss-light,#111\)var\(--buncss-dark,#eee\))/,
    )
  })

  test('`minify: false` keeps comments and whitespace', async () => {
    expect(await sheetOf('{ minify: false }')).toContain(
      '#eee);\n  /* kept unminified */\n  & :is(',
    )
  })
})

describe('the plan', () => {
  // Modules by path, each with its imports: two pages under a root layout.
  const graph = new Map<string, string[]>([
    ['/r/+layout.tsx', ['/r/layout.css']],
    ['/r/a/+page.tsx', ['/c/Button.tsx', '/r/a/a.css']],
    ['/r/b/+page.tsx', ['/r/b/b.css', '/c/Button.tsx']],
    ['/c/Button.tsx', ['/c/button.css']],
  ])
  const sources = {
    routes: [
      { pattern: '/a', files: ['/r/+layout.tsx', '/r/a/+page.tsx'] },
      { pattern: '/b', files: ['/r/+layout.tsx', '/r/b/+page.tsx'] },
    ],
    everywhere: ['/r/+layout.tsx'],
    root: ['/r/+layout.tsx'],
  }
  const order = ['/app.css', '/r/layout.css', '/c/button.css', '/r/a/a.css', '/r/b/b.css']

  test("each route's own files in the order its modules import them", () => {
    const plan = planCss(graph, sources, ['/app.css'], order, 1)
    expect(plan.shared).toEqual(['/app.css', '/r/layout.css'])
    expect(plan.routes).toEqual(
      new Map([
        ['/a', ['/c/button.css', '/r/a/a.css']],
        ['/b', ['/r/b/b.css', '/c/button.css']],
      ]),
    )
    expect(planCss(graph, sources, ['/app.css'], order, 0.5).shared).toContain('/c/button.css')
    // The order one sheet has them in comes from the graph, the same on every build; what no route reaches (CSS a
    // hook imports) comes last, by path.
    expect(cssOrder(graph, sources, ['/app.css'], ['/z.css', '/r/b/b.css', '/y.css'])).toEqual([
      ...order,
      '/y.css',
      '/z.css',
    ])
  })

  test('conflicts: only files whose order flipped and that style a selector in common', () => {
    const plan: CssPlan = planCss(graph, sources, ['/app.css'], order, 1)
    const rules: Record<string, string> = {
      '/c/button.css': '.btn{color:red}',
      '/r/b/b.css': '@media (width>1px){.btn,.b{color:blue}}',
      '/r/a/a.css': '.btn{color:green}',
    }
    const found = cssConflicts(plan, (f) => selectors(rules[f] ?? ''))
    expect(found).toEqual([
      { files: ['/c/button.css', '/r/b/b.css'], selector: '.btn', routes: ['/b'] },
    ])
  })

  test('conflicts compare selectors inside their enclosing CSS scopes', () => {
    const plan: CssPlan = {
      shared: ['/shared.css'],
      routes: new Map([['/', ['/own.css']]]),
      order: ['/own.css', '/shared.css'],
    }
    const check = (scope: string) =>
      cssConflicts(plan, (file) =>
        selectors(
          file === '/own.css'
            ? '@scope (.panel) to (.slot){@media (width>1px){.art,.icon{color:blue}}}'
            : `@scope ${scope}{.art{color:red}}`,
        ),
      )
    expect(check('(.dialog) to (.slot)')).toEqual([])
    expect(check('(.panel) to (.body)')).toEqual([])
    expect(check('(.panel) to (.slot)')).toHaveLength(1)
    expect([...selectors('@scope (.a){@scope (.b){.x{}}.x{}}.x{}')]).toHaveLength(3)
  })

  test('selectors: style rules, in conditional at-rules, not nested rules or keyframe steps', () => {
    expect([
      ...selectors(
        '.a,.b:is(.c,.d){x:1;&:hover{y:2}}@media (w){.e{z:3}}@keyframes k{from{o:0}to{o:1}}@font-face{f:1}a[x="{"]{q:1}',
      ),
    ]).toEqual(['.a', '.b:is(.c,.d)', '.e', 'a[x="{"]'])
  })
})
