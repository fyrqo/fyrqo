/**
 * The service worker of `pwa`, as text: what it stores for offline, whose, and how much of it. One static file, the same
 * on every host and both runtimes.
 */
import {
  PWA_KEEP_PERSONAL_PAGES,
  PWA_MAX_BYTES,
  PWA_MAX_ENTRIES,
  SERVICE_WORKER_CACHE,
} from '#config/defaults-media'
import { NAV_HEADER } from '#config/defaults-navigation'
import { neutralPages } from '#i18n/resolve'
import type { ResolvedI18n } from './config.ts'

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

export interface WorkerOptions {
  cache: string
  /** Older caches with this prefix are deleted when this one activates. Default `fyrqo-`. */
  cachePrefix?: string
  precache: string[]
  fallback?: string
  assetsPrefix: string
  /** `offline.keepPersonalPages`, `offline.maxEntries` and `offline.maxBytes` of the config. */
  keepPersonalPages?: boolean
  maxEntries?: number
  maxBytes?: number
  /** The app has `sessions()`: the server tells the client router when one ends. */
  sessions?: boolean
  /** Where a cookie says the language of a page (`languageByCookie`). */
  language?: LanguageAddresses | undefined
}

/** What of `i18n` says where a page gets its language from. */
export type LanguageRules = Pick<
  ResolvedI18n,
  'routing' | 'detect' | 'neutralPaths' | 'cookie' | 'domains' | 'queryParam'
>

/** The addresses that leave the language of their page to a cookie: those of `pages`, without `param`, on no host of `hosts`. */
interface LanguageAddresses {
  pages?: string
  param?: string
  hosts?: string[]
}

/**
 * Where the server names `Cookie` in `Vary` for the language of a page alone, which says nothing of the visitor. At every
 * other address that `Cookie` is the app's own.
 */
export function languageByCookie(i18n: LanguageRules | undefined): LanguageAddresses | undefined {
  if (!i18n?.cookie || !i18n.detect.includes('cookie')) return undefined
  if (i18n.routing === 'none') return {}
  if (i18n.routing === 'query') return { param: i18n.queryParam }
  if (i18n.routing === 'domain') return { hosts: Object.keys(i18n.domains) }
  // With `prefix`, an address without a language is a redirect.
  const pages = neutralPages(i18n)
  return pages ? { pages } : undefined
}

const settings = (o: WorkerOptions): string => `const CACHE = ${JSON.stringify(o.cache)}
const PREFIX = ${JSON.stringify(o.cachePrefix ?? SERVICE_WORKER_CACHE)}
const PRECACHE = ${JSON.stringify(o.precache)}
const FALLBACK = ${JSON.stringify(o.fallback ?? null)}
const ASSETS = ${JSON.stringify(o.assetsPrefix)}
const KEEP_PERSONAL = ${o.keepPersonalPages ?? PWA_KEEP_PERSONAL_PAGES}
// For the pages visited, and for the files they show. The oldest go first.
const MAX_ENTRIES = ${o.maxEntries ?? PWA_MAX_ENTRIES}
const MAX_BYTES = ${o.maxBytes ?? PWA_MAX_BYTES}
const SESSIONS = ${o.sessions ?? false}
const LANGUAGE = ${JSON.stringify(o.language ?? null)}
const NAV = ${JSON.stringify(NAV_HEADER)}

// What a file loads for sure: build files named in HTML, static imports in JS (not import() or strings: a chunk may
// list every lazy chunk of the app), url() in CSS.
const LOADS = { html: ${SW_LOADS.html}, js: ${SW_LOADS.js}, css: ${SW_LOADS.css} }

const STATIC_FILE = ${SW_STATIC_FILE}
`

