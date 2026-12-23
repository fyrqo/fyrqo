import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isRecord } from '#config/guards'
import { TRUSTED_TYPES_KEY } from '#config/keys'
import { trustedHTML } from '#dom/trusted'
import type { ManifestIcon } from '../../src/cli/icons.ts'
import {
  type PwaConfig,
  registerScript,
  resolvePwa,
  serviceWorker,
  swLoads,
  writePwa,
} from '../../src/cli/pwa.ts'
import { scriptJson } from '../../src/config/text.ts'
import { buildApp, linkFyrqo, projects } from './fixtures/app.ts'

test('the worker precaches what a page loads: build files named in its HTML', () => {
  const html =
    '<link rel="stylesheet" href="/_fyrqo/app-1.css"><link rel="modulepreload" href="/_fyrqo/i-a.js">' +
    '<fyrqo-island data-url="/_fyrqo/i-b.js"></fyrqo-island><a href="/about">About</a>' +
    '<img src="https://cdn.example/_fyrqo/x.png"><div style="background:url(/_fyrqo/bg.webp)"></div>'
  expect(swLoads(html, 'html', '/docs/intro', '/_fyrqo/')).toEqual([
    '/_fyrqo/app-1.css',
    '/_fyrqo/i-a.js',
    '/_fyrqo/i-b.js',
    '/_fyrqo/bg.webp',
  ])
  // From public/: what the page shows (icon, image, manifest), not the pages it links to.
  const shell =
    '<link rel="icon" href="/favicon.svg"><link rel="manifest" href="/manifest.webmanifest">' +
    '<img src="/images/logo.png"><a href="/blog">Blog</a><a href="/blog/feed.xml">Feed</a>'
  expect(swLoads(shell, 'html', '/', '/_fyrqo/')).toEqual([
    '/favicon.svg',
    '/manifest.webmanifest',
    '/images/logo.png',
  ])
})

test('then what those import statically, never every lazy chunk a script names', () => {
  const js =
    'import{a as b}from"./c-shared.js";import"./c-side.js";export{x}from"../_fyrqo/c-re.js";' +
    'const lazy={dialog:()=>import("./c-dialog.js"),menu:"./c-menu.js"};'
  expect(swLoads(js, 'js', '/_fyrqo/i-a.js', '/_fyrqo/')).toEqual([
    '/_fyrqo/c-shared.js',
    '/_fyrqo/c-side.js',
    '/_fyrqo/c-re.js',
  ])
  // Minified across lines, and an import from outside the build files.
  expect(
    swLoads(
      'import {\n a\n} from "./c-m.js"\nimport "/vendor.js"',
      'js',
      '/_fyrqo/x.js',
      '/_fyrqo/',
    ),
  ).toEqual(['/_fyrqo/c-m.js'])
})

test('a page may show an address that is none: it stops neither the list nor the install', () => {
  const html = '<p>Match (//[a-z]+) or (//:80).</p><img src="/logo.png">'
  expect(swLoads(html, 'html', '/', '/_fyrqo/')).toEqual(['/logo.png'])
})

test('and the fonts and images a stylesheet uses', () => {
  const css =
    '@font-face{src:url(./inter.woff2) format("woff2")}.a{background:url("/_fyrqo/bg.png")}.b{background:url(data:image/png;base64,AA)}'
  expect(swLoads(css, 'css', '/_fyrqo/app-1.css', '/_fyrqo/')).toEqual([
    '/_fyrqo/inter.woff2',
    '/_fyrqo/bg.png',
  ])
})

test('the worker embeds the same rules, falls back to the network, and survives a missing file', () => {
  const sw = serviceWorker({ cache: 'fyrqo-1', precache: ['/'], assetsPrefix: '/_fyrqo/' })
  expect(() => new Function(sw)).not.toThrow()
  expect(sw).toContain('const LOADS = { html: /')
  // A cache read that throws is a miss; a failed precache fetch is skipped, not fatal.
  expect(sw).toContain('.then((cache) => cache.match(request))\n    .catch(() => undefined)')
  expect(sw).toContain('await fetch(request).catch(() => undefined)')
  expect(sw).not.toContain('addAll')
  // Files a page loads from public/ have a copy offline; the app's fetch() calls do not.
  expect(sw).toContain(
    "['image', 'font', 'style', 'script', 'manifest'].includes(request.destination)",
  )
})

