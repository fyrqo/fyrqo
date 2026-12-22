import { afterAll, expect, test } from 'bun:test'
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildServices } from '../../src/cli/build-command.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { configView } from '../../src/cli/config-view.ts'
import { LoadingReport } from '../../src/cli/loading-report.ts'
import { copyPublic, publicAssets, publicFiles } from '../../src/cli/public-assets.ts'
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
  for (const path of ['../other', '/', '!private', 'a\\b'])
    expect(() => publicAssets({ exclude: [path] })).toThrow(/publicAssets/)
  expect(new LoadingReport(false).publicAssets).toBeUndefined()
})
