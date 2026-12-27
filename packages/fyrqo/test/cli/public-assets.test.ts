import { afterAll, expect, spyOn, test } from 'bun:test'
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildServices } from '../../src/cli/build-command.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { configView } from '../../src/cli/config-view.ts'
import { LoadingReport } from '../../src/cli/loading-report.ts'
import {
  copyPublic,
  type PublicAssetEntry,
  type PublicAssetsConfig,
  publicAssets,
  publicFiles,
} from '../../src/cli/public-assets.ts'
import { encodePng } from '../../src/config/raster.ts'
import { nodeFiles, serveStatic } from '../../src/serve/index.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

test('static services ship independent public trees, preview metadata and file reports', async () => {
  const adapter = join(import.meta.dir, '../../src/adapters/static/index.ts')
  const root = create({
    'fyrqo.config.ts': `import { staticAdapter } from ${JSON.stringify(adapter)}
      export default {
        adapter: staticAdapter(),
        publicAssets:{exclude:['**/*.draft']},
        services: {
          site:{
            publicAssets:{include:['shared/**','/cards/**']},
            images:{public:['photos/*.png']},
            og:{mode:'files',dir:'cards',site:'https://example.org'}
          },
          gallery:{publicAssets:{include:['shared/**','photos/**']}},
        }
      }`,
    'src/routes/+page.tsx': 'export default function Home() { return <main>Home</main> }',
    'public/shared/logo.svg': 'shared',
    'public/shared/a.draft': 'draft',
    'public/photos/test.png': 'invalid if the pipeline imports this',
    'public/cards/index.png': '',
  })
  const png = encodePng({ width: 3, height: 2, data: new Uint8Array(24) })
  writeFileSync(join(root, 'public/cards/index.png'), png)
  await buildServices(root, {}, [], { sbom: false, version: '0.0.0', report: 'files' })
  const folder = (name: string) => join(root, 'dist', name, 'static')
  const site = folder('site')
  const gallery = folder('gallery')
  const html = readFileSync(join(site, 'index.html'), 'utf8')
  expect(html).toContain('property="og:image" content="https://example.org/cards/index.png"')
  expect(html).toContain('property="og:image:width" content="3"')
  expect(html).toContain('property="og:image:height" content="2"')
  expect(readFileSync(join(site, 'cards/index.png')).equals(png)).toBe(true)
  expect(existsSync(join(site, 'photos'))).toBe(false)
  expect(existsSync(join(gallery, 'cards'))).toBe(false)
  expect(existsSync(join(gallery, 'photos/test.png'))).toBe(true)
  for (const name of ['site', 'gallery']) {
    const config = await loadConfig(root, 'production', {}, name)
    expect(existsSync(join(folder(name), 'shared/logo.svg'))).toBe(true)
    expect(existsSync(join(folder(name), 'shared/a.draft'))).toBe(false)
    expect(existsSync(join(folder(name), 'loading.json'))).toBe(false)
    const report: unknown = JSON.parse(readFileSync(join(config.workDir, 'loading.json'), 'utf8'))
    expect(report).toMatchObject({
      publicAssets: [
        { path: '/cards/index.png', included: name === 'site', bytes: png.length },
        { path: '/photos/test.png', included: name === 'gallery' },
        { path: '/shared/a.draft', included: false },
        { path: '/shared/logo.svg', included: true, bytes: 6 },
      ],
    })
  }
  const view = await configView(root, 'site')
  expect(view['publicAssets.include']?.value).toEqual(['shared/**', '/cards/**'])
  expect(view['publicAssets.exclude']?.value).toEqual(['**/*.draft'])
}, 20_000)

test('dev filters the actual public file after decoding and pretty URL lookup, including symlinks', async () => {
  const root = create({
    'fyrqo.config.ts':
      "export default { publicAssets:{exclude:['hidden.html']},services:{site:{},all:{inherit:{publicAssets:false}}} }",
    'public/hidden.html': 'private',
    'public/shown.html': 'public',
  })
  const site = await loadConfig(root, 'dev', {}, 'site')
  const all = await loadConfig(root, 'dev', {}, 'all')
  const dir = site.publicDir
  symlinkSync(join(dir, 'hidden.html'), join(dir, 'other.html'))
  const read = (path: string, config = site) =>
    serveStatic(new Request(`http://localhost${path}`), { dir }, publicFiles(config, nodeFiles))
  expect(await read('/hidden')).toBeNull()
  expect(await read('/%68idden.html?v=1')).toBeNull()
  expect(await read('/other')).toBeNull()
  expect(await (await read('/shown'))?.text()).toBe('public')
  expect(await (await read('/hidden', all))?.text()).toBe('private')
  expect(() => copyPublic(dir, join(root, 'default'))).toThrow(/other.html must be a regular file/)
  expect(() => copyPublic(dir, join(root, 'filtered'), site.publicAssets)).toThrow(
    /other.html must be a regular file/,
  )
})

