import { join, normalize, sep } from 'node:path'
import {
  CACHE_IMMUTABLE,
  CACHE_REVALIDATE,
  INDEX_FILE,
  STATIC_DOTFILES,
  STATIC_ETAG,
  STATIC_HTML_EXTENSION,
  STATIC_LAST_MODIFIED,
  STATIC_RANGES,
  TRAILING_SLASH,
} from '#config/defaults'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import { applyHeaderRules } from '#config/headers'
import { noneMatch } from '#config/http'
import { trailingSlash } from '#config/paths'
import type { Files } from './files.ts'
import type { StaticOptions } from './types.ts'

export { noneMatch }

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
}

const extension = (path: string): string => {
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  return dot > slash ? path.slice(dot).toLowerCase() : ''
}

/** `W/"size-mtime"`: changes whenever the file does, without reading it. */
export function fileEtag(size: number, mtimeMs: number): string {
  return `W/"${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}"`
}

/**
 * RFC 9110 §13.1.5: `If-Range` holds for a strong ETag equal to this file's (a weak one never
 * does), or for a date equal to its `Last-Modified`.
 */
export function ifRangeHolds(value: string, tag: string, mtimeMs: number): boolean {
  const v = value.trim()
  if (v.startsWith('W/')) return false
  if (v.startsWith('"')) return !tag.startsWith('W/') && v === tag
  const date = Date.parse(v)
  return !Number.isNaN(date) && Math.floor(date / 1000) === Math.floor(mtimeMs / 1000)
}

/** RFC 9110 §14.1.2: a single `bytes=` range; `null` = serve the whole file, `'invalid'` = 416. */
export function parseRange(
  header: string,
  size: number,
): { start: number; end: number } | null | 'invalid' {
  const m = /^bytes=\s*(\d*)\s*-\s*(\d*)\s*$/.exec(header)
  // Several ranges, or another unit: sending the whole representation is allowed.
  if (!m) return null
  const [, a = '', b = ''] = m
  if (a === '' && b === '') return null
  if (a === '') {
    const suffix = Number(b)
    if (suffix === 0) return 'invalid'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(a)
  const end = b === '' ? size - 1 : Math.min(Number(b), size - 1)
  if (start >= size || end < start) return 'invalid'
  return { start, end }
}

/**
 * Serves a file from `options.dir` when one matches, or returns `null` for the app to handle.
 * `/` → `index.html`, `/about` → `about.html` (prerendered pages), hashed assets cached forever,
 * ETag / Last-Modified with 304, `Range` with 206/416, and no path traversal or dotfiles.
 */
export async function serveStatic(
  request: Request,
  options: StaticOptions,
  files: Files,
  served: (path: string) => boolean = () => true,
): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(request.url).pathname)
  } catch {
    return null
  }
  // A NUL byte can't be in a file name (and makes file APIs throw); `\` is a separator on Windows.
  if (pathname.includes('\0') || pathname.includes('\\')) return null
  // `app.trailingSlash`: a slash the app redirects goes to it; `always` and `ignore` find `/about/`'s page by
  // `/about`, and `always` sends a page asked for without its slash to the URL with it.
  const slash = trailingSlash(pathname, options.trailingSlash ?? TRAILING_SLASH)
  if (slash && 'redirect' in slash && pathname.endsWith('/')) return null
  const page = slash && 'path' in slash
  if (page) pathname = slash.path
  if (!(options.dotfiles ?? STATIC_DOTFILES) && /\/\./.test(pathname)) return null
  const index = options.index ?? INDEX_FILE
  const pretty = !extension(pathname) && (options.htmlExtension ?? STATIC_HTML_EXTENSION)
  const candidates =
    pathname === '/'
      ? index
        ? [`/${index}`]
        : []
      : !pretty
        ? page
          ? []
          : [pathname]
        : page
          ? [`${pathname}.html`]
          : [`${pathname}.html`, pathname]
  // No folder (a partial `serve.json` the host did not complete): no files to serve.
  if (!options.dir) return null
  const root = normalize(options.dir)
  for (const candidate of candidates) {
    const path = normalize(join(root, candidate))
    if (path !== root && !path.startsWith(root.endsWith(sep) ? root : root + sep)) return null
    // A prerendered page is a route: one the deployment's lists leave out is not served (the app answers 404).
    if (candidate.endsWith('.html') && !served(pagePath(candidate, index))) return null
    const info = await files.stat(path)
    if (!info) continue
    // `always`: a page asked for without its slash goes to the URL with it (the files themselves stay where they are),
    // the path as the request wrote it (still encoded).
    if (slash && 'redirect' in slash && candidate !== pathname) {
      const url = new URL(request.url)
      return new Response(null, {
        status: 308,
        headers: { location: `/${url.pathname.replace(/^[/\\]+/, '')}/${url.search}` },
      })
    }
    return respond(request, path, info, pathname, options, files)
  }
  return null
}

