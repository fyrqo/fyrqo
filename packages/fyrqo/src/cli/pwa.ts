/**
 * Progressive web app (`pwa` in the config): the web app manifest, and a service worker that keeps
 * the app working offline. Both are static files, so they work the same on every host and both
 * runtimes; the build adds their tags to `head`, which both runtimes render.
 */
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import {
  PWA_DISPLAY,
  PWA_MANIFEST_PATH,
  PWA_OFFLINE,
  PWA_SCOPE,
  PWA_START_URL,
  SERVICE_WORKER_CACHE,
  SERVICE_WORKER_PATH,
} from '#config/defaults-media'
import { TRUSTED_TYPES_KEY } from '#config/keys'
import { scriptJson } from '#config/text'
import type { ManifestIcon } from './icons.ts'

/** Offline behaviour of the service worker. */
export interface OfflineConfig {
  /** A page (path) shown when one that was never visited is opened offline, e.g. `/offline`. */
  fallback?: string
  /** Pages fetched when the app is installed, so they open offline before a visit. Default: the start URL. */
  precache?: string[]
  /**
   * Name prefix of the service worker's caches. Default `fyrqo-`. A new build deletes the older caches with this
   * prefix, so two apps on one origin (`/shop` and `/docs`) need a prefix each.
   */
  cachePrefix?: string
}

/** `pwa` in fyrqo.config.ts. Names follow the Web App Manifest, in camelCase. */
export interface PwaConfig {
  /** Default: `name` in package.json. */
  name?: string
  /** Under the icon on a home screen. Default: `name`. */
  shortName?: string
  description?: string
  /** Hex color of the browser UI around the app (also `<meta name="theme-color">`). */
  themeColor?: string
  /** Hex color of the splash screen while the app opens. */
  backgroundColor?: string
  /** Default `standalone`. */
  display?: 'fullscreen' | 'standalone' | 'minimal-ui' | 'browser'
  /** Default `/`. */
  startUrl?: string
  /** Default `/`. */
  scope?: string
  /** The app's identity across manifest changes. Default: the start URL. */
  id?: string
  /** More manifest members, as written in the manifest: `orientation`, `categories`, `shortcuts`, `screenshots`… */
  manifest?: Record<string, unknown>
  /** A service worker that keeps the app working offline. Default `true`; `false` writes none. */
  offline?: boolean | OfflineConfig
  /** Where the manifest is served. Default `/manifest.webmanifest`. */
  manifestPath?: string
  /** Where the service worker is served (its folder is its scope). Default `/sw.js`. */
  serviceWorker?: string
}

export interface ResolvedPwa {
  manifest: Record<string, unknown>
  manifestPath: string
  themeColor?: string
  offline:
    | false
    | { fallback?: string; precache: string[]; path: string; scope: string; cachePrefix: string }
}

/** The config's `pwa` with defaults (`name` from package.json); `undefined` when off. */
export function resolvePwa(
  pwa: boolean | PwaConfig | undefined,
  defaults: { name?: string; lang?: string },
): ResolvedPwa | undefined {
  if (!pwa) return undefined
  const o = pwa === true ? {} : pwa
  const name = o.name ?? defaults.name
  if (!name) throw new Error('pwa: set `name` (or a `name` in package.json)')
  const path = o.serviceWorker ?? SERVICE_WORKER_PATH
  const directory = path.slice(0, path.lastIndexOf('/') + 1)
  // A worker may control only its directory unless the host explicitly expands its scope.
  const scope =
    o.scope ?? (o.serviceWorker && directory && o.offline !== false ? directory : PWA_SCOPE)
  const startUrl = o.startUrl ?? (o.serviceWorker ? scope : PWA_START_URL)
  const manifest: Record<string, unknown> = {
    id: o.id ?? startUrl,
    name,
    short_name: o.shortName ?? name,
    ...(o.description ? { description: o.description } : {}),
    start_url: startUrl,
    scope,
    display: o.display ?? PWA_DISPLAY,
    ...(o.themeColor ? { theme_color: o.themeColor } : {}),
    ...(o.backgroundColor ? { background_color: o.backgroundColor } : {}),
    ...(defaults.lang ? { lang: defaults.lang } : {}),
    ...o.manifest,
  }
  const offline = o.offline ?? PWA_OFFLINE
  const off = offline === true ? {} : offline
  return {
    manifest,
    manifestPath: o.manifestPath ?? PWA_MANIFEST_PATH,
    ...(o.themeColor ? { themeColor: o.themeColor } : {}),
    offline:
      off === false
        ? false
        : {
            ...(off.fallback ? { fallback: off.fallback } : {}),
            precache: off.precache ?? [startUrl],
            path,
            scope,
            cachePrefix: off.cachePrefix ?? SERVICE_WORKER_CACHE,
          },
  }
}

