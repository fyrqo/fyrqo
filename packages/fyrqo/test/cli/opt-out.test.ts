import { afterAll, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { prerenderPages } from '../../src/cli/prerender.ts'
import { createServer } from '../../src/serve/server.ts'
import { buildApp, island, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** What one build of the fixture sends and writes. */
interface Seen {
  /** A page the server renders: an island that starts at once, two images, the stylesheet's font. */
  page: { headers: Headers; html: string }
  /** A hashed build file. */
  asset: Headers
  /** A file from `public/`. */
  file: Headers
  /** A `json()` answer. */
  api: Headers
  /** The status of a form posted to an endpoint from another site. */
  crossSitePost: number
  /** The status of `/api/ping/`, with its trailing slash. */
  slashed: number
  /** The route types were written. */
  types: boolean
}

/**
 * RFC 0020 §1, opt-out: everything Fyrqo does without being asked has a documented way to turn it off. Each entry is
 * one such thing: the option that turns it off (as the docs name it), the config that does, and how to see it. The
 * test builds the fixture with an empty config, where every one must show, and with all of them off, where none may.
 * Something new that Fyrqo does by default goes here with its switch; `docs/guide/config.md` lists the same rows.
 */
const OPT_OUTS: { does: string; option: string; shows: (s: Seen) => boolean }[] = [
  {
    does: 'A responsive viewport tag on every page',
    option: 'app.viewport',
    shows: (s) => s.page.html.includes('<meta name="viewport"'),
  },
  {
    does: 'Cross-document view transitions',
    option: 'app.viewTransitions',
    shows: (s) => s.page.html.includes('@view-transition'),
  },
  {
    does: 'Speculation Rules: links are fetched ahead',
    option: 'app.prerender',
    shows: (s) => s.page.html.includes('<script type="speculationrules">'),
  },
  {
    does: 'A `modulepreload` for each `client:load` island',
    option: 'app.islands.preload',
    shows: (s) => s.page.html.includes('rel="modulepreload"'),
  },
  {
    does: "A preload for the stylesheet's Latin fonts",
    option: 'fontPreloads',
    shows: (s) => s.page.html.includes('as="font"'),
  },
  {
    does: 'Fetch priority for the first large image of a page',
    option: 'images.priority',
    shows: (s) => s.page.html.includes('fetchpriority="high"'),
  },
  {
    does: 'Cross-site form posts refused with 403',
    option: 'app.csrf',
    shows: (s) => s.crossSitePost === 403,
  },
  {
    does: 'A 308 from a path with a trailing slash to the one without',
    option: 'app.trailingSlash',
    shows: (s) => s.slashed === 308,
  },
  {
    does: '`Last-Modified` (and 304) on static files',
    option: 'server.static.lastModified',
    shows: (s) => s.asset.has('last-modified') || s.file.has('last-modified'),
  },
  {
    does: '`Range` requests on static files',
    option: 'server.static.ranges',
    shows: (s) => s.asset.has('accept-ranges') || s.file.has('accept-ranges'),
  },
  {
    does: 'Route types written to the work folder',
    option: 'routes.types',
    shows: (s) => s.types,
  },
]

/**
 * RFC 0031 §2, opt-in: what changes a response only when the app asks. With an empty config none may show; with
 * its switch on, each must. `docs/guide/config.md` lists the same rows, with the line that turns each on.
 */
const OPT_INS: { does: string; option: string; shows: (s: Seen) => boolean }[] = [
  {
    does: 'A weak `ETag` (and 304) on pages and `json()` answers',
    option: 'app.etag',
    shows: (s) => s.page.headers.has('etag') && s.api.has('etag'),
  },
  {
    does: 'An `ETag` (and 304) on static files',
    option: 'server.static.etag',
    shows: (s) => s.asset.has('etag') && s.file.has('etag'),
  },
  {
    does: 'Compression of text responses',
    option: 'server.compression',
    // The island's code may be under `minBytes`; the page, the file and the answer are not.
    shows: (s) => [s.page.headers, s.file, s.api].every((h) => h.has('content-encoding')),
  },
  {
    does: '`X-Content-Type-Options: nosniff`',
    option: 'security.contentTypeOptions',
    shows: (s) =>
      [s.page.headers, s.asset, s.file, s.api].every((h) => h.has('x-content-type-options')),
  },
  {
    does: '`Referrer-Policy`',
    option: 'security.referrerPolicy',
    shows: (s) => [s.page.headers, s.asset, s.file, s.api].every((h) => h.has('referrer-policy')),
  },
]

/** Every entry of `OPT_OUTS` turned off, and every entry of `OPT_INS` turned on. */
const FLIPPED = `export default {
  app: { viewport: false, viewTransitions: false, prerender: false, etag: true, csrf: false, trailingSlash: 'ignore', islands: { preload: false } },
  fontPreloads: 0,
  images: { priority: false },
  server: { compression: true, static: { etag: true, lastModified: false, ranges: false } },
  security: { contentTypeOptions: 'nosniff', referrerPolicy: 'same-origin' },
  routes: { types: false },
}
`

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><rect width="800" height="400"/></svg>\n'

/** Builds the fixture with `config` and reads what it sends, through the production server. */
async function seen(config: string): Promise<Seen> {
  const root = create({
    'fyrqo.config.ts': config,
    'src/components/Cart.tsx': island(),
    'src/routes/+page.tsx': `import { Image } from 'fyrqo/image'
import { Cart } from '../components/Cart.tsx'
import hero from '../hero.svg'
export default function Home() {
  return (
    <main>
      <Image src={hero} alt="Hero" />
      <Cart client:load />
      <p>{'text '.repeat(300)}</p>
    </main>
  )
}
`,
    'src/hero.svg': SVG,
    'src/app.css':
      // A basic-Latin subset: the kind of font the build preloads.
      '@font-face {\n  font-family: Test;\n  src: url(./test.woff2) format("woff2");\n  unicode-range: U+0000-00FF;\n}\nbody {\n  font-family: Test;\n}\n',
    'src/test.woff2': 'f'.repeat(4096),
    'src/routes/api/ping/+server.ts':
      "import { json } from 'fyrqo/server'\nexport function GET() {\n  return json({ ok: true, pad: 'x'.repeat(3000) })\n}\nexport function POST() {\n  return json({ ok: true })\n}\n",
    'public/notes.txt': 'note\n'.repeat(400),
  })
  const result = await buildApp(root)
  await prerenderPages(result.serverEntry, result.clientDir, () => {})
  const entry: {
    default: { fetch(request: Request): Promise<Response> }
    serveOptions: { static?: Record<string, unknown> }
    manifest: { islands: Record<string, string> }
  } = await import(result.serverEntry)
  const server = createServer(entry.default, {
    ...entry.serveOptions,
    static: { ...entry.serveOptions.static, dir: result.clientDir },
  })
  const get = (path: string): Promise<Response> =>
    server.fetch(
      new Request(`http://localhost${path}`, {
        headers: { accept: 'text/html,*/*', 'accept-encoding': 'identity;q=0.1, gzip' },
      }),
    )
  const page = await get('/')
  const asset = Object.values(entry.manifest.islands)[0] ?? ''
  expect(asset).not.toBe('')
  const html = new TextDecoder().decode(
    page.headers.get('content-encoding') === 'gzip'
      ? Bun.gunzipSync(new Uint8Array(await page.arrayBuffer()))
      : await page.arrayBuffer(),
  )
  return {
    page: { headers: page.headers, html },
    asset: (await get(asset)).headers,
    file: (await get('/notes.txt')).headers,
    api: (await get('/api/ping')).headers,
    crossSitePost: (
      await server.fetch(
        new Request('http://localhost/api/ping', {
          method: 'POST',
          headers: {
            origin: 'https://elsewhere.example',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: 'a=1',
        }),
      )
    ).status,
    slashed: (await get('/api/ping/')).status,
    types: existsSync(join(root, '.fyrqo', 'types', 'routes.d.ts')),
  }
}

test('an empty config shows everything on by default and nothing opt-in; flipping each switch turns it round', async () => {
  const empty = await seen('export default {}\n')
  const flipped = await seen(FLIPPED)
  expect(OPT_OUTS.filter((o) => !o.shows(empty)).map((o) => o.option)).toEqual([])
  expect(OPT_INS.filter((o) => o.shows(empty)).map((o) => o.option)).toEqual([])
  expect(OPT_OUTS.filter((o) => o.shows(flipped)).map((o) => o.option)).toEqual([])
  expect(OPT_INS.filter((o) => !o.shows(flipped)).map((o) => o.option)).toEqual([])
}, 120_000)

test('the docs list every one of them with its switch', () => {
  const docs = readFileSync(join(import.meta.dir, '../../../../docs/guide/config.md'), 'utf8')
  const on = docs.slice(docs.indexOf('## On by default'), docs.indexOf('## Off by default'))
  const off = docs.slice(
    docs.indexOf('## Off by default'),
    docs.indexOf('## Defaults that are not options'),
  )
  expect(OPT_OUTS.filter((o) => !on.includes(`\`${o.option}`)).map((o) => o.option)).toEqual([])
  expect(OPT_INS.filter((o) => !off.includes(`\`${o.option}`)).map((o) => o.option)).toEqual([])
})