/** Whose an answer is, and where copies are. */
const COPIES = String.raw`
// Beside CACHE (the precached pages and the code of the build): what was visited.
const PAGES = CACHE + '.pages'
const FILES = CACHE + '.files'
// Pages that are one visitor's, until they sign out. Only when the config says so.
const OWN = KEEP_PERSONAL && CACHE + '.personal'
// On a copy: its size in bytes and when it came, or that it was asked for without the visitor's cookies.
const MARK = 'x-fyrqo-copy'
const ANY = { ignoreVary: true }

// Read from the named caches only (the origin may hold another app's, or an older build's), and by the stored
// answer's Vary. A cache that cannot answer (storage error, eviction) is a miss, never a failed request.
const cached = async (request, names, options) => {
  for (const cacheName of names) {
    const hit = cacheName && (await caches.match(request, { ...options, cacheName }).catch(() => undefined))
    if (hit) return hit
  }
}

// A page as the worker and the client router ask for it. A browser's visit lists more types in Accept, and wants
// the same representation: the page. In Firefox it lists the visitor's languages too, which a request of the worker's
// own has only on its way to the server.
const asPage = (request) => {
  const headers = new Headers(typeof request === 'string' ? undefined : request.headers)
  headers.set('accept', 'text/html')
  headers.delete('accept-language')
  return new Request(typeof request === 'string' ? new URL(request, self.location.origin) : request.url, { headers })
}

const words = (value) => (value || '').toLowerCase().split(',').map((word) => word.split('=')[0].trim())

const isPage = ({ headers }) =>
  /^text\/html\b/i.test(headers.get('content-type') || '') &&
  !/^\s*attachment\b/i.test(headers.get('content-disposition') || '')

// Whether a page has its language from a cookie, because its address does not say it. The server adds that Cookie to
// Vary, and it says nothing of the visitor.
const languageCookie = (response) => {
  if (!LANGUAGE || !isPage(response)) return false
  const { pages, param, hosts } = LANGUAGE
  const { pathname, searchParams, host, hostname } = new URL(response.url)
  if (pages) return new RegExp(pages).test(pathname)
  return param ? !searchParams.has(param) : !hosts || (!hosts.includes(host) && !hosts.includes(hostname))
}

// Whose an answer is: everybody's, its visitor's, or nobody's to keep. One rule at install and afterwards.
const whose = (response) => {
  const rules = words(response.headers.get('cache-control'))
  const vary = words(response.headers.get('vary'))
  if (rules.includes('no-store') || vary.includes('*')) return 'nobody'
  if (rules.includes('private') || vary.includes('authorization')) return 'visitor'
  const cookies = vary.filter((name) => name === 'cookie').length
  return cookies > (languageCookie(response) ? 1 : 0) ? 'visitor' : 'everybody'
}

const complete = (response) => response.status === 200 && response.type === 'basic'
const forAll = (response) => complete(response) && whose(response) === 'everybody'

// An answer, or an error where there is none to count on: no network, or a server that is still starting.
const ask = async (request, init) => {
  const response = await fetch(request, init)
  if (response.status >= 500) throw new Error('[fyrqo] ' + response.url + ' answered ' + response.status)
  return response
}

// A copy is an answer of its own: a browser refuses one that was reached through a redirect for a visit.
const copyOf = (body, response, mark) => {
  const headers = new Headers(response.headers)
  headers.set(MARK, mark)
  return new Response(body, { headers })
}

// The page as somebody gets it who has never been here: no cookies, so its copy says nothing of the visitor.
const anonymous = async (url) => {
  const response = await ask(asPage(url), { credentials: 'omit', redirect: 'manual', cache: 'no-store' })
  if (forAll(response)) return copyOf(response.body, response, 'anonymous')
}
`

