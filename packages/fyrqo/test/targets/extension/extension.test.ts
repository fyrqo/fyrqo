/** The browser extension target (RFC 0047). `e2e/extension.test.ts` runs the guide's example in both browsers. */
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { isRecord } from '#config/guards'
import { extensionPage } from '../../../src/targets/extension/html.ts'
import { extension } from '../../../src/targets/extension/index.ts'
import {
  checkManifest,
  manifestFor,
  manifestNotes,
  merge,
} from '../../../src/targets/extension/manifest.ts'
import { pageFile } from '../../../src/targets/extension/page-links.ts'
import type { BuiltFiles, ExtensionOptions } from '../../../src/targets/extension/types.ts'
import { zip } from '../../../src/targets/extension/zip.ts'
import { linkFyrqo, projects } from '../../cli/fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const project = { name: 'price-notes', version: '1.2.0', description: 'Notes beside prices' }

describe('the manifest', () => {
  const files: BuiltFiles = {
    pages: {
      popup: 'popup.html',
      options: 'options.html',
      sidePanel: 'panel.html',
      newTab: 'new.html',
    },
    background: 'background.js',
    devtools: 'fyrqo/devtools.html',
    content: [
      {
        script: {
          entry: 'src/content.ts',
          matches: ['https://shop.example.com/*'],
          runAt: 'document_start',
        },
        js: 'fyrqo/content-0-content.js',
        css: 'fyrqo/content-0-content.css',
      },
    ],
    icons: { 16: 'fyrqo/icons/icon-16.png' },
  }
  const options: ExtensionOptions = {
    permissions: ['storage'],
    hostPermissions: ['https://api.example.com/*'],
  }
  const shared = {
    manifest_version: 3,
    ...project,
    icons: { 16: 'fyrqo/icons/icon-16.png' },
    action: { default_popup: 'popup.html' },
    options_ui: { page: 'options.html', open_in_tab: true },
    chrome_url_overrides: { newtab: 'new.html' },
    devtools_page: 'fyrqo/devtools.html',
    host_permissions: ['https://api.example.com/*'],
    content_scripts: [
      {
        matches: ['https://shop.example.com/*'],
        js: ['fyrqo/content-0-content.js'],
        css: ['fyrqo/content-0-content.css'],
        run_at: 'document_start',
      },
    ],
  }

  test('for Chrome: a service worker, a side panel and its permission', () => {
    expect(manifestFor('chrome', { project, options, files })).toEqual({
      ...shared,
      background: { service_worker: 'background.js', type: 'module' },
      side_panel: { default_path: 'panel.html' },
      permissions: ['storage', 'sidePanel'],
    })
  })

  test('for Firefox: background scripts and a sidebar', () => {
    expect(manifestFor('firefox', { project, options, files })).toEqual({
      ...shared,
      background: { scripts: ['background.js'], type: 'module' },
      sidebar_action: { default_panel: 'panel.html' },
      permissions: ['storage'],
    })
  })

  test('says nothing of what the config does not have', () => {
    expect(
      manifestFor('chrome', { project, options: {}, files: { pages: {}, content: [] } }),
    ).toEqual({ manifest_version: 3, ...project })
  })

  test("the config's own members come last, and one browser's stay with it", () => {
    const own: ExtensionOptions = {
      ...options,
      manifest: { name: 'Price notes', action: { default_title: 'Notes' }, permissions: ['tabs'] },
      chrome: { minimum_chrome_version: '120' },
    }
    const chrome = manifestFor('chrome', { project, options: own, files })
    expect(chrome).toMatchObject({
      name: 'Price notes',
      action: { default_popup: 'popup.html', default_title: 'Notes' },
      permissions: ['storage', 'sidePanel', 'tabs'],
      minimum_chrome_version: '120',
    })
    expect(manifestFor('firefox', { project, options: own, files })).not.toHaveProperty(
      'minimum_chrome_version',
    )
  })

  test('merge() adds to a list once and leaves its arguments alone', () => {
    const base = { list: ['a'], of: { a: 1 } }
    expect(merge(base, { list: ['a', 'b'], of: { b: 2 }, no: undefined })).toEqual({
      list: ['a', 'b'],
      of: { a: 1, b: 2 },
      no: undefined,
    })
    expect(base).toEqual({ list: ['a'], of: { a: 1 } })
  })

  test('a name and a version the browsers take are needed', () => {
    for (const version of ['1', '1.2', '0.0.1', '1.2.3.65535'])
      expect(() => checkManifest('chrome', { name: 'x', version })).not.toThrow()
    for (const version of ['1.2.0-beta.1', '1.02', '0.0', '1.2.3.4.5', '1.65536', '', undefined])
      expect(() => checkManifest('firefox', { name: 'x', version })).toThrow(
        'one to four numbers up to 65535',
      )
    expect(() => checkManifest('chrome', { version: '1' })).toThrow('needs a name')
  })

  test('says what a store asks for, and never answers for the developer', () => {
    const icons = { 16: 'a.png' }
    expect(manifestNotes('chrome', { ...project, icons })).toEqual([])
    expect(manifestNotes('chrome', project)).toEqual([expect.stringContaining('no icons')])
    const long = { ...project, icons, description: 'a'.repeat(133) }
    expect(manifestNotes('chrome', long)).toEqual([expect.stringContaining('133 characters')])
    const [note = ''] = manifestNotes('firefox', { ...project, icons })
    expect(note).toContain('`id` and `data_collection_permissions`')
    const gecko = { id: 'a@example.com', data_collection_permissions: { required: ['none'] } }
    expect(
      manifestNotes('firefox', { ...project, icons, browser_specific_settings: { gecko } }),
    ).toEqual([])
  })
})