test('install skips a precache page marked no-store, as the network path does', async () => {
  const sw = serviceWorker({
    cache: 'fyrqo-1',
    precache: ['/', '/about'],
    assetsPrefix: '/_fyrqo/',
  })
  const stored: string[] = []
  const listeners = new Map<string, (e: unknown) => void>()
  const self = {
    location: { origin: 'https://app.test' },
    addEventListener: (type: string, f: (e: unknown) => void) => listeners.set(type, f),
    skipWaiting: () => Promise.resolve(),
  }
  const caches = {
    open: async () => ({
      put: async (request: string | Request) =>
        void stored.push(typeof request === 'string' ? request : new URL(request.url).pathname),
      delete: async () => false,
    }),
  }
  // Same-origin responses, as a worker's fetch() gives them.
  const page = (cacheControl: string) => {
    const r = new Response('<p>page</p>', { headers: { 'cache-control': cacheControl } })
    Object.defineProperty(r, 'type', { value: 'basic' })
    return r
  }
  // A page is asked for as a page (a request with `Accept: text/html`).
  const fetch = async (input: string | Request) => {
    const path = typeof input === 'string' ? input : new URL(input.url).pathname
    return page(path === '/' ? 'private, no-store' : 'no-cache')
  }
  new Function('self', 'caches', 'fetch', sw)(self, caches, fetch)
  let installed: Promise<unknown> = Promise.resolve()
  listeners.get('install')?.({ waitUntil: (p: Promise<unknown>) => (installed = p) })
  await installed
  expect(stored).toEqual(['/about'])
})

test('activation deletes only the older caches with its own prefix (`pwa.offline.cachePrefix`)', async () => {
  // Two apps on one origin (`/shop` and `/docs`): each has its prefix, so neither deletes the other's cache.
  const activate = async (options: { cache: string; cachePrefix?: string }): Promise<string[]> => {
    const sw = serviceWorker({ ...options, precache: [], assetsPrefix: '/_fyrqo/' })
    const deleted: string[] = []
    const listeners = new Map<string, (e: unknown) => void>()
    const self = {
      location: { origin: 'https://app.test' },
      addEventListener: (type: string, f: (e: unknown) => void) => listeners.set(type, f),
      clients: { claim: () => Promise.resolve() },
    }
    const caches = {
      keys: async () => ['fyrqo-old', 'fyrqo-1', 'shop-old', 'shop-1', 'docs-1'],
      delete: async (key: string) => deleted.push(key) > 0,
    }
    new Function('self', 'caches', sw)(self, caches)
    let activated: Promise<unknown> = Promise.resolve()
    listeners.get('activate')?.({ waitUntil: (p: Promise<unknown>) => (activated = p) })
    await activated
    return deleted
  }
  expect(await activate({ cache: 'fyrqo-1' })).toEqual(['fyrqo-old'])
  expect(await activate({ cache: 'shop-1', cachePrefix: 'shop-' })).toEqual(['shop-old'])
  // The option reaches the worker from the config, with `fyrqo-` as its default.
  const offline = (pwa: PwaConfig) => resolvePwa(pwa, { name: 'Shop' })?.offline
  expect(offline({})).toMatchObject({ cachePrefix: 'fyrqo-' })
  expect(offline({ offline: { cachePrefix: 'shop-' } })).toMatchObject({ cachePrefix: 'shop-' })
})

test('a registration that fails (the page left before it settled) is not an uncaught error', async () => {
  const tag = registerScript('/sw.js', '/')
  expect(tag.startsWith('<script>') && tag.endsWith('</script>')).toBe(true)
  const code = tag.slice('<script>'.length, -'</script>'.length)
  let onLoad: (() => void) | undefined
  const navigator = {
    serviceWorker: {
      register: () => Promise.reject(new DOMException('not usable', 'InvalidStateError')),
    },
  }
  const unhandled: unknown[] = []
  const track = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', track)
  new Function('navigator', 'addEventListener', code)(navigator, (_: string, f: () => void) => {
    onLoad = f
  })
  onLoad?.()
  await new Promise((r) => setTimeout(r, 10))
  process.off('unhandledRejection', track)
  expect(onLoad).toBeDefined()
  expect(unhandled).toEqual([])
})

describe('under Trusted Types', () => {
  /** A browser that enforces them: it makes the policies of `allowed` once each, and registers a trusted URL only. */
  function browser(allowed: string[]) {
    class TrustedScriptURL {
      constructor(readonly url: string) {}
    }
    const made: string[] = []
    const registered: string[] = []
    let onLoad = () => {}
    const page = {
      trustedTypes: {
        createPolicy(
          name: string,
          rules: { createHTML(s: string): string; createScriptURL(s: string): string },
        ) {
          if (!allowed.includes(name) || made.includes(name)) throw new TypeError(name)
          made.push(name)
          return {
            createHTML: (s: string) => rules.createHTML(s),
            createScriptURL: (s: string) => new TrustedScriptURL(rules.createScriptURL(s)),
          }
        },
      },
      navigator: {
        serviceWorker: {
          async register(url: unknown, o: { scope: string }) {
            if (!(url instanceof TrustedScriptURL)) throw new TypeError('needs a TrustedScriptURL')
            registered.push(`${url.url} ${o.scope}`)
          },
        },
      },
      addEventListener: (_: string, f: () => void) => {
        onLoad = f
      },
    }
    const code = registerScript('/shop/sw.js', '/shop/').slice(
      '<script>'.length,
      -'</script>'.length,
    )
    new Function('self', ...Object.keys(page), code)(globalThis, ...Object.values(page))
    return { made, registered, load: () => onLoad() }
  }
  const KEY = TRUSTED_TYPES_KEY
  const before: unknown = Reflect.get(globalThis, KEY)
  beforeEach(() => void Reflect.deleteProperty(globalThis, KEY))
  afterAll(() => void Reflect.set(globalThis, KEY, before))

  test('the worker registers through the fyrqo policy, which the page goes on to use', () => {
    const page = browser(['fyrqo'])
    page.load()
    expect(page.registered).toEqual(['/shop/sw.js /shop/'])
    // The runtime takes the policy that is there. A second one of the name would be refused.
    expect(trustedHTML('<p>a</p>')).toBe('<p>a</p>')
    expect(page.made).toEqual(['fyrqo'])
  })

  test('the policy trusts the address of the worker and no other', () => {
    browser(['fyrqo'])
    const policy: unknown = Reflect.get(globalThis, KEY)
    const trust = (url: string): unknown =>
      isRecord(policy) && typeof policy.createScriptURL === 'function'
        ? policy.createScriptURL(url)
        : 'no policy'
    expect(trust('/shop/sw.js')).toMatchObject({ url: '/shop/sw.js' })
    for (const url of ['/shop/sw.js?x', '/sw.js', 'https://cdn.test/shop/sw.js', ''])
      expect(() => trust(url)).toThrow(TypeError)
  })

  test('a list without the name breaks no page: the browser reports it, nothing registers', () => {
    const page = browser(['mine'])
    expect(() => page.load()).not.toThrow()
    expect(page.made).toEqual([])
    expect(page.registered).toEqual([])
  })
})