/** Install and activate: a version is stored completely before the one before it goes. */
const INSTALL = String.raw`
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

// The precache pages and the build files they load, wave by wave. One that does not arrive fails the install. A page
// that is not there (404), or not for everybody, is left out, and so is a picture that fails.
const precache = async (cache) => {
  const seen = new Set()
  let wave = PRECACHE
  while (wave.length) {
    const next = []
    await Promise.all(
      wave.filter((path) => !seen.has(path) && seen.add(path)).map(async (path) => {
        const asset = path.startsWith(ASSETS)
        const listed = PRECACHE.includes(path)
        const kind = STATIC_FILE.test(path) ? '' : !asset ? 'html' : path.endsWith('.js') ? 'js' : path.endsWith('.css') ? 'css' : ''
        // A page is asked for as a page: a URL that answers by Accept must not store its other representation.
        const request = kind === 'html' ? asPage(path) : path
        try {
          // This version's page, not one of the last version from the browser's own cache.
          const response = await ask(request, { cache: asset ? 'default' : 'no-cache' })
          const copy = forAll(response)
            ? response.redirected ? new Response(response.body, response) : response
            : kind === 'html' && complete(response) ? await anonymous(response.url) : undefined
          if (!copy) {
            if (listed) console.warn('[fyrqo] ' + path + ' is not kept for offline: it is not there, or not for everybody.')
            return
          }
          if (kind) next.push(...loads(await copy.clone().text(), kind, path))
          await cache.put(request, copy)
        } catch (error) {
          if (asset || listed) throw error
        }
      }),
    )
    wave = next
  }
}

const older = (name) => name.startsWith(PREFIX) && name !== CACHE && !name.startsWith(CACHE + '.')

// What was visited with the versions before goes when this one takes over. On a full disk it goes now, or there would
// never be room for a new version. Their start pages and their code stay: they are still in use.
const makeRoom = async () => {
  const visited = ({ url }) => {
    const { pathname } = new URL(url)
    return !CODE.test(pathname) && !PRECACHE.includes(pathname)
  }
  for (const name of (await caches.keys()).filter(older)) {
    const cache = await caches.open(name)
    await Promise.all((await cache.keys()).filter(visited).map((request) => cache.delete(request, ANY)))
  }
}

const install = async () => {
  const inUse = await caches.has(CACHE)
  const cache = await caches.open(CACHE)
  try {
    await precache(cache).catch(async (error) => {
      if (error.name !== 'QuotaExceededError') throw error
      await makeRoom()
      await precache(cache)
    })
  } catch (error) {
    // The version before goes on with all it has, and the browser tries this one again at a later visit.
    if (!inUse) await caches.delete(CACHE)
    throw error
  }
  await self.skipWaiting()
}

self.addEventListener('install', (event) => {
  event.waitUntil(install())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter(older).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  )
})
`

