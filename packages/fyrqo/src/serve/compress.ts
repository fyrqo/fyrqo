import { promisify } from 'node:util'
import {
  brotliCompress,
  brotliCompressSync,
  constants,
  createBrotliCompress,
  createGzip,
  gzip,
  gzipSync,
} from 'node:zlib'
import {
  BROTLI_QUALITY,
  BROTLI_QUALITY_STATIC,
  COMPRESS_CACHE_ENTRIES,
  COMPRESS_CACHE_ENTRY_BYTES,
  COMPRESS_COPY_BYTES,
  COMPRESS_COPY_RUNS,
  COMPRESS_COPY_WAIT,
  COMPRESS_ENCODINGS,
  COMPRESS_MIN_BYTES,
  COMPRESSIBLE,
  GZIP_LEVEL,
  GZIP_LEVEL_STATIC,
} from '#config/defaults'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import { varyWith } from '#config/http'
import { bodies } from '#router/codecs'
import { Capacity } from './capacity.ts'
import type { CompressionOptions } from './types.ts'

type Encoding = 'br' | 'gzip'

const brotli = promisify(brotliCompress)
const gzipped = promisify(gzip)

/** RFC 9110 §12.5.3: highest client weight, breaking ties in server preference order. */
export function negotiate(accept: string, offered: readonly Encoding[]): Encoding | null {
  const q = new Map<string, number>()
  for (const part of accept.split(',')) {
    const [name = '', ...params] = part.trim().toLowerCase().split(';')
    const qp = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
    const value = qp?.slice(2) ?? '1'
    q.set(name.trim(), /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0)
  }
  let best: Encoding | null = null
  let highest = 0
  for (const e of offered) {
    const weight = q.get(e) ?? q.get('*') ?? 0
    if (weight > highest) {
      best = e
      highest = weight
    }
  }
  return highest < (q.get('identity') ?? 0) ? null : best
}

function noTransform(headers: Headers): boolean {
  return /(?:^|,)\s*no-transform\s*(?:,|$)/i.test(headers.get('cache-control') ?? '')
}

export interface Compressor {
  compress(request: Request, response: Response, immutablePrefix?: string): Promise<Response>
}

/** Compresses text responses: streams chunk by chunk (flushed), small bodies are left alone. */
export function compressor(options: CompressionOptions = {}): Compressor {
  const offered = options.encodings ?? [...COMPRESS_ENCODINGS]
  const types =
    options.types instanceof RegExp ? options.types : new RegExp(options.types ?? COMPRESSIBLE)
  const minBytes = options.minBytes ?? COMPRESS_MIN_BYTES
  const brDynamic = options.brotliQuality?.dynamic ?? BROTLI_QUALITY
  const brStatic = options.brotliQuality?.static ?? BROTLI_QUALITY_STATIC
  const gzDynamic = options.gzipLevel?.dynamic ?? GZIP_LEVEL
  const gzStatic = options.gzipLevel?.static ?? GZIP_LEVEL_STATIC
  const max = options.cacheEntries ?? COMPRESS_CACHE_ENTRIES
  // More copies may take more memory, fewer never less than the default ones: a few large files still fit.
  const maxBytes = Math.max(max, COMPRESS_CACHE_ENTRIES) * COMPRESS_CACHE_ENTRY_BYTES
  const cache = new Map<string, Uint8Array<ArrayBuffer>>()
  let bytes = 0

  /** Keeps a copy. The oldest ones make room for it. */
  const keep = (key: string, copy: Uint8Array<ArrayBuffer>): void => {
    if (copy.length > maxBytes) return
    for (const [old, { length }] of cache) {
      if (cache.size < max && bytes + copy.length <= maxBytes) break
      cache.delete(old)
      bytes -= length
    }
    cache.set(key, copy)
    bytes += copy.length
  }

  const quality = (value: number) => ({ params: { [constants.BROTLI_PARAM_QUALITY]: value } })
  const now = (raw: Uint8Array, encoding: Encoding): Uint8Array<ArrayBuffer> =>
    new Uint8Array(
      encoding === 'br'
        ? brotliCompressSync(raw, quality(brDynamic))
        : gzipSync(raw, { level: gzDynamic }),
    )

  /** The copies on their way: whoever asks for one meanwhile waits for it. */
  const making = new Map<string, Promise<Uint8Array<ArrayBuffer> | undefined>>()
  const turns = new Capacity(0, Number.POSITIVE_INFINITY)
  turns.setLimit(COMPRESS_COPY_RUNS)
  /** Makes a file's copy beside the requests: at the best quality it takes long, and the next visitors get it too. */
  const make = (key: string, file: Promise<Uint8Array>, encoding: Encoding) => {
    const made = (async () => {
      const raw = await file
      if (raw.byteLength < minBytes) return
      await turns.admit()
      try {
        const copy = new Uint8Array(
          encoding === 'br'
            ? await brotli(raw, quality(brStatic))
            : await gzipped(raw, { level: gzStatic }),
        )
        keep(key, copy)
        return copy
      } finally {
        turns.release()
      }
    })()
      .catch(() => undefined)
      .finally(() => making.delete(key))
    making.set(key, made)
    return made
  }

  return {
    async compress(request, response, immutablePrefix = ASSETS_PREFIX) {
      if (
        response.status === 206 ||
        response.status === 204 ||
        response.headers.has('content-encoding') ||
        noTransform(request.headers) ||
        noTransform(response.headers) ||
        !types.test(response.headers.get('content-type') ?? '')
      )
        return response
      const encoding = negotiate(request.headers.get('accept-encoding') ?? '', offered)
      if (!encoding) return withVary(response)
      const length = response.headers.get('content-length')
      if (length !== null && Number(length) < minBytes) return withVary(response)
      if (response.status === 304 || request.method === 'HEAD') {
        if (response.body) void response.body.cancel().catch(() => {})
        return encoded(response, null, encoding)
      }
      if (!response.body) return response
      const path = filePath(request.url)
      const large = Number(length) > COMPRESS_COPY_BYTES
      const key =
        max > 0 && !large && path.startsWith(immutablePrefix)
          ? cacheKey(request, response, encoding, path)
          : null
      // Do not wait for an unknown-length stream to end, even without a proxy buffering hint.
      if (large || (length === null && key === null && !bodies.has(response)))
        return encoded(
          response,
          streamCompress(response.body, encoding, brDynamic, gzDynamic),
          encoding,
        )
      let read: Promise<Uint8Array<ArrayBuffer>> | undefined
      const file = () => {
        read ??= response.arrayBuffer().then((bytes) => new Uint8Array(bytes))
        return read
      }
      if (key) {
        const copy = cache.get(key) ?? (await soon(making.get(key) ?? make(key, file(), encoding)))
        if (copy) {
          if (!read) await response.body.cancel().catch(() => {})
          return encoded(response, copy, encoding)
        }
      }
      const raw = await file()
      if (raw.byteLength < minBytes) return withVary(new Response(raw, response))
      return encoded(response, now(raw, encoding), encoding)
    },
  }
}