test('omitted and empty public lists differ, exclusions win, invalid patterns fail early', () => {
  const root = create({ 'public/item.txt': 'item' })
  const dir = join(root, 'public')
  copyPublic(dir, join(root, 'whole'))
  expect(existsSync(join(root, 'whole/item.txt'))).toBe(true)
  copyPublic(dir, join(root, 'empty'), publicAssets({ include: [] }))
  expect(existsSync(join(root, 'empty/item.txt'))).toBe(false)
  expect(publicAssets({ include: ['**'], exclude: ['**/*.txt'] }).matches('item.txt')).toBe(false)
  for (const path of ['../other', '/', './', '.', 'a/./b', '!private', 'a\\b'])
    expect(() => publicAssets({ exclude: [path] })).toThrow(/publicAssets/)
  expect(new LoadingReport(false).publicAssets).toBeUndefined()
})

test('names that begin with a dot are copied with server.static.dotfiles only, and the build says so', () => {
  const hosts = ['.htaccess', '.nojekyll', 'docs/.htaccess', '.well-known/security.txt']
  const others = ['.env', '.git/config', 'docs/.draft', '.well-known/.old']
  const root = create(
    Object.fromEntries([...hosts, ...others].map((file) => [`public/${file}`, ''])),
  )
  const dir = join(root, 'public')
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    for (const dotfiles of [undefined, false, true]) {
      const target = join(root, `out-${dotfiles}`)
      const report: PublicAssetEntry[] = []
      copyPublic(dir, target, undefined, report, dotfiles)
      const all = dotfiles ? [...hosts, ...others] : hosts
      expect([...new Bun.Glob('**/*').scanSync({ cwd: target, dot: true })].sort()).toEqual(
        [...all].sort(),
      )
      expect(report.filter((entry) => entry.included).length).toBe(all.length)
    }
    expect(warn.mock.calls.flat().join('\n')).toContain(
      'public/: .env, .git/config, .well-known/.old, docs/.draft left out',
    )
  } finally {
    warn.mockRestore()
  }
})

test('a pattern that ends in a name means the whole folder, and one that selects nothing is told', () => {
  const root = create({
    'public/logo.svg': '',
    'public/internal/plan.txt': '',
    'public/internal/.env': '',
    'public/shop/drafts/deep/new.txt': '',
    'public/shop/list.txt': '',
  })
  const dir = join(root, 'public')
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  let builds = 0
  const copied = (config: PublicAssetsConfig): string[] => {
    const target = join(root, `out${builds++}`)
    copyPublic(dir, target, publicAssets(config))
    return existsSync(target)
      ? [...new Bun.Glob('**/*').scanSync({ cwd: target, dot: true })].sort()
      : []
  }
  try {
    for (const folder of ['internal', 'internal/', './internal', '/internal/', './internal/**'])
      expect([folder, copied({ exclude: [folder] })]).toEqual([
        folder,
        ['logo.svg', 'shop/drafts/deep/new.txt', 'shop/list.txt'],
      ])
    expect(copied({ exclude: ['**/drafts', '{internal,logo.svg}'] })).toEqual(['shop/list.txt'])
    expect(copied({ include: ['shop', 'logo.svg'] })).toEqual([
      'logo.svg',
      'shop/drafts/deep/new.txt',
      'shop/list.txt',
    ])
    // A last part with a wildcard names files alone, as before.
    expect(copied({ include: ['shop/*'] })).toEqual(['shop/list.txt'])
    expect(copied({ include: ['shop/**'], exclude: ['shop/*'] })).toEqual([
      'shop/drafts/deep/new.txt',
    ])
    expect(warn).not.toHaveBeenCalled()
    copied({ include: ['shop/*.svg', 'logo.svg'], exclude: ['interal', '**/*.psd'] })
    expect(warn.mock.calls.map(([text]) => text)).toEqual([
      '[fyrqo] publicAssets.include: "shop/*.svg" matches no file in public/.',
      '[fyrqo] publicAssets.exclude: "interal" is no file and no folder in public/, so it leaves nothing out.',
    ])
  } finally {
    warn.mockRestore()
  }
})