/** Every file under `dir`, as URL paths under `base`. */
function files(dir: string, base: string): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  return entries.flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path, `${base}${name}/`) : [`${base}${name}`]
  })
}

/**
 * What a file surely loads, as the service worker reads it at install (embedded in it, tested here): root paths named
 * in HTML, static `import`/`export … from` in JS (not `import()` or plain strings: a chunk may list every lazy chunk of
 * the app), `url()` in CSS.
 */
export const SW_LOADS = {
  html: /["'(](\/[^"'()\s]+)["')]/g,
  js: /\b(?:import|export)\s*(?:[^"';()]*?\bfrom\s*)?["']([^"']+\.js)["']/g,
  css: /url\(\s*["']?([^"')]+)/g,
} as const

/**
 * Files from `public/` a page may name, precached with it: icons, images, fonts, the manifest. A link to another page
 * has no such extension, so pages are never precached by being linked.
 */
export const SW_STATIC_FILE = /\.(?:svg|png|ico|webp|avif|jpe?g|gif|woff2?|webmanifest)$/i

/**
 * The paths `text` (a page, script or stylesheet at `from`) surely loads: build files under `assetsPrefix`, and from a
 * page also the static files it names (`SW_STATIC_FILE`).
 */
export function swLoads(
  text: string,
  kind: keyof typeof SW_LOADS,
  from: string,
  assetsPrefix: string,
): string[] {
  const out: string[] = []
  for (const m of text.matchAll(SW_LOADS[kind])) {
    const ref = m[1]
    // A page's text may show what only looks like an address (`//[a-z]`).
    if (!ref || !URL.canParse(ref, new URL(from, 'http://x'))) continue
    const url = new URL(ref, new URL(from, 'http://x'))
    if (url.origin !== 'http://x') continue
    if (
      url.pathname.startsWith(assetsPrefix) ||
      (kind === 'html' && SW_STATIC_FILE.test(url.pathname))
    )
      out.push(url.pathname)
  }
  return out
}

/**
 * The service worker. At install it fetches the precache pages and the build files they load: those their HTML names,
 * then what those import statically (CSS `url()` too), never the whole build, which can be thousands of lazy chunks.
 * Build files (hashed, never changing) are then served from the cache, and cached on first use; pages come from the
 * network, with the last copy (or the fallback page) when offline. A cache that fails to answer falls back to the
 * network: the worker never fails a request the server can serve. Each build has its own cache; older ones go when
 * it activates.
 */
export function serviceWorker(o: {
  cache: string
  /** Older caches with this prefix are deleted when this one activates. Default `fyrqo-`. */
  cachePrefix?: string
  precache: string[]
  fallback?: string
  assetsPrefix: string
}): string {
  return `// Generated by Fyrqo (pwa in fyrqo.config.ts).
const CACHE = ${JSON.stringify(o.cache)}
const PREFIX = ${JSON.stringify(o.cachePrefix ?? SERVICE_WORKER_CACHE)}
const PRECACHE = ${JSON.stringify(o.precache)}
const FALLBACK = ${JSON.stringify(o.fallback ?? null)}
const ASSETS = ${JSON.stringify(o.assetsPrefix)}

// What a file loads for sure: build files named in HTML, static imports in JS (not import() or strings: a chunk may
// list every lazy chunk of the app), url() in CSS.
const LOADS = { html: ${SW_LOADS.html}, js: ${SW_LOADS.js}, css: ${SW_LOADS.css} }

const STATIC_FILE = ${SW_STATIC_FILE}

const loads = (text, kind, from) => {
  const out = []
  for (const m of text.matchAll(LOADS[kind])) {
    // A page's text may show what only looks like an address.
    if (!URL.canParse(m[1], new URL(from, self.location.origin))) continue
    const url = new URL(m[1], new URL(from, self.location.origin))
    if (url.origin !== self.location.origin) continue
    if (url.pathname.startsWith(ASSETS) || (kind === 'html' && STATIC_FILE.test(url.pathname))) out.push(url.pathname)
  }
  return out
}

// A copy that was reached through a redirect is stored as a plain answer: a browser refuses a redirected one for
// a visit, and offline the page would not open.
const put = (cache, request, response) =>
  cache.put(request, response.redirected ? new Response(response.body, response) : response).catch(() => undefined)

// One rule at install and afterwards: a page the app marked personal (no-store or private) is never kept.
const personal = (response) =>
  (response.headers.get('cache-control') || '')
    .split(',')
    .some((d) => /^(no-store|private)$/i.test(d.split('=')[0].trim()))
const storable = (response) => response.ok && response.type === 'basic' && !personal(response)

// A URL that turned personal loses the copies stored before, whatever request each was stored for.
const forget = (cache, request) => cache.delete(request, { ignoreVary: true }).catch(() => undefined)

// A page as the worker and the client router ask for it. A browser's visit lists more types in Accept, and wants
// the same representation: the page.
const asPage = (request) => {
  const headers = new Headers(typeof request === 'string' ? undefined : request.headers)
  headers.set('accept', 'text/html')
  return new Request(typeof request === 'string' ? new URL(request, self.location.origin) : request.url, { headers })
}

async function precache() {
  const cache = await caches.open(CACHE)
  const seen = new Set()
  let wave = PRECACHE
  while (wave.length) {
    const next = []
    await Promise.all(
      wave.filter((p) => !seen.has(p) && seen.add(p)).map(async (path) => {
        const kind = STATIC_FILE.test(path) ? '' : !path.startsWith(ASSETS) ? 'html' : path.endsWith('.js') ? 'js' : path.endsWith('.css') ? 'css' : ''
        // A page is asked for as a page: a URL that answers by Accept must not store its other representation.
        const request = kind === 'html' ? asPage(path) : path
        // One missing file must not leave the whole app without its worker.
        const response = await fetch(request).catch(() => undefined)
        if (response && response.ok && personal(response)) await forget(cache, request)
        if (!response || !storable(response)) return
        if (kind) next.push(...loads(await response.clone().text(), kind, path))
        await put(cache, request, response)
      }),
    )
    wave = next
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  )
})

const keep = (request, response) => {
  if (storable(response)) {
    const copy = response.clone()
    caches.open(CACHE).then((cache) => put(cache, request, copy), () => undefined)
  } else if (response.ok && personal(response)) {
    caches.open(CACHE).then((cache) => forget(cache, request), () => undefined)
  }
  return response
}

// Read from this app's cache only (the origin may hold another app's, or an older build's), and by the stored
// response's Vary. A cache that cannot answer (storage error, eviction) is a miss, never a failed request.
const cached = (request) =>
  caches
    .open(CACHE)
    .then((cache) => cache.match(request))
    .catch(() => undefined)

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith(ASSETS)) {
    event.respondWith(cached(request).then((hit) => hit || fetch(request).then((r) => keep(request, r))))
    return
  }
  const page = request.mode === 'navigate' || (request.headers.get('accept') || '').includes('text/html')
  // What a page loads from public/ (its icon, images, fonts, the manifest): current from the network, the last copy
  // offline. fetch() calls (destination '') are the app's data and stay with the network.
  const file = ['image', 'font', 'style', 'script', 'manifest'].includes(request.destination)
  if (!page && !file) return
  event.respondWith(
    fetch(request)
      .then((r) => keep(request, r))
      .catch(() =>
        cached(request)
          .then((hit) => hit || (page && cached(asPage(request))))
          .then((hit) => hit || (page && FALLBACK && cached(asPage(FALLBACK))))
          .then((hit) => hit || Response.error()),
      ),
  )
})
`
}

/**
 * The one inline script: registers the service worker once the page has loaded. A failed registration is caught: it
 * only means no offline copy yet, and leaving the page before it settles rejects it (Firefox: InvalidStateError).
 *
 * Under Trusted Types the browser takes a worker's address from a policy only. A page has one `fyrqo` policy
 * (`dom/trusted.ts`), and this script runs before the runtime: it makes that policy, with a rule that passes the
 * address of this worker and no other. Where the policy is refused or unknown, the address goes as it is.
 */
export function registerScript(path: string, scope: string): string {
  const key = scriptJson(Symbol.keyFor(TRUSTED_TYPES_KEY))
  return (
    `<script>if("serviceWorker"in navigator){const u=${scriptJson(path)};let p;` +
    `try{p=self[Symbol.for(${key})]=trustedTypes.createPolicy("fyrqo",{createHTML:h=>h,` +
    'createScriptURL(s){if(s===u)return s;throw TypeError(s)}})}catch{}' +
    'addEventListener("load",()=>navigator.serviceWorker' +
    `.register(p?p.createScriptURL(u):u,{scope:${scriptJson(scope)}}).catch(()=>{}))}</script>`
  )
}

/** Writes a file the app may want in a folder that nothing else has made yet. */
function write(clientDir: string, path: string, text: string): void {
  const file = join(clientDir, path.replace(/^\//, ''))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

/** What `writePwa` has to know of the app beside its `pwa`. */
export interface PwaApp {
  assetsPrefix?: string
  /** Its files are copied over the build's. */
  publicDir?: string
}

/**
 * Writes the manifest and (unless `dev` or `offline: false`) the service worker into `clientDir`;
 * returns the tags for `<head>`.
 */
export function writePwa(
  pwa: ResolvedPwa,
  icons: ManifestIcon[],
  clientDir: string,
  dev: boolean,
  { assetsPrefix = ASSETS_PREFIX, publicDir }: PwaApp = {},
): string {
  const manifest = {
    ...pwa.manifest,
    ...(icons.length > 0 && !pwa.manifest.icons ? { icons } : {}),
  }
  // A manifest of the app's own takes the place of this one, with icons or without.
  const own = publicDir !== undefined && existsSync(join(publicDir, pwa.manifestPath))
  if (!dev && !own && !manifest.icons && pwa.manifest.display !== 'browser')
    console.warn(
      "[fyrqo] `pwa` has no icon, so browsers do not offer to install the app. Set `icon` in fyrqo.config.ts, or `pwa: { display: 'browser' }` if the app only has to open offline.",
    )
  write(clientDir, pwa.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  let head = `<link rel="manifest" href="${pwa.manifestPath}">`
  if (pwa.themeColor) head += `<meta name="theme-color" content="${pwa.themeColor}">`
  // No worker in dev: it would serve old builds from its cache while you edit.
  if (pwa.offline && !dev) {
    const assets = files(join(clientDir, assetsPrefix.slice(1, -1)), assetsPrefix).filter(
      (f) => !f.endsWith('.map'),
    )
    const precache = [
      ...new Set([
        ...pwa.offline.precache,
        ...(pwa.offline.fallback ? [pwa.offline.fallback] : []),
      ]),
    ]
    const options = {
      cachePrefix: pwa.offline.cachePrefix,
      precache,
      ...(pwa.offline.fallback ? { fallback: pwa.offline.fallback } : {}),
      assetsPrefix,
    }
    // The build's files name its cache: a new build gets a new one, and the old one goes when it activates. So
    // does the worker's own code: one that keeps less than the worker before it (a page marked `private`) must not
    // go on reading what that one stored.
    const rules = serviceWorker({ ...options, cache: '' })
    const cache = `${pwa.offline.cachePrefix}${Bun.hash(JSON.stringify([assets, precache, pwa.offline.fallback, rules])).toString(36)}`
    write(clientDir, pwa.offline.path, serviceWorker({ ...options, cache }))
    head += registerScript(pwa.offline.path, pwa.offline.scope)
  }
  return head
}

/**
 * Generated `<head>` tags, without the kinds the app's own `head` already has (its favicon, its
 * manifest…): the app's own win.
 */
export function mergeHead(own: string, generated: string): string {
  const has = (re: RegExp): boolean => re.test(own)
  const tags = generated.match(/<(?:link|meta)[^>]*>|<script>[\s\S]*?<\/script>/g) ?? []
  const kept = tags.filter((tag) => {
    if (/rel="icon"/.test(tag)) return !has(/rel=["']?(?:shortcut )?icon\b/i)
    if (/rel="apple-touch-icon"/.test(tag)) return !has(/rel=["']?apple-touch-icon/i)
    if (/rel="manifest"/.test(tag)) return !has(/rel=["']?manifest/i)
    if (/name="theme-color"/.test(tag)) return !has(/name=["']?theme-color/i)
    return true
  })
  return own + kept.join('')
}