describe('a page', () => {
  const page = (body: string) => {
    const files: string[] = []
    const made = extensionPage(
      `<!doctype html><html><head><title>a</title></head><body>${body}</body></html>`,
      (code) => `/s${files.push(code)}.js`,
      '/first.js',
    )
    return { ...made, files }
  }

  test('has a file in the place of each inline script, with its attributes', () => {
    const { html, files, problems } = page(
      '<script>a < b</script><script type="module" async>import("/x.js")</script><script src="/y.js"></script>',
    )
    expect(html).toContain(
      '<body><script src="/s1.js"></script><script type="module" async src="/s2.js"></script><script src="/y.js"></script></body>',
    )
    expect(files).toEqual(['a < b', 'import("/x.js")'])
    expect(html).toContain('<head><script src="/first.js"></script><title>')
    expect(problems).toEqual([])
  })

  test('keeps its data, and loses what can not be a file', () => {
    const { html, files } = page(
      '<script type="application/json" id="d">{"a":"<b>"}</script><script type="speculationrules">{}</script><script type="importmap">{"integrity":{}}</script>',
    )
    expect(html).toContain(
      '<body><script type="application/json" id="d">{"a":"<b>"}</script></body>',
    )
    expect(files).toEqual([])
  })

  test('names what no extension runs', () => {
    const { problems } = page(
      '<script src="https://cdn.example.com/a.js"></script><p onclick="a()">x</p><a href="javascript:a()">y</a><script type="importmap">{"imports":{"a":"/a.js"}}</script>',
    )
    expect(problems).toHaveLength(4)
    expect(problems.join('\n')).toContain('https://cdn.example.com/a.js')
    expect(problems.join('\n')).toContain('onclick="…" on <p>')
  })
})

test('a link to a page gets its file, and any other address stays', () => {
  const files = new Set(['/index.html', '/options.html', '/de/index.html', '/a b.html'])
  const base = 'chrome-extension://abc/index.html'
  const to = (href: string): string => pageFile(files, href, base)
  expect(to('/')).toBe('chrome-extension://abc/index.html')
  expect(to('/options?a=1#b')).toBe('chrome-extension://abc/options.html?a=1#b')
  expect(to('options/')).toBe('chrome-extension://abc/options.html')
  expect(to('/de')).toBe('chrome-extension://abc/de/index.html')
  expect(to('/a%20b')).toBe('chrome-extension://abc/a%20b.html')
  for (const href of [
    '#top',
    '/options.html',
    '/no',
    'https://abc/options',
    'mailto:a@b.c',
    '/%E0%A4',
  ])
    expect(to(href)).toBe(href)
})

test('a zip has the files, and the same bytes for the same files', () => {
  const text = (value: string): Uint8Array => new TextEncoder().encode(value)
  const a = { name: 'a.txt', data: text('aaaaaaaaaaaaaaaaaaaa') }
  const b = { name: 'é/b.txt', data: text('') }
  const made = zip([b, a])
  expect(made).toEqual(zip([a, b]))
  const bytes = Buffer.from(made)
  // The first file, as its header says it.
  const [packed, size, name] = [
    bytes.readUInt32LE(18),
    bytes.readUInt32LE(22),
    bytes.readUInt16LE(26),
  ]
  expect(bytes.toString('utf8', 30, 30 + name)).toBe('a.txt')
  expect(size).toBe(20)
  expect(inflateRawSync(bytes.subarray(30 + name, 30 + name + packed)).toString()).toBe(
    'aaaaaaaaaaaaaaaaaaaa',
  )
  // The end: two files, and the list where it says.
  const end = bytes.length - 22
  expect(bytes.readUInt16LE(end + 10)).toBe(2)
  expect(bytes.readUInt32LE(bytes.readUInt32LE(end + 16))).toBe(0x02014b50)
})