test('a build says when browsers will not offer to install the app: it has no icon', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-pwa-'))
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const icon: ManifestIcon = { src: '/i.png', sizes: '192x192', type: 'image/png', purpose: 'any' }
  const warned = (pwa: PwaConfig, icons: ManifestIcon[] = [], dev = false): boolean => {
    warn.mockClear()
    const resolved = resolvePwa(pwa, { name: 'Shop' })
    if (resolved) writePwa(resolved, icons, dir, dev)
    return warn.mock.calls.some(([line]) => /`pwa` has no icon.*Set `icon`/.test(String(line)))
  }
  try {
    expect(warned({})).toBe(true)
    expect(warned({}, [icon])).toBe(false)
    expect(warned({ manifest: { icons: [icon] } })).toBe(false)
    // An app that only opens offline needs none, and dev says nothing on every change.
    expect(warned({ display: 'browser' })).toBe(false)
    expect(warned({}, [], true)).toBe(false)
  } finally {
    warn.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a build with its worker and its manifest in a folder, and with a manifest of the app’s own', async () => {
  const { create, remove } = projects()
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const app = (pwa: string, files: Record<string, string> = {}): string =>
    linkFyrqo(
      create({
        'fyrqo.config.ts': `import { sessions } from 'fyrqo/plugins'
        export default {
          i18n: { source: 'en', locales: ['en', 'es'], routing: 'none', detect: ['cookie'] },
          plugins: [sessions()],
          pwa: ${pwa},
        }`,
        'src/routes/+page.tsx': 'export default function Page() { return <p>Home</p> }',
        ...files,
      }),
    )
  const icon = () => warn.mock.calls.some(([line]) => String(line).includes('`pwa` has no icon'))
  try {
    const manifestPath = '/shop/app.webmanifest'
    const nested = `{ name: 'Shop', serviceWorker: '/shop/sw.js', manifestPath: '${manifestPath}' }`
    const { clientDir } = await buildApp(app(nested))
    const read = (path: string) => readFileSync(join(clientDir, path), 'utf8')
    expect(JSON.parse(read(manifestPath))).toMatchObject({ name: 'Shop', scope: '/shop/' })
    expect(read('/shop/sw.js')).toContain('const PRECACHE = ["/shop/"]')
    expect(icon()).toBe(true)
    warn.mockClear()
    const own = '{"name":"Mine","icons":[{"src":"/i.png","sizes":"512x512"}]}'
    const built = await buildApp(app(nested, { [`public${manifestPath}`]: own }))
    expect(readFileSync(join(built.clientDir, manifestPath), 'utf8')).toBe(own)
    expect(icon()).toBe(false)
  } finally {
    warn.mockRestore()
    remove()
  }
})

test('a path in the registration script cannot end the script tag', () => {
  const tag = registerScript('/x</script><script>alert(1)</script>.js', '/')
  expect(tag.indexOf('</script>')).toBe(tag.length - '</script>'.length)
  // JavaScript reads the escapes back as the same string.
  for (const value of ['/sw.js', '/a</script>b', '<!--', 'line\u2028sep'])
    expect(new Function(`return ${scriptJson(value)}`)()).toBe(value)
})

test('a worker in a folder defaults to that folder and preserves explicit scopes', () => {
  const nested = { serviceWorker: '/shop/sw.js', name: 'Shop' }
  expect(resolvePwa(nested, {})).toMatchObject({
    manifest: { scope: '/shop/', start_url: '/shop/' },
    offline: { path: '/shop/sw.js', scope: '/shop/' },
  })
  expect(resolvePwa({ ...nested, scope: '/' }, {})?.offline).toMatchObject({ scope: '/' })
})