/** What an answer of the network means for the copies. */
const KEEP = String.raw`
// Copies come and go one after the other. An answer that was asked for before a sign-out (era) is not stored after
// it: it may be the page of the visitor who has left.
let turn = Promise.resolve()
const inTurn = (step) => (turn = turn.then(step).catch(() => undefined))
let era = 0
const signedOut = () => {
  era += 1
  return caches.delete(OWN)
}

const drop = async (name, request) => {
  if (name && (await caches.has(name))) await (await caches.open(name)).delete(request, ANY)
}

// The caches that grew since they were last looked through: a page may bring fifty pictures at once.
const grown = new Set()
const trim = async (name) => {
  if (!grown.delete(name) || !(await caches.has(name))) return
  const cache = await caches.open(name)
  const requests = await cache.keys()
  const copies = await cache.matchAll()
  const now = Date.now()
  // By their time, not by their place: in WebKit a new copy takes the place of the old one. (One from the future is of a
  // clock that was wrong: it counts as the oldest.)
  const all = requests.map((request, i) => {
    const [size, time] = copies[i].headers.get(MARK).split(' ').map(Number)
    return { request, size, time: time > now ? 0 : time }
  })
  all.sort((a, b) => a.time - b.time)
  let bytes = 0
  for (let i = all.length - 1, count = 1; i >= 0; i--, count++) {
    bytes += all[i].size
    if (count > MAX_ENTRIES || bytes > MAX_BYTES) await cache.delete(all[i].request)
  }
}

// The copy of an answer, with its size and time. None of one that is larger than all copies may be together: it is
// read no further, as it need not say its length, or have an end (the picture of a camera).
const sized = async (response) => {
  const parts = []
  let size = 0
  const reader = response.body?.getReader()
  for (let part; reader && !(part = await reader.read()).done; ) {
    parts.push(part.value)
    size += part.value.length
    if (size <= MAX_BYTES) continue
    // Not waited for: it ends when the page has read its part.
    reader.cancel().catch(() => undefined)
    return
  }
  return copyOf(new Blob(parts), response, size + ' ' + Date.now())
}

// The precached copy of a page that turns out to be its visitor's own: the page without their cookies takes its place.
const withoutVisitor = async (request, url) => {
  const start = await cached(request, [CACHE], ANY)
  if (!start || start.headers.get(MARK) === 'anonymous') return
  const copy = await anonymous(url)
  await inTurn(async () => {
    const cache = await caches.open(CACHE)
    await cache.delete(request, ANY)
    if (copy) await cache.put(request, copy)
  })
}

// The server says of an answer with the session's cookie that nobody keeps it, whatever the page says: also when it only
// goes on with a session. The next answer has no such cookie. A page that says so itself says it twice. (Where another
// session began, the page may be that of a link which works once.)
const twice = new Set()
const withCookie = (response) =>
  SESSIONS && !tells(response) && complete(response) && isPage(response) &&
  response.headers.get('cache-control') === 'private, no-store'
// Asked again only where it can help: this page has a copy, or others of the visitor's own have. In an app that changes
// the session at every request, none has.
const helps = async (request) => (OWN && (await caches.has(OWN))) || (await cached(request, [PAGES], ANY))

const keep = async (name, request, response, from) => {
  if (!withCookie(response)) twice.delete(request.url)
  else if (!twice.has(request.url) && (await helps(request))) {
    // (Without a second answer nothing is known, and the copy stays.)
    const next = await fetch(request)
    twice.add(request.url)
    return keep(name, request, next, from)
  }
  const { status, type } = response
  // A download is no page of the app, however it is opened: nothing of it is stored.
  const shown = complete(response) && (name === FILES || isPage(response))
  const away = type === 'opaqueredirect' || status === 401 || status === 403
  if (!shown && !away && status !== 404 && status !== 410) return
  const owner = shown ? whose(response) : 'nobody'
  const into = owner === 'everybody' ? name : owner === 'visitor' && name === PAGES && OWN
  const fits = !(Number(response.headers.get('content-length')) > MAX_BYTES)
  const copy = into && fits ? await sized(response.clone()).catch(() => undefined) : undefined
  await inTurn(async () => {
    // Where the visitor's own page was, everybody's is now, or the way to the sign-in: they have left.
    if (OWN && (away || owner === 'everybody') && (await cached(request, [OWN], ANY))) await signedOut()
    if (owner !== 'everybody') await drop(name, request)
    if (owner !== 'visitor') await drop(OWN, request)
    if (!copy || (into === OWN && from !== era)) return
    const cache = await caches.open(into)
    await cache.put(request, copy)
    grown.add(into)
  })
  // After those that wait already.
  if (grown.has(into)) await inTurn(() => trim(into))
  // (Where the address led to: a start page may redirect to its language.)
  if (shown && owner !== 'everybody') await withoutVisitor(request, response.url)
}

const store = (event, name, request, response, from) =>
  event.waitUntil(keep(name, request, response, from).catch(() => undefined))
`