/** What `copy` gives, when it is there in time. It never fails. */
const soon = <T>(copy: Promise<T>): Promise<T | undefined> =>
  new Promise((resolve) => {
    const late = setTimeout(() => resolve(undefined), COMPRESS_COPY_WAIT)
    void copy.then((made) => {
      clearTimeout(late)
      resolve(made)
    })
  })

/** The path as the file server reads it: another spelling (`/_fyrqo/%61pp.js`) is the same file. */
function filePath(url: string): string {
  const { pathname } = new URL(url)
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

/**
 * The cache key of a response that may be shared, or `null`: a versioned or explicitly immutable GET, and
 * nothing private to one client (no `Set-Cookie`, no `no-store` or `private`).
 */
function cacheKey(
  request: Request,
  response: Response,
  encoding: Encoding,
  path: string,
): string | null {
  const tag = response.headers.get('etag')
  if (
    request.method !== 'GET' ||
    response.status !== 200 ||
    (!tag && !/\bimmutable\b/i.test(response.headers.get('cache-control') ?? '')) ||
    response.headers.has('set-cookie') ||
    /\b(?:no-store|private)\b/i.test(response.headers.get('cache-control') ?? '')
  )
    return null
  return `${encoding}:${path}:${tag}`
}

function withVary(response: Response): Response {
  const vary = varyWith(response.headers.get('vary'), 'accept-encoding')
  if (vary === null) return response
  try {
    response.headers.set('vary', vary)
    return response
  } catch {
    const copy = new Response(response.body, response)
    copy.headers.set('vary', vary)
    return copy
  }
}

function encoded(response: Response, body: BodyInit | null, encoding: Encoding): Response {
  const headers = new Headers(response.headers)
  headers.set('content-encoding', encoding)
  headers.delete('content-length')
  // Strong ETags name exact bytes; the encoded body is different bytes (RFC 9110 §8.8.3).
  const tag = headers.get('etag')
  if (tag && !tag.startsWith('W/')) headers.set('etag', `W/${tag}`)
  const vary = varyWith(headers.get('vary'), 'accept-encoding')
  if (vary !== null) headers.set('vary', vary)
  return new Response(body, { status: response.status, statusText: response.statusText, headers })
}

/** Compresses a stream chunk by chunk, flushing after each one so the browser gets it right away. */
export function streamCompress(
  body: ReadableStream<Uint8Array>,
  encoding: Encoding,
  brotliQuality: number = BROTLI_QUALITY,
  gzipLevel: number = GZIP_LEVEL,
): ReadableStream<Uint8Array> {
  const z =
    encoding === 'br'
      ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: brotliQuality } })
      : createGzip({ level: gzipLevel })
  let open = true
  /** The client got something since `pull` was asked: the stream only asks again after that. */
  let given = false
  const reader = body.getReader()
  return new ReadableStream({
    start(controller) {
      // After the client goes away, nothing may touch the controller again.
      z.on('data', (d: Buffer) => {
        if (!open) return
        given = true
        controller.enqueue(new Uint8Array(d))
      })
      z.on('end', () => {
        if (open) controller.close()
        open = false
      })
      z.on('error', (e) => {
        if (open) controller.error(e)
        open = false
        void reader.cancel(e).catch(() => {})
      })
    },
    async pull() {
      given = false
      try {
        // A piece without text gives nothing to send, so the next one is read right away.
        while (open && !given) {
          const { done, value } = await reader.read()
          if (!open) return
          if (done) return await new Promise<void>((resolve) => z.end(() => resolve()))
          if (value.byteLength === 0) continue
          z.write(value)
          await new Promise<void>((resolve) => z.flush(() => resolve()))
        }
      } catch (e) {
        open = false
        z.destroy()
        throw e
      }
    },
    cancel(reason) {
      open = false
      z.destroy()
      return reader.cancel(reason)
    },
  })
}