/** The route path of a prerendered page's file: `/about.html` → `/about`, `/blog/index.html` → `/blog`. */
function pagePath(file: string, index: string | false): string {
  const path = index && file.endsWith(`/${index}`) ? file.slice(0, -index.length) : file
  return path.replace(/\.html$/, '').replace(/(.)\/$/, '$1') || '/'
}

const CACHE_DEFAULT: ReadonlySet<string> = new Set(['cache-control'])

function respond(
  request: Request,
  path: string,
  info: { size: number; mtimeMs: number },
  pathname: string,
  options: StaticOptions,
  files: Files,
): Response {
  const ext = extension(path)
  const prefix = options.immutablePrefix ?? ASSETS_PREFIX
  // Each validator can be turned off (`server.static.etag`, `lastModified`): then its header is not sent and its
  // request header is not answered.
  const tag = (options.etag ?? STATIC_ETAG) ? fileEtag(info.size, info.mtimeMs) : undefined
  const dated = options.lastModified ?? STATIC_LAST_MODIFIED
  const headers = new Headers({
    'content-type': options.types?.[ext] ?? TYPES[ext] ?? 'application/octet-stream',
    'cache-control': pathname.startsWith(prefix)
      ? (options.immutableCacheControl ?? CACHE_IMMUTABLE)
      : (options.cacheControl ?? CACHE_REVALIDATE),
  })
  if (tag) headers.set('etag', tag)
  if (dated) headers.set('last-modified', new Date(info.mtimeMs).toUTCString())
  // `security` and `headers` from the config; the cache-control above is a default they may replace.
  applyHeaderRules(headers, pathname, options.headers ?? [], CACHE_DEFAULT)
  const inm = tag ? request.headers.get('if-none-match') : null
  const ims = dated ? request.headers.get('if-modified-since') : null
  const unchanged =
    inm && tag
      ? noneMatch(inm, tag)
      : ims !== null && Math.floor(info.mtimeMs / 1000) <= Math.floor(Date.parse(ims) / 1000)
  if (unchanged) return new Response(null, { status: 304, headers })

  const ranges = options.ranges ?? STATIC_RANGES
  if (ranges) headers.set('accept-ranges', 'bytes')
  // Ranges are for GET only (RFC 9110 §14.2): HEAD describes the whole file.
  const rangeHeader = ranges && request.method === 'GET' ? request.headers.get('range') : null
  // If-Range: only honour the range when the client's copy is this version.
  const ifRange = request.headers.get('if-range')
  // Against the validators that are on: one that is off never holds, so the whole file is sent.
  const holds = (value: string): boolean =>
    /^\s*(?:W\/|")/.test(value)
      ? tag !== undefined && ifRangeHolds(value, tag, info.mtimeMs)
      : dated && ifRangeHolds(value, '', info.mtimeMs)
  const range =
    rangeHeader && (ifRange === null || holds(ifRange)) ? parseRange(rangeHeader, info.size) : null
  if (range === 'invalid') {
    headers.set('content-range', `bytes */${info.size}`)
    return new Response(null, { status: 416, headers })
  }
  const start = range ? range.start : 0
  const end = range ? range.end : info.size - 1
  headers.set('content-length', String(end - start + 1))
  if (range) headers.set('content-range', `bytes ${start}-${end}/${info.size}`)
  const body = request.method === 'HEAD' ? null : files.body(path, start, end)
  return new Response(body, { status: range ? 206 : 200, headers })
}
