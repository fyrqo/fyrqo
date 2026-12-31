import { afterAll, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkOgPackages,
  generatePreviews,
  imageFile,
  type OgFont,
  previewTags,
  readHead,
  splitTitle,
  toNodes,
} from '../../src/cli/og.ts'
import { nodeFiles } from '../../src/serve/files.ts'
import { serveStatic } from '../../src/serve/static.ts'
import { projects } from './fixtures/app.ts'

const page = (head: string) =>
  `<!doctype html><html lang="es"><head><meta charset="utf-8">${head}</head><body><h1>x</h1></body></html>`

describe('og', () => {
  test('reads the title, description, language, canonical link and existing tags', () => {
    const h = readHead(
      page(
        '<title>Routing &amp; links | Fyrqo</title><meta name="description" content="How &quot;routes&quot; work"><link rel="canonical" href="https://www.fyrqo.com/docs/routing"><meta name="twitter:card" content="summary">',
      ),
    )
    expect(h).toMatchObject({
      title: 'Routing & links | Fyrqo',
      description: 'How "routes" work',
      lang: 'es',
      canonical: 'https://www.fyrqo.com/docs/routing',
    })
    expect(h.has.has('twitter:card')).toBe(true)
  })

  test('card HTML: quoted and unquoted attributes, in linear time', () => {
    const styled = toNodes(
      `<p style="background:url(data:image/svg+xml;base64,AA==);content:'a;b';color:red;--x:1">t</p>`,
    )
    expect(JSON.stringify(styled)).toContain(
      `"style":{"background":"url(data:image/svg+xml;base64,AA==)","content":"'a;b'","color":"red","--x":"1"}`,
    )
    const root = toNodes(`<p a="x y" b='z' c=d"e f>t</p><br/>`)
    expect(root.props.children).toEqual([
      { type: 'p', props: { a: 'x y', b: 'z', c: 'd"e', f: '', children: ['t'] } },
      { type: 'br', props: { children: [] } },
    ])
    // Was exponential: `""` matched as a quoted and as an unquoted value (seconds at 22, here 40).
    const start = performance.now()
    toNodes(`<- !=${'"" !='.repeat(40)}`)
    expect(performance.now() - start).toBeLessThan(250)
  })

  test('splits the site name off the title', () => {
    expect(splitTitle('Routing | Fyrqo')).toEqual({ title: 'Routing', site: 'Fyrqo' })
    expect(splitTitle('Fyrqo')).toEqual({ title: 'Fyrqo', site: '' })
    expect(splitTitle('Pricing - Acme', 'Acme')).toEqual({ title: 'Pricing', site: 'Acme' })
  })

  test('image paths follow the page path', () => {
    expect(imageFile('/')).toBe('og/index.png')
    expect(imageFile('/docs/routing/')).toBe('og/docs/routing.png')
    // `og.dir` names the folder.
    expect(imageFile('/docs/routing', '/social/cards/')).toBe('social/cards/docs/routing.png')
    // Named by the decoded address, as the page's own file is.
    expect(imageFile('/ar/%D8%AD%D9%88%D9%84')).toBe('og/ar/حول.png')
    expect(imageFile('/items/a%3Ab')).toBe('og/items/a%3Ab.png')
  })

  test('a page keeps the tags it already has', () => {
    const head = readHead(page('<title>A</title><meta property="og:title" content="Mine">'))
    const tags = previewTags(
      head,
      { title: 'A', description: '', path: '/', site: '', lang: 'en', width: 1200, height: 630 },
      'https://a.dev/og/index.png',
      'https://a.dev/',
    )
    expect(tags).not.toContain('og:title')
    expect(tags).not.toContain('og:description')
    expect(tags).toContain('<meta property="og:image" content="https://a.dev/og/index.png">')
    expect(tags).toContain('<meta name="twitter:card" content="summary_large_image">')
  })

  test('draws a 1200×630 PNG per page, adds the tags, skips pages with their own image, and caches', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fyrqo-og-'))
    const client = join(root, 'dist', 'client')
    mkdirSync(join(client, 'docs'), { recursive: true })
    writeFileSync(
      join(client, 'index.html'),
      page('<title>Fyrqo</title><meta name="description" content="Fast">'),
    )
    writeFileSync(join(client, 'docs', 'routing.html'), page('<title>Routing | Fyrqo</title>'))
    writeFileSync(
      join(client, 'own.html'),
      page('<title>Own</title><meta property="og:image" content="https://x/y.png">'),
    )
    const logs: string[] = []
    const run = () =>
      generatePreviews({
        root,
        clientDir: client,
        paths: ['/', '/docs/routing', '/own'],
        options: { site: 'https://www.fyrqo.com' },
        log: (m) => logs.push(m),
      })
    expect(await run()).toBe(2)
    const png = readFileSync(join(client, 'og', 'docs', 'routing.png'))
    expect(png.subarray(1, 4).toString()).toBe('PNG')
    expect(png.readUInt32BE(16)).toBe(1200)
    expect(png.readUInt32BE(20)).toBe(630)
    const html = readFileSync(join(client, 'docs', 'routing.html'), 'utf8')
    expect(html).toContain(
      '<meta property="og:image" content="https://www.fyrqo.com/og/docs/routing.png">',
    )
    expect(html).toContain('<meta property="og:title" content="Routing">')
    expect(html).toContain('<meta property="og:url" content="https://www.fyrqo.com/docs/routing">')
    expect(readFileSync(join(client, 'own.html'), 'utf8')).not.toContain('/og/')
    // With `trailingSlash: 'always'` the address without the slash only redirects.
    writeFileSync(join(client, 'about.html'), page('<title>About</title>'))
    await generatePreviews({
      root,
      clientDir: client,
      paths: ['/about'],
      options: { site: 'https://acme.dev' },
      trailingSlash: 'always',
      log: () => {},
    })
    expect(readFileSync(join(client, 'about.html'), 'utf8')).toContain(
      '<meta property="og:url" content="https://acme.dev/about/">',
    )
    // Second build: nothing redrawn.
    writeFileSync(
      join(client, 'index.html'),
      page('<title>Fyrqo</title><meta name="description" content="Fast">'),
    )
    expect(await run()).toBe(0)
  }, 60_000)

  test('uses the app card component when there is one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fyrqo-og-'))
    const client = join(root, 'dist', 'client')
    mkdirSync(join(root, 'src'), { recursive: true })
    mkdirSync(client, { recursive: true })
    writeFileSync(
      join(root, 'src', 'og.tsx'),
      `export default function Card(p: { title: string }) {\n  return <div style="display:flex;width:100%;height:100%;background:#123;color:#fff;font-size:80px">{p.title}</div>\n}\n`,
    )
    writeFileSync(join(client, 'index.html'), page('<title>Custom &lt;card&gt;</title>'))
    const drawn = await generatePreviews({
      root,
      clientDir: client,
      paths: ['/'],
      options: {},
      log: () => {},
    })
    expect(drawn).toBe(1)
    expect(readFileSync(join(client, 'og', 'index.png')).length).toBeGreaterThan(1000)
  }, 60_000)

  test('has the letters of the page, or the build names the page and what is missing', async () => {
    const inter = (letters: string): OgFont => ({
      path: `@fontsource/inter/files/inter-${letters}-700-normal.woff2`,
      name: 'Inter',
      weight: 700,
    })
    const root = mkdtempSync(join(tmpdir(), 'fyrqo-og-letters-'))
    const client = join(root, 'dist', 'client')
    mkdirSync(client, { recursive: true })
    /** Draws a page for each title. Gives the number drawn, then the warnings. */
    async function build(titles: Record<string, string>, fonts?: OgFont[]) {
      for (const [name, title] of Object.entries(titles))
        writeFileSync(join(client, `${name}.html`), page(`<title>${title}</title>`))
      const log: string[] = []
      const drawn = await generatePreviews({
        root,
        clientDir: client,
        paths: Object.keys(titles).map((name) => `/${name}`),
        options: { site: 'https://acme.dev', ...(fonts ? { fonts } : {}) },
        log: (line) => log.push(line),
      })
      return [drawn, ...log.filter((line) => line.startsWith('warning'))]
    }
    const europe = {
      pl: 'Zażółć gęślą jaźń',
      cs: 'Příliš žluťoučký kůň',
      tr: 'Işığı değiştir',
      vi: 'Tiếng Việt',
      el: 'Ξεσκεπάζω',
      uk: 'Ґанок їжака',
      // Nothing is drawn for these, so nothing is missing.
      soft: 'a\u00ad\u202f\u200fb',
    }
    expect(await build(europe)).toEqual([7])
    const [drawn, warning, ...more] = await build({ ja: '日本語', pl: europe.pl })
    expect([drawn, more]).toEqual([1, []])
    expect(warning).toContain(': /ja (日本語). ')
    // The picture is taken from the cache, with what is said about it.
    expect(await build({ ja: '日本語' })).toEqual([0, warning ?? ''])
    // A family in several files: each has letters of its own, whatever name the app gives them.
    const files = [inter('latin'), inter('latin-ext')]
    expect(await build({ pl: europe.pl }, files)).toEqual([1])
    const [, latin] = await build({ pl: europe.pl }, files.slice(0, 1))
    expect(latin).toContain(': /pl (żłćęśąźń). ')
  }, 60_000)

  test('is served at the address the page names, whatever letters that has', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fyrqo-og-address-'))
    const dir = join(root, 'dist', 'client')
    mkdirSync(join(dir, 'blog'), { recursive: true })
    for (const name of ['über', 'b c'])
      writeFileSync(join(dir, 'blog', `${name}.html`), page('<title>Post</title>'))
    const paths = ['/blog/%C3%BCber', '/blog/b%20c']
    const options = { site: 'https://acme.dev' }
    await generatePreviews({ root, clientDir: dir, paths, options, log: () => {} })
    for (const path of paths) {
      const html = await serveStatic(new Request(`https://acme.dev${path}`), { dir }, nodeFiles)
      const image = readHead((await html?.text()) ?? '').images[0] ?? ''
      expect(image).toBe(`https://acme.dev/og${path}.png`)
      const answer = await serveStatic(new Request(image), { dir }, nodeFiles)
      expect([answer?.status, answer?.headers.get('content-type')]).toEqual([200, 'image/png'])
    }
  }, 60_000)
})

