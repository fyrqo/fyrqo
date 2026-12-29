import { join, normalize, sep } from 'node:path'
import { pathnameOf } from '#config/address'
import { fileAnswers } from '#config/at-once'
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
import { fileEtag, ifRangeHolds, parseRange } from '#config/download'

export { fileEtag, ifRangeHolds, parseRange }

import { applyHeaderRules } from '#config/headers'
import { noneMatch } from '#config/http'
import { firstOf, type Maybe, thenOver, whenHere } from '#config/maybe'
import {
  builtAddress,
  canonicalPath,
  fileFor,
  isHidden,
  type PageFile,
  trailingSlash,
} from '#config/paths'
import type { Files, OpenFile } from './files.ts'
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

/** An address without an ending, an escape or a last slash: one name, and that with `.html`, are all it can be. */
const UNENDING = /^(?:\/[^/.%\\]+)+$/

/** Whether the names of the files say that `path` is none of them, whatever is asked for there. */
const isNoFile = (path: string, files: Files): boolean =>
  (files.lacks?.(path) ?? (files.has?.(path) === false && !files.has(`${path}.html`))) &&
  UNENDING.test(path)

/**
 * Serves a file from `options.dir` when one matches, or returns `null` for the app to handle.
 * `/` → `index.html`, `/about` → `about.html` (prerendered pages), hashed assets cached forever,
 * ETag / Last-Modified with 304, `Range` with 206/416, and no path traversal or dotfiles.
 */
export function answerFile(
  request: Request,
  options: StaticOptions,
  files: Files,
  page: (address: string) => PageFile | null = (path) => ({ path }),
): Maybe<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const written = pathnameOf(request.url)
  // Most addresses of an app are no file's, and the names it has say so.
  if (isNoFile(written, files)) return null
  let pathname = written
  if (written.includes('%'))
    try {
      pathname = decodeURIComponent(written)
    } catch {
      return null
    }
  // A NUL byte can't be in a file name (and makes file APIs throw); `\` is a separator on Windows.
  if (pathname.includes('//') || pathname.split('/').some((p) => p === '..' || p === '.'))
    return null
  if (pathname.includes('\0') || pathname.includes('\\')) return null
  // `app.trailingSlash`: a slash the app redirects goes to it; `always` and `ignore` find `/about/`'s page by
  // `/about`, and `always` sends a page asked for without its slash to the URL with it.
  const mode = options.trailingSlash ?? TRAILING_SLASH
  const slash = trailingSlash(pathname, mode)
  if (slash && 'redirect' in slash && pathname.endsWith('/')) return null
  const slashed = slash && 'path' in slash
  if (slashed) pathname = slash.path
  if (!(options.dotfiles ?? STATIC_DOTFILES) && isHidden(pathname)) return null
  const index = options.index ?? INDEX_FILE
  // A name with an ending is a file's: the disk says whether it is there now.
  const ending = extension(pathname) !== ''
  const pretty = !ending && (options.htmlExtension ?? STATIC_HTML_EXTENSION)
  const candidates =
    pathname === '/'
      ? index
        ? [`/${index}`]
        : []
      : !pretty
        ? slashed
          ? []
          : [pathname]
        : slashed
          ? [`${pathname}.html`]
          : [`${pathname}.html`, pathname]
  // The address as the app reads it. The build keeps some characters escaped in a file name (`/a%3Ab` →
  // `a%3Ab.html`): that file comes before one with the character itself.
  const address = written.includes('%') ? canonicalPath(written, mode) : undefined
  if (address !== undefined)
    for (const ending of [...(slashed ? [] : [false]), ...(pretty ? [true] : [])]) {
      const built = `/${fileFor(address, ending)}`
      if (!candidates.includes(built)) candidates.unshift(built)
    }
  const asked = address && pagePath(address, index)
  // No folder (a partial `serve.json` the host did not complete): no files to serve.
  if (!options.dir) return null
  const root = normalize(options.dir)
  const { endpoints = {} } = options
  // Who has a copy seldom gets the file: its date is enough. For all others it is opened at once.
  const { headers } = request
  const asksOnly =
    request.method === 'HEAD' || headers.has('if-none-match') || headers.has('if-modified-since')
  const look = (path: string): Maybe<Found | null> =>
    asksOnly ? files.stat(path) : files.open(path)
  // `null` ends the search: no other name is looked for, and the app answers.
  const send = async (candidate: string, path: string, info: Found): Promise<Response | null> => {
    // A prerendered endpoint's file, whatever it is called: a route, with the headers of its answer.
    const endpoint = Object.hasOwn(endpoints, candidate) ? endpoints[candidate] : undefined
    const isPage = !endpoint && candidate.endsWith('.html')
    const name = isPage ? pagePath(candidate, index) : candidate
    const own = address === undefined ? name : builtAddress(name)
    // A prerendered page is a route: one the deployment's lists leave out is not served (the app answers 404),
    // however its address is spelled.
    const known = isPage || pretty || endpoint ? page(own) : undefined
    if (known === null || (known && asked && asked !== own && !page(asked))) return null
    // `always`: a page asked for without its slash goes to the URL with it (the files themselves stay where they are),
    // the path as the request wrote it (still encoded).
    if (isPage && slash && 'redirect' in slash)
      return new Response(null, {
        status: 308,
        headers: {
          location: `/${written.replace(/^[/\\]+/, '')}/${new URL(request.url).search}`,
        },
      })
    // A page's file in the reader's language, beside its own (`about.es.html`). One the build did not write is the
    // app's to render.
    const { locale, vary = [], noStore }: Partial<PageFile> = (isPage && known) || {}
    const file = locale ? path.replace(/html$/, `${locale}.html`) : path
    const found = locale ? await look(file) : info
    if (!found) return null
    // A header rule names a file as it is called, by its address, or by its page's path.
    const route = known?.path ?? name
    const names = own === name && route === name ? name : [name, own, route]
    const response = await respond(request, file, found, names, options, files, {
      locale,
      endpoint,
    })
    close(found)
    if (!response) return null
    for (const field of vary) response.headers.append('vary', field)
    if (noStore) response.headers.set('cache-control', 'private, no-store')
    return response
  }
  const found = firstOf(candidates, (candidate) => {
    if (!ending && files.has?.(candidate) === false) return undefined
    const path = normalize(join(root, candidate))
    if (path !== root && !path.startsWith(root.endsWith(sep) ? root : root + sep)) return null
    return whenHere(look(path), (info) =>
      info ? send(candidate, path, info).finally(() => close(info)) : undefined,
    )
  })
  return whenHere(found, (response) => response ?? null)
}

