import { expect, test } from 'bun:test'
import { buildReport, reportMode } from '../../src/cli/build-report.ts'
import { positionals } from '../../src/cli/cli.ts'
import { cssReach, planCss } from '../../src/cli/css-split.ts'
import { cssCoverage, LoadingReport } from '../../src/cli/loading-report.ts'
import { checkPageBudgets } from '../../src/cli/page-budgets.ts'

test('build reports accept one mode without consuming service names', () => {
  expect(reportMode([])).toBe('routes')
  expect(reportMode(['--report=files'])).toBe('files')
  const args = ['orders', '--report', 'summary', 'search']
  expect(reportMode(args)).toBe('summary')
  expect(positionals(args)).toEqual(['orders', 'search'])
  for (const bad of [['--report'], ['--report', 'full'], ['--report=files', '--report=summary']])
    expect(() => reportMode(bad)).toThrow('--report')
})

test('counts UTF-8 bytes and distinct local references without exposing query values', () => {
  const rows: string[] = []
  const report = buildReport('routes', (line) => rows.push(line))
  const html =
    '<link rel="stylesheet" href="/app.css"><link rel=canonical href="/foo"><img src="/logo.svg?token=private"><img src="/logo.svg"><script src="https://other.invalid/a.js"></script><fyrqo-island data-c="./ui.js"></fyrqo-island>🌎'
  report.rendered('/news/?token=private', true, html)
  report.rendered('/other', true, new TextEncoder().encode('<img src="/logo.svg">'), true)
  report.rendered('/feed.json', false, 127)
  report.finish()
  expect(rows[1]).toContain(`${Buffer.byteLength(html)}      3`)
  expect(rows[2]).toMatch(/cache\s+21\s+1(?:\s+—){4}\s+HTML/)
  expect(rows[3]).toMatch(/static\s+127(?:\s+—){5}\s+API GET/)
  expect(rows[4]).toContain('distinct local assets 3')
  expect(rows.join('')).not.toContain('private')
})

test('summary omits paths, individual outputs and the asset scan', () => {
  const rows: string[] = []
  const report = buildReport('summary', (line) => rows.push(line))
  expect(report.detail).toBe(false)
  report.rendered('/secret', true, 'é')
  report.finish()
  expect(rows).toEqual(['rendered: files 1 · cache seeds 0 · 2 B'])
})

test('reports server pages and methods without running handlers or fabricating sizes', () => {
  const rows: string[] = []
  const report = buildReport('routes', (line) => rows.push(line))
  const fail = (): never => {
    throw new Error('unexpected request')
  }
  report.routes(
    [
      {
        id: '/items',
        pattern: '/items',
        layouts: [],
        page: { default: fail },
        endpoint: { GET: fail, PATCH: fail },
      },
      { id: '/cart', pattern: '/cart', layouts: [], page: { default: fail, ssr: false } },
      { id: '/built', pattern: '/built', layouts: [], page: { default: fail, prerender: true } },
    ],
    [],
    false,
  )
  expect(rows.join('\n')).toMatch(/request(?:\s+—){6}\s+SSR \+ API GET, PATCH\s+\/items/)
  expect(rows.join('\n')).toMatch(/client\s+\/cart/)
  expect(rows.join('\n')).not.toContain('/built')
})

test('all concrete paths for a translated dynamic page use the route graph, including lazy chunks', () => {
  const rows: string[] = []
  const report = buildReport('routes', (s) => rows.push(s), {
    '/items/[id]': { files: ['a.js', 'b.js'], lazyFiles: 1, brotli: 1536, lazyBrotli: 512 },
  })
  report.rendered('/de/items/a', true, 'ok', false, '/items/[id]')
  expect(rows[1]).toMatch(/2\s+0\s+2\s+1\s+1\.00\s+1\.50\s+HTML\s+\/de\/items\/a/)
})