/** What the app asks for. */
const VISITS = String.raw`
// Build files never change under their name. The code is kept as long as its build, pictures and the like within the
// limits.
const CODE = /\.(?:m?js|css|woff2?)$/

const asset = async (event) => {
  const { request } = event
  const hit = await cached(request, [CACHE, FILES])
  if (hit) return hit
  const response = await fetch(request)
  if (!CODE.test(new URL(request.url).pathname)) store(event, FILES, request, response, era)
  else if (complete(response)) {
    const copy = response.clone()
    event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined))
  }
  return response
}

// The server's word that the session ended or another one began, or that the browser is to forget this site or its
// cookies.
const tells = ({ headers }) =>
  headers.get(NAV) === 'session' || /"(?:cache|cookies|storage|\*)"/i.test(headers.get('clear-site-data') || '')

const visit = async (event, page) => {
  const from = era
  const request = page ? asPage(event.request) : event.request
  const response = await fetch(event.request).catch(() => undefined)
  if (response) {
    if (OWN && tells(response)) event.waitUntil(inTurn(signedOut))
    store(event, page ? PAGES : FILES, request, response, from)
    return response
  }
  // A page that is made ahead, for a link that is only pointed at, is no copy: the network may be back when the link is
  // opened. The browser says that it does so, and asks again then.
  const { headers, mode } = event.request
  if (page && /prefetch|prerender/i.test(headers.get('sec-purpose') || '')) return Response.error()
  const hit = await cached(request, page ? [OWN, PAGES, CACHE] : [FILES, CACHE])
  if (hit && (!page || mode === 'navigate')) return hit
  const copy = hit || (page && FALLBACK && (await cached(asPage(FALLBACK), [CACHE])))
  if (!copy) return Response.error()
  // An answer of its own has no address, so the page keeps the one that was asked for: a reload opens it once the
  // network is back. The client router does not say when it asks ahead, but keeps no page with no-store.
  const said = new Headers(copy.headers)
  said.set('cache-control', 'no-store')
  return new Response(copy.body, { headers: said })
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith(ASSETS)) return event.respondWith(asset(event))
  const page = request.mode === 'navigate' || (request.headers.get('accept') || '').includes('text/html')
  // The files a page shows (its icon, images, fonts, the manifest), told by a name with an extension: current from the
  // network, the last copy offline. fetch() calls (destination '') are the app's data and stay with the network.
  const file =
    ['image', 'font', 'style', 'script', 'manifest'].includes(request.destination) && /\.\w+$/.test(url.pathname)
  if (page || file) event.respondWith(visit(event, page))
})

// What may be a sign-out: see the answers to other requests than GET, where personal pages are kept.
if (OWN)
  self.addEventListener('fetch', (event) => {
    const { request } = event
    if (['GET', 'HEAD'].includes(request.method) || new URL(request.url).origin !== self.location.origin) return
    // The browser follows the answer to a form by itself and shows the worker nothing of it.
    if (request.mode === 'navigate') return event.waitUntil(inTurn(signedOut))
    const router = request.headers.has(NAV)
    // An upload is left alone: a page sees its progress only without a worker in between.
    const type = request.headers.get('content-type') || ''
    if (!router && type && !/^(?:text\/|application\/(?:json|x-www-form-urlencoded)\b)/i.test(type)) return
    event.respondWith(
      fetch(request).then((response) => {
        // A redirect that was followed hides what the answer before it said.
        const hidden = response.redirected && !(router && SESSIONS)
        if (hidden || tells(response)) event.waitUntil(inTurn(signedOut))
        return response
      }),
    )
  })
`

/**
 * The service worker. At install it stores the precache pages and the build files they load: those their HTML names,
 * then what those import statically (CSS `url()` too), never the whole build, which can be thousands of lazy chunks.
 * When one of them does not arrive, the install fails and the worker before goes on. Build files (hashed, never changing)
 * are then served from the cache, and cached on first use; pages come from the network, with the last copy (or the
 * fallback page) when offline. A cache that fails to answer falls back to the network: the worker never fails a request
 * the server can serve. Each build has its own caches; older ones go when it activates.
 */
export function serviceWorker(o: WorkerOptions): string {
  return [settings(o), COPIES, INSTALL, KEEP, VISITS].join('')
}