test("og's packages are looked for, and the files of a font in them", () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-og-packages-'))
  // Installed here (fyrqo's dev dependencies): nothing to say.
  expect(() =>
    checkOgPackages(root, [
      { path: '@fontsource/inter/files/inter-latin-400-normal.woff2', name: 'Inter' },
    ]),
  ).not.toThrow()
  expect(() =>
    checkOgPackages(root, [{ path: '@fontsource/inter/files/missing.woff', name: 'Inter' }]),
  ).toThrow('@fontsource/inter is installed, but has no file `files/missing.woff` in version')
  // A font of the app's own is not one of og's packages.
  expect(() => checkOgPackages(root, [{ path: 'static/brand.woff', name: 'Brand' }])).not.toThrow()
})

describe('prebuilt previews', () => {
  const { create, remove } = projects()
  afterAll(remove)
  const gif = readFileSync(join(import.meta.dir, 'fixtures/images/anim.gif'))
  const files = (root: string, paths: string[], missing?: 'error' | 'warn', logs: string[] = []) =>
    generatePreviews({
      root,
      clientDir: join(root, 'out'),
      paths,
      options: {
        mode: 'files',
        ...(missing ? { missing } : {}),
        logo: 'no-logo.svg',
        template: 'broken.tsx',
        width: 777,
      },
      log: (m) => logs.push(m),
    })

  test('reads variable and fixed headers for same-origin image URLs and keeps explicit dimensions', async () => {
    for (const { file, format, width } of [
      { file: 'photo.jpg', format: 'jpeg', width: 40 },
      { file: 'photo.webp', format: 'webp', width: 20 },
      { file: 'photo.avif', format: 'avif', width: 16 },
    ]) {
      const root = create({
        'out/index.html': page(
          `<link rel=canonical href="https://example.org/"><meta property="og:image:url" content="https://example.org/${file}"><meta property="og:image:height" content="123">`,
        ),
      })
      writeFileSync(
        join(root, 'out', file),
        readFileSync(join(import.meta.dir, 'fixtures/images', file)),
      )
      await files(root, ['/'])
      const html = readFileSync(join(root, 'out/index.html'), 'utf8')
      expect(html).toContain(`property="og:image:type" content="image/${format}"`)
      expect(html).toContain(`property="og:image:width" content="${width}"`)
      expect(html.match(/og:image:height/g)).toHaveLength(1)
      expect(html).not.toContain('property="og:image"')
    }
  })

  test('preserves explicit tags and image bytes, probes local headers once, skips drawing and remote reads', async () => {
    const root = create({
      'out/index.html': page(
        `<title>Home</title><link rel="canonical" href="https://example.org/"><meta property='og:image' content='/art/card.gif?v=1&amp;x=2'><meta property='og:image:alt' content="Custom"><meta name="twitter:card" content="summary">`,
      ),
      'out/info.html': page(
        '<title>Info</title><meta name="twitter:image" content="art/card.gif">',
      ),
      'out/remote.html': page(
        '<title>Remote</title><meta property="og:image" content="https://example.invalid/remote.png">',
      ),
      'out/art/card.gif': '',
      'broken.tsx': 'this is not valid code',
    })
    const logs: string[] = []
    writeFileSync(join(root, 'out/art/card.gif'), gif)
    expect(await files(root, ['/', '/info', '/remote'], undefined, logs)).toBe(0)
    const home = readFileSync(join(root, 'out/index.html'), 'utf8')
    expect(home).toContain(`property='og:image' content='/art/card.gif?v=1&amp;x=2'`)
    expect(home).not.toContain('property="og:image"')
    expect(home).toContain(
      'name="twitter:image" content="https://example.org/art/card.gif?v=1&amp;x=2"',
    )
    expect(home).not.toContain('summary_large_image')
    expect(home).not.toContain('property="og:image:alt"')
    expect(home).toContain('property="og:image:type" content="image/gif"')
    expect(home).toContain('property="og:image:width" content="3"')
    expect(home).toContain('property="og:image:height" content="2"')
    expect(readFileSync(join(root, 'out/info.html'), 'utf8')).toContain(
      'property="og:image" content="/art/card.gif"',
    )
    const remote = readFileSync(join(root, 'out/remote.html'), 'utf8')
    expect(remote).toContain('name="twitter:image" content="https://example.invalid/remote.png"')
    expect(remote).not.toContain('og:image:width')
    expect(remote).not.toContain('og:image:type')
    expect(readFileSync(join(root, 'out/art/card.gif')).equals(gif)).toBe(true)
    expect(existsSync(join(root, '.fyrqo'))).toBe(false)
    expect(logs.at(-1)).toContain('local files verified 1')
  })

  test('aggregates missing, invalid, escaping and secondary local previews, or warns and skips', async () => {
    const first = page('<title>Missing</title>')
    const root = create({
      'out/index.html': first,
      'out/bad.html': page('<title>Corrupt</title>'),
      'out/og/bad.png': 'broken',
      'out/other.html': page(
        '<meta property="og:image" content="/outside.png"><meta name="twitter:image" content="/also.png">',
      ),
      'outside.png': 'outside',
    })
    symlinkSync(join(root, 'outside.png'), join(root, 'out/outside.png'))
    const paths = ['/', '/bad', '/other']
    await expect(files(root, paths)).rejects.toThrow(
      /missing \/og\/index.png[\s\S]*\/og\/bad.png[\s\S]*outside output[\s\S]*missing \/also.png/,
    )
    const logs: string[] = []
    expect(await files(root, paths, 'warn', logs)).toBe(0)
    expect(logs.join(' ')).toContain('invalid preview files')
    expect(readFileSync(join(root, 'out/index.html'), 'utf8')).toBe(first)
  })
})