test('SSG variants keep shared, delayed, dynamic and inventory-only code distinct', () => {
  const loading = new LoadingReport()
  const files = [
    '/router.js',
    '/shared.js',
    '/load.js',
    '/idle.js',
    '/visible.js',
    '/interaction.js',
    '/dialog.js',
    '/sdk.js',
    '/optional.js',
  ]
  const direct = new Map([
    ['/load.js', ['/shared.js']],
    ['/visible.js', ['/shared.js']],
    ['/sdk.js', ['/dialog.js']],
  ])
  const all = new Map(direct)
  all.set('/visible.js', ['/shared.js', '/dialog.js'])
  all.set('/dialog.js', ['/sdk.js'])
  loading.scripts(
    { direct, all },
    files.map((file) => ({ file: file.slice(1), brotli: 1024 })),
  )
  const report = buildReport(
    'files',
    () => {},
    { '/[id]': { files, lazyFiles: 2, lazyBrotli: 2048, brotli: 9216 } },
    loading,
  )
  const island = (file: string, strategy = '') =>
    `<fyrqo-island data-c="/${file}.js" ${strategy ? `data-s="${strategy}"` : ''}></fyrqo-island>`
  const html =
    '<link rel="modulepreload" href="/load.js"><script src="/router.js"></script>' +
    '<script type="application/json" src="/optional.js"></script><link rel="modulepreload" href="/visible.js">' +
    island('visible') +
    island('interaction', 'interaction') +
    island('idle', 'idle') +
    island('load', 'load')
  report.rendered('/one', true, html, false, '/[id]')
  report.rendered('/two', true, html + island('optional', 'load'), false, '/[id]')
  const [one, two] = loading.profiles
  expect(loading.documents[0]?.preloads).toEqual(['/load.js', '/visible.js'])
  expect(one?.immediate.brotli).toBe(1024)
  expect(one?.load.brotli).toBe(2048)
  expect(one?.visible.brotli).toBe(1024)
  expect(one?.idle.brotli).toBe(1024)
  expect(one?.interaction.brotli).toBe(1024)
  expect(one?.dynamic.files).toEqual([
    { file: '/dialog.js', from: '/visible.js' },
    { file: '/sdk.js', from: '/dialog.js' },
  ])
  expect(one?.inventoryOnly.files).toEqual(['/optional.js'])
  expect(two?.inventoryOnly.files).toEqual([])
  expect(two?.load.brotli).toBe(3072)
})

test('request depth follows the shortest initial static paths and only eligible document hints', () => {
  const loading = new LoadingReport()
  const direct = new Map([
    ['/a.js', ['/common.js']],
    ['/router.js', ['/common.js', '/also.js']],
    ['/common.js', ['/leaf.js']],
    ['/leaf.js', ['/a.js']],
    ['/also.js', ['/common.js']],
    ['/lazy.js', ['/late.js']],
  ])
  const all = new Map(direct)
  all.set('/common.js', ['/leaf.js', '/dynamic.js'])
  const names = ['router', 'a', 'common', 'leaf', 'also', 'lazy', 'late', 'dynamic']
  const sizes = names.map((name) => ({ file: `${name}.js`, bytes: 100, brotli: 45 }))
  loading.scripts({ direct, all }, sizes)
  const logs: string[] = []
  const report = buildReport('files', (line) => logs.push(line), undefined, loading)
  const html =
    '<script type="module" src="/router.js"></script>' +
    '<fyrqo-island data-c="/a.js" data-s="load"></fyrqo-island>' +
    '<fyrqo-island data-c="/lazy.js" data-s="visible"></fyrqo-island>' +
    '<link rel="modulepreload" href="/lazy.js">'
  report.rendered('/one', true, html, false, '/[id]')
  report.rendered(
    '/two',
    true,
    `${html}<link rel="modulepreload" href="/common.js">`,
    false,
    '/[id]',
  )
  const first = loading.profiles[0]?.initial
  const second = loading.profiles[1]?.initial
  expect(first).toMatchObject({ depth: 3, requestDepth: 3, bytes: 500, brotli: 225 })
  expect(second).toMatchObject({ depth: 3, requestDepth: 2, bytes: 500, brotli: 225 })
  expect(second?.files.find((f) => f.file === '/leaf.js')).toMatchObject({
    from: '/common.js',
    depth: 3,
    requestFrom: '/common.js',
    requestDepth: 2,
    bytes: 100,
    brotli: 45,
  })
  expect(second?.files.find((f) => f.file === '/common.js')).toMatchObject({
    depth: 2,
    requestDepth: 1,
    from: '/router.js',
  })
  expect(second?.files).toHaveLength(5)
  expect(logs.join('\n')).toContain('request depth 2 (static 3')
  const budgets = new LoadingReport(false)
  budgets.scripts({ direct, all }, sizes)
  buildReport('summary', () => {}, undefined, budgets).rendered('/one', true, html, false, '/[id]')
  expect(budgets.profiles[0]?.initial).toBeUndefined()
})

test('the files report uses a page pattern for CSS and omits that estimate for unowned files', () => {
  const loading = new LoadingReport()
  loading.css = {
    split: true,
    threshold: 1,
    routeCount: 1,
    sheets: [],
    bundles: [],
    brotli: { shared: 1024, routes: { '/[name]': 512 } },
  }
  const rows: string[] = []
  const report = buildReport('files', (s) => rows.push(s), undefined, loading)
  report.rendered('/one', true, '<p>One</p>', false, '/[name]')
  report.rendered('404.html', true, '<p>Missing</p>')
  const lines = rows.filter((row) => row.includes('initial '))
  expect(lines).toHaveLength(2)
  expect(lines[0]).toContain('CSS 1.50 KiB')
  expect(lines[1]).not.toContain('CSS')
})

