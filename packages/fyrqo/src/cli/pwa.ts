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
  PWA_KEEP_PERSONAL_PAGES,
  PWA_MANIFEST_PATH,
  PWA_MAX_BYTES,
  PWA_MAX_ENTRIES,
  PWA_OFFLINE,
  PWA_SCOPE,
  PWA_START_URL,
  SERVICE_WORKER_CACHE,
  SERVICE_WORKER_PATH,
} from '#config/defaults-media'
import { TRUSTED_TYPES_KEY } from '#config/keys'
import { slashHref, type TrailingSlash } from '#config/paths'
import { scriptJson } from '#config/text'
import type { ManifestIcon } from './icons.ts'
import {
  type LanguageRules,
  languageByCookie,
  serviceWorker,
  type WorkerOptions,
} from './pwa-worker.ts'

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
  /**
   * Also keep the pages that are one visitor's own (`Cache-Control: private`), so they open offline after a visit.
   * Default `false`. The risk: whoever has the device can read them without signing in, until a sign-out clears them.
   * A page with `no-store` is never kept.
   */
  keepPersonalPages?: boolean
  /** Visited pages kept at most, and as many of the files they show. The oldest go first. Default 100. */
  maxEntries?: number
  /** Bytes the visited pages take at most, and as many the files they show. Default 25 MB. */
  maxBytes?: number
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
    | (Required<Omit<OfflineConfig, 'fallback'>> & {
        fallback?: string
        path: string
        scope: string
      })
}

/**
 * The config's `pwa` with defaults (`name` from package.json); `undefined` when off. Pages are named as the app's
 * `trailingSlash` has them: the service worker keeps a page under the address that a visit asks for.
 */
export function resolvePwa(
  pwa: boolean | PwaConfig | undefined,
  defaults: { name?: string; lang?: string; trailingSlash?: TrailingSlash },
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
  const address = (page: string): string => slashHref(page, defaults.trailingSlash)
  const manifest: Record<string, unknown> = {
    id: o.id ?? startUrl,
    name,
    short_name: o.shortName ?? name,
    ...(o.description ? { description: o.description } : {}),
    start_url: address(startUrl),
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
            ...(off.fallback ? { fallback: address(off.fallback) } : {}),
            precache: (off.precache ?? [startUrl]).map(address),
            path,
            scope,
            cachePrefix: off.cachePrefix ?? SERVICE_WORKER_CACHE,
            keepPersonalPages: off.keepPersonalPages ?? PWA_KEEP_PERSONAL_PAGES,
            maxEntries: off.maxEntries ?? PWA_MAX_ENTRIES,
            maxBytes: off.maxBytes ?? PWA_MAX_BYTES,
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

/** Stands for the version of the caches while the worker is minified. */
const VERSION = '_cache_version_'

/**
 * The worker as browsers load it. They ask for it at every visit to see whether there is a new one, so it is small. The
 * version of its caches goes in last: the minifier picks its names by the letters it finds, and would write other code
 * for each version.
 */
export async function builtWorker(options: WorkerOptions): Promise<string> {
  const { cache, cachePrefix = SERVICE_WORKER_CACHE } = options
  const version = cache.slice(cachePrefix.length)
  const entry = join(import.meta.dir, 'sw.js')
  const code = serviceWorker({ ...options, cache: `${cachePrefix}${VERSION}` })
  const { outputs } = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: code },
    target: 'browser',
    // It is registered as a script, not as a module.
    format: 'iife',
    minify: true,
  })
  const built = (await outputs[0]?.text()) ?? code
  return `// Generated by Fyrqo (pwa in fyrqo.config.ts).\n${built.replaceAll(VERSION, version)}`
}

/** What `writePwa` has to know of the app beside its `pwa`. */
export interface PwaApp extends Pick<WorkerOptions, 'sessions'> {
  i18n?: LanguageRules | undefined
  assetsPrefix?: string
  /** Its files are copied over the build's. */
  publicDir?: string
}

/**
 * Writes the manifest and (unless `dev` or `offline: false`) the service worker into `clientDir`;
 * returns the tags for `<head>`.
 */
export async function writePwa(
  pwa: ResolvedPwa,
  icons: ManifestIcon[],
  clientDir: string,
  dev: boolean,
  { assetsPrefix = ASSETS_PREFIX, publicDir, sessions, i18n }: PwaApp = {},
): Promise<string> {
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
    const { path, scope, precache: listed, ...offline } = pwa.offline
    const assets = files(join(clientDir, assetsPrefix.slice(1, -1)), assetsPrefix).filter(
      (f) => !f.endsWith('.map'),
    )
    const precache = [...new Set([...listed, ...(offline.fallback ? [offline.fallback] : [])])]
    const options = {
      ...offline,
      precache,
      assetsPrefix,
      sessions: sessions ?? false,
      language: languageByCookie(i18n),
    }
    // The build's files name its cache: a new build gets a new one, and the old one goes when it activates. So
    // does the worker's own code: one that keeps less than the worker before it (a page marked `private`) must not
    // go on reading what that one stored.
    const rules = serviceWorker({ ...options, cache: '' })
    const cache = `${offline.cachePrefix}${Bun.hash(JSON.stringify([assets, precache, offline.fallback, rules])).toString(36)}`
    write(clientDir, path, await builtWorker({ ...options, cache }))
    head += registerScript(path, scope)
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