const CLI = join(import.meta.dir, '../../../bin/fyrqo.ts')
const PAGE = 'export const head = { title: \'a\' }\nexport default () => <a href="/b">b</a>\n'

/** `fyrqo build` of an app with these options of `extension()`. */
function build(options: string, files: Record<string, string> = {}, config = '') {
  const root = linkFyrqo(
    create({
      'package.json': JSON.stringify(project),
      'fyrqo.config.ts': `import { extension } from 'fyrqo/extension'\nexport default { portable: false, adapter: extension(${options}), ${config} }\n`,
      'src/routes/+page.tsx': PAGE,
      ...files,
    }),
  )
  const { stdout, stderr, exitCode } = Bun.spawnSync(['bun', CLI, 'build', '--root', root], {
    env: { ...process.env, NO_COLOR: '1', SECRET_TOKEN: 'k7f-49f1c-b22e0a' },
  })
  return { root, code: exitCode, out: `${stdout}${stderr}` }
}

describe('fyrqo build', () => {
  test('makes both extensions, without what is for a site', () => {
    const { root, code, out } = build(
      "{ pages: { popup: '/', devtools: '/b' }, background: 'src/background.ts' }",
      {
        'src/background.ts': 'console.log(import.meta.env.FYRQO_PUBLIC_NAME)\n',
        '.env': 'FYRQO_PUBLIC_NAME=shown\n',
        'src/routes/b/+page.tsx': 'export const loader = () => 1\nexport default () => <p>b</p>\n',
        'src/channels/news.ts': 'export const read = () => {}\n',
        'public/_headers': '/*\n  a: b\n',
      },
      "navigation: 'client', pwa: { name: 'a' }",
    )
    expect(out).toContain('done in')
    expect(code).toBe(0)
    expect(out).toContain("navigation 'client': left out")
    expect(out).toContain('pwa: left out')
    expect(out).toContain('keep the data their loaders gave this build: /b')
    expect(out).toContain('no realtime channels (news)')
    for (const browser of ['chrome', 'firefox']) {
      const dir = join(root, 'dist', 'extension', browser)
      const read = (name: string): string => readFileSync(join(dir, name), 'utf8')
      expect(read('index.html')).toContain('<script src="/fyrqo/pages.js"></script>')
      expect(read('index.html')).not.toMatch(/<script(?![^>]*src=)(?![^>]*json)/)
      expect(read('background.js')).toContain('shown')
      expect(read('fyrqo/devtools.js')).toContain('"price-notes", "", "/b.html"')
      for (const name of ['_headers', '.nojekyll', '404.html', 'sw.js', '_fyrqo'])
        expect(existsSync(join(dir, name)), name).toBe(false)
      const manifest: unknown = JSON.parse(read('manifest.json'))
      expect(isRecord(manifest) && manifest.name).toBe('price-notes')
      expect(existsSync(`${dir}.zip`)).toBe(true)
    }
  })

  test.each([
    ['a page that is not there', "{ pages: { popup: '/popup' } }", {}, "pages.popup: '/popup'"],
    ['a script that is not there', "{ background: 'src/no.ts' }", {}, 'no file src/no.ts'],
    [
      'a name Chrome keeps',
      '{}',
      { 'public/_data/a.json': '{}' },
      'Chrome loads no extension with _data',
    ],
    [
      'a server module in a content script',
      "{ content: [{ entry: 'src/c.ts', matches: ['*://*/*'] }] }",
      { 'src/c.ts': "import './db.server.ts'\n", 'src/db.server.ts': 'export {}\n' },
      'src/db.server.ts is server-only',
    ],
    [
      'a server variable in the background script',
      "{ background: 'src/b.ts' }",
      { 'src/b.ts': "console.log('k7f-49f1c-b22e0a')\n" },
      'The value of SECRET_TOKEN',
    ],
  ])('stops at %s', (_, options, files, message) => {
    const { code, out } = build(options, files, 'env: { server: { SECRET_TOKEN: {} } }')
    expect(out).toContain(message)
    expect(code).not.toBe(0)
  })

  test.each(['rust', 'duoryn'])('refuses the %s runtime', (runtime) => {
    const { code, out } = build('{}', {}, `backend: { runtime: '${runtime}' }`)
    expect(code).not.toBe(0)
    expect(out).toContain('fyrqo/extension')
  })
})

test('`browsers` names at least one', () => {
  expect(() => extension({ browsers: [] })).toThrow('names none')
})