test('picture sources, img and image preloads form local alternative sets, without leaking query strings', () => {
  const loading = new LoadingReport()
  const rows: string[] = []
  const report = buildReport('files', (s) => rows.push(s), undefined, loading)
  report.rendered(
    '/gallery/?secret',
    true,
    `<link rel="preload" as="image" imagesrcset="/small.webp 1x, /large.webp 2x">
 <picture><source srcset="/small.webp?secret 640w, /large.webp 1024w"><img src="fallback.png"></picture>
 <img srcset="data:image/png;base64,AAA 1x, https://external.example/ignored 2x, /other.webp 3x">`,
  )
  report.finish()
  expect(loading.documents[0]?.images).toEqual([
    { kind: 'preload', candidates: ['/small.webp', '/large.webp'] },
    { kind: 'picture', candidates: ['/small.webp', '/large.webp', '/gallery/fallback.png'] },
    { kind: 'image', candidates: ['/other.webp'] },
  ])
  expect(rows.join('')).toContain('distinct local assets 4')
  expect(JSON.stringify(loading.documents)).not.toContain('secret')
})

test('layout isolation and the coverage reason follow the actual split threshold', () => {
  const graph = new Map([
    ['/src/shell', ['/src/root.css']],
    ['/src/family', ['/src/family.css']],
    ['/src/error', ['/src/error.css']],
  ])
  const sources = {
    root: ['/src/shell'],
    everywhere: ['/src/shell', '/src/error'],
    routes: ['/', '/one', '/two'].map((pattern) => ({
      pattern,
      files: pattern === '/' ? ['/src/shell'] : ['/src/shell', '/src/family'],
    })),
  }
  const order = ['/src/root.css', '/src/error.css', '/src/family.css']
  const plan = planCss(graph, sources, [], order, 1)
  expect(plan.routes.has('/')).toBe(false)
  expect(plan.routes.get('/one')).toEqual(plan.routes.get('/two'))
  const coverage = (threshold: number) =>
    cssCoverage(
      '/src',
      sources,
      cssReach(graph),
      order,
      [],
      planCss(graph, sources, [], order, threshold).shared,
      threshold,
    )
  expect(coverage(1).sheets.map((s) => s.reason)).toEqual([
    'root layout',
    'boundary or loading',
    'route',
  ])
  expect(coverage(0.5).sheets[2]).toEqual({
    file: 'family.css',
    reason: 'coverage',
    routes: ['/one', '/two'],
  })
})

test('per-visit catalog bytes only include the active language', async () => {
  const report = new LoadingReport()
  report.catalog('/a.js', 'fr', 'fr')
  report.catalog('/b.js', 'en', 'en')
  await report.measureCatalogs(async (code) => code.length)
  const rows = buildReport('files', () => {}, undefined, report)
  rows.rendered('/fr', true, '<fyrqo-island data-c="/app.js" data-l="/a.js"></fyrqo-island>')
  expect(report.documents[0]?.visit).toEqual({
    initialBrotli: 0,
    reachableBrotli: 2,
    catalogBrotli: 2,
  })
  expect(report.chunks.get('/a.js')?.kind).toBe('catalog')
  expect(report.documents[0]?.unmeasured).toEqual(['/app.js'])
})

test('phase limits check every rendered variant, even with a summary report', () => {
  const loading = new LoadingReport()
  const sizes = {
    '/news/[id]': { files: ['/summary.js', '/full.js'], brotli: 3072, lazyFiles: 0, lazyBrotli: 0 },
  }
  loading.scripts({ all: new Map(), direct: new Map() }, [
    { file: 'summary.js', brotli: 1024 },
    { file: 'full.js', brotli: 2048 },
  ])
  const rows: string[] = []
  const report = buildReport('summary', (line) => rows.push(line), sizes, loading)
  report.rendered('/news/1', true, '<script src="/summary.js"></script>', false, '/news/[id]')
  report.rendered('/news/2', true, '<script src="/full.js"></script>', false, '/news/[id]')
  expect(rows).toEqual([])
  expect(() => checkPageBudgets({ pageJs: 2 }, sizes, loading)).toThrow('/news/[id] pageJs')
  expect(() =>
    checkPageBudgets(
      { pageJs: 2, routes: { '/news/[id]': { pageJs: 3, initial: 2 } } },
      sizes,
      loading,
    ),
  ).not.toThrow()
  expect(() =>
    checkPageBudgets({ routes: { '/news/[id]': { initial: 1 } } }, sizes, loading),
  ).toThrow('/news/2 initial')
  expect(() => checkPageBudgets({ routes: { '/news/[id]': { dynamic: 5 } } }, sizes)).toThrow(
    'no prerendered HTML',
  )
  expect(() => checkPageBudgets({ routes: { '/missing': { css: 1 } } }, sizes)).toThrow(
    'No page matches',
  )
})