/** `answerFile` for callers that expect a promise. */
export const serveStatic = async (...of: Parameters<typeof answerFile>): Promise<Response | null> =>
  answerFile(...of)

/** The route path of a prerendered page's file: `/about.html` → `/about`, `/blog/index.html` → `/blog`. */
function pagePath(file: string, index: string | false): string {
  const path = index && file.endsWith(`/${index}`) ? file.slice(0, -index.length) : file
  return path.replace(/\.html$/, '').replace(/(.)\/$/, '$1') || '/'
}

/** What is known of a file: its size and date, or all of it. */
type Found = { size: number; mtimeMs: number } | OpenFile

const close = (found: Found): void => {
  if ('close' in found) found.close()
}

const CACHE_DEFAULT: ReadonlySet<string> = new Set(['cache-control'])

/** The headers a prerendered endpoint's answer had. */
type Own = Readonly<Record<string, string>>

function respond(
  request: Request,
  path: string,
  info: Found,
  names: string | readonly string[],
  options: StaticOptions,
  files: Files,
  { locale, endpoint = {} }: { locale?: string | undefined; endpoint?: Own | undefined },
): Maybe<Response | null> {
  const ext = extension(path)
  const prefix = options.immutablePrefix ?? ASSETS_PREFIX
  // Each validator can be turned off (`server.static.etag`, `lastModified`): then its header is not sent and its
  // request header is not answered.
  let tag = (options.etag ?? STATIC_ETAG) ? fileEtag(info.size, info.mtimeMs) : undefined
  // One address, a file per language: two of them can have the same size and date.
  if (tag && locale) tag = tag.replace(/"$/, `-${locale}"`)
  const dated = options.lastModified ?? STATIC_LAST_MODIFIED
  const headers = new Headers({
    'content-type': options.types?.[ext] ?? TYPES[ext] ?? 'application/octet-stream',
    'cache-control': (typeof names === 'string' ? names : names[0])?.startsWith(prefix)
      ? (options.immutableCacheControl ?? CACHE_IMMUTABLE)
      : (options.cacheControl ?? CACHE_REVALIDATE),
    ...endpoint,
  })
  if (tag) headers.set('etag', tag)
  if (dated) headers.set('last-modified', new Date(info.mtimeMs).toUTCString())
  // `security` and `headers` from the config; the cache-control above is a default they may replace.
  const defaults = endpoint['cache-control'] === undefined ? CACHE_DEFAULT : undefined
  applyHeaderRules(headers, names, options.headers ?? [], defaults)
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
  const init = { status: range ? 206 : 200, headers }
  if (request.method === 'HEAD') return new Response(null, init)
  return whenHere('body' in info ? info : files.open(path), (file) => {
    if (!file) return null
    // Another file has the name since `stat`: what this one is, its own size and date say.
    if (file.size !== info.size || file.mtimeMs !== info.mtimeMs)
      return thenOver(
        () => respond(request, path, file, names, options, files, { locale, endpoint }),
        () => file.close(),
      )
    return whenHere(file.body(start, end), (body) => {
      const response = new Response(body, init)
      if (!range)
        fileAnswers.set(response, {
          name: path.slice(normalize(`${options.dir}/`).length - 1),
          tag: fileEtag(info.size, info.mtimeMs),
        })
      return response
    })
  })
}
