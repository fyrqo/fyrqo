import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as pause } from 'node:timers/promises'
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
import { compressesAtOnce, type FileVersion, fileAnswers } from '#config/at-once'
import {
  BROTLI_QUALITY,
  BROTLI_QUALITY_STATIC,
  COMPRESS_CACHE_ENTRIES,
  COMPRESS_CACHE_ENTRY_BYTES,
  COMPRESS_COPY_BYTES,
  COMPRESS_COPY_PIECE,
  COMPRESS_COPY_RUNS,
  COMPRESS_COPY_WAIT,
  COMPRESS_ENCODINGS,
  COMPRESS_INLINE_BYTES,
  COMPRESS_MIN_BYTES,
  COMPRESSIBLE,
  GZIP_LEVEL,
  GZIP_LEVEL_STATIC,
} from '#config/defaults'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import { varyWith } from '#config/http'
import type { Maybe } from '#config/maybe'
import { bodies } from '#router/codecs'
import { Capacity } from './capacity.ts'
import type { CompressionOptions } from './types.ts'

type Encoding = 'br' | 'gzip'
type Copy = Uint8Array<ArrayBuffer>

/** A file's copy that is being made. Neither promise fails: without a copy, each visitor's own file says why. */
interface Making {
  /** At the best quality, for the next visitors too. */
  best: Promise<Copy | undefined>
  /** At the dynamic quality: one for all visitors who would wait too long for the best. */
  quick(): Promise<Copy | undefined>
}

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

/** The quality of each encoding: for an answer of one visitor, and for a file's copy that many get. */
type Levels = Record<Encoding, { dynamic: number; static: number }>

const brotliAt = (level: number) => ({ params: { [constants.BROTLI_PARAM_QUALITY]: level } })
const encoder = (encoding: Encoding, level: number) =>
  encoding === 'br' ? createBrotliCompress(brotliAt(level)) : createGzip({ level })

/** What a copy is made of: the file, and whether its name changes with its content. */
interface Original {
  key: string
  hashed: boolean
  version: FileVersion | undefined
}

/** The name of a file's copy in the folder that a server in Duoryn reads (`compiler/duoryn/server/files.duo`). */
const copyName = ({ name, tag }: FileVersion, encoding: Encoding): string | undefined =>
  // `a!b` and `a/b` would have one name.
  name.includes('!') ? undefined : `${name.replaceAll('/', '!')}.${tag.slice(3, -1)}.${encoding}`

/**
 * The copies of files: `max` are kept, those on their way are made beside the requests. `folder`: where they are for the
 * server in front too.
 */
function fileCopies(levels: Levels, minBytes: number, max: number, folder: string | undefined) {
  // More copies may take more memory, fewer never less than the default ones: a few large files still fit.
  const maxBytes = Math.max(max, COMPRESS_CACHE_ENTRIES) * COMPRESS_CACHE_ENTRY_BYTES
  const kept = new Map<string, { copy: Copy; place: string | undefined }>()
  let bytes = 0

  /** Keeps a copy. The oldest ones make room for it. */
  const keep = (key: string, copy: Copy, place: string | undefined): void => {
    if (copy.length > maxBytes) return
    for (const [
      old,
      {
        copy: { length },
        place: there,
      },
    ] of kept) {
      if (kept.size < max && bytes + copy.length <= maxBytes) break
      kept.delete(old)
      bytes -= length
      if (there) void rm(there, { force: true }).catch(() => {})
    }
    kept.set(key, { copy, place })
    bytes += copy.length
    // Without it, this server goes on to send the copy itself.
    if (place) void put(place, copy).catch(() => {})
  }

  /** The copies on their way: whoever asks for one meanwhile waits for it. */
  const making = new Map<string, Making>()
  // Two lines: whoever would wait too long must not stand behind the long runs.
  const [bestRuns, quickRuns] = [inTurn(), inTurn()]
  /** Makes a file's copy beside the requests: at the best quality it takes long, and the next visitors get it too. */
  const make = (
    { key, hashed, version }: Original,
    file: Promise<Uint8Array>,
    encoding: Encoding,
  ): Making => {
    const { static: finest, dynamic } = levels[encoding]
    const name = version && copyName(version, encoding)
    const place = folder && name && join(folder, name)
    const best = async (): Promise<Copy | undefined> => {
      const raw = await file
      if (raw.byteLength < minBytes) return
      const copy = await bestRuns(() => inPieces(raw, encoder(encoding, hashed ? finest : dynamic)))
      keep(key, copy, place)
      return copy
    }
    const quick = async (): Promise<Copy | undefined> => {
      const raw = await file
      if (raw.byteLength < minBytes) return
      return quickRuns(() => inPieces(raw, encoder(encoding, dynamic)))
    }
    let shared: Promise<Copy | undefined> | undefined
    const one: Making = {
      best: best()
        .catch(() => undefined)
        .finally(() => making.delete(key)),
      quick: () => {
        shared ??= quick().catch(() => undefined)
        return shared
      },
    }
    making.set(key, one)
    return one
  }

  /** The copy of `original`, made of what `file` reads when there is none. `undefined` when none could be made. */
  return async (
    original: Original,
    encoding: Encoding,
    file: () => Promise<Uint8Array>,
  ): Promise<Copy | undefined> => {
    const ready = kept.get(original.key)
    if (ready) return ready.copy
    const one = making.get(original.key) ?? make(original, file(), encoding)
    return (await soon(one.best)) ?? (await one.quick())
  }
}

/** Puts a file at `place`, whole or not at all. */
async function put(place: string, data: Uint8Array): Promise<void> {
  const part = `${place}.${process.pid}`
  await mkdir(dirname(place), { recursive: true })
  await writeFile(part, data)
  await rename(part, place)
}

/**
 * Compresses text responses: streams chunk by chunk (flushed), small bodies are left alone. `folder`: where the copies of
 * files are for the server in front too.
 */
export function compressor(options: CompressionOptions = {}, folder?: string): Compressor {
  const offered = options.encodings ?? [...COMPRESS_ENCODINGS]
  const types =
    options.types instanceof RegExp ? options.types : new RegExp(options.types ?? COMPRESSIBLE)
  const minBytes = options.minBytes ?? COMPRESS_MIN_BYTES
  const levels: Levels = {
    br: {
      dynamic: options.brotliQuality?.dynamic ?? BROTLI_QUALITY,
      static: options.brotliQuality?.static ?? BROTLI_QUALITY_STATIC,
    },
    gzip: {
      dynamic: options.gzipLevel?.dynamic ?? GZIP_LEVEL,
      static: options.gzipLevel?.static ?? GZIP_LEVEL_STATIC,
    },
  }
  const max = options.cacheEntries ?? COMPRESS_CACHE_ENTRIES
  const copyOf = fileCopies(levels, minBytes, max, folder)

  /** A whole body: the copy that is kept of a file (`original`), or this answer's own. */
  const whole = async (
    response: Response,
    body: ReadableStream<Uint8Array>,
    encoding: Encoding,
    original: Original | null,
  ): Promise<Response> => {
    let read: Promise<Copy> | undefined
    const file = () => {
      read ??= response.arrayBuffer().then((bytes) => new Uint8Array(bytes))
      return read
    }
    const copy = original ? await copyOf(original, encoding, file) : undefined
    if (copy) {
      if (!read) await body.cancel().catch(() => {})
      return encoded(response, copy, encoding)
    }
    const raw = await file()
    if (raw.byteLength < minBytes) return withVary(new Response(raw, response))
    return encoded(response, await compressed(raw, encoding, levels[encoding].dynamic), encoding)
  }

  const atOnce = (
    request: Request,
    response: Response,
    immutablePrefix: string = ASSETS_PREFIX,
  ): Maybe<Response> => {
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
    const version = fileAnswers.get(response)
    const hashed = path.startsWith(immutablePrefix)
    const key =
      max > 0 && !large && (version || hashed)
        ? cacheKey(request, response, encoding, path, version)
        : null
    // Do not wait for an unknown-length stream to end, even without a proxy buffering hint.
    if (large || (length === null && key === null && !bodies.has(response)))
      return encoded(
        response,
        streamCompress(response.body, encoding, levels.br.dynamic, levels.gzip.dynamic),
        encoding,
      )
    return whole(response, response.body, encoding, key === null ? null : { key, hashed, version })
  }
  const compress: Compressor['compress'] = async (request, response, prefix) =>
    atOnce(request, response, prefix)
  compressesAtOnce.set(compress, atOnce)
  return { compress }
}

/** Off the thread that answers: past a few milliseconds of work, the other visitors would wait for it. */
const besideBrotli = promisify(brotliCompress)
const besideGzip = promisify(gzip)

/** `raw`, compressed: here when it is small, as handing it to another thread takes longer then. */
async function compressed(raw: Copy, encoding: Encoding, level: number): Promise<Copy> {
  const small = raw.byteLength <= COMPRESS_INLINE_BYTES
  if (encoding === 'br')
    return new Uint8Array(
      small ? brotliCompressSync(raw, brotliAt(level)) : await besideBrotli(raw, brotliAt(level)),
    )
  return new Uint8Array(small ? gzipSync(raw, { level }) : await besideGzip(raw, { level }))
}

/** Runs a few pieces of work at once (`COMPRESS_COPY_RUNS`): each takes a thread and some megabytes. Others wait. */
function inTurn(): <T>(work: () => Promise<T>) => Promise<T> {
  const turns = new Capacity(0, Number.POSITIVE_INFINITY)
  turns.setLimit(COMPRESS_COPY_RUNS)
  return async (work) => {
    await turns.admit()
    try {
      return await work()
    } finally {
      turns.release()
    }
  }
}

/**
 * Compresses `raw` in short pieces of work, so that a copy holds up no stop: Node ends after the piece it has begun,
 * and the pause before the next one keeps no process alive that has nothing else to do.
 */
async function inPieces(raw: Uint8Array, z: Transform): Promise<Copy> {
  const pieces = async function* () {
    for (let at = 0; at < raw.byteLength; at += COMPRESS_COPY_PIECE) {
      if (at > 0) await pause(0, undefined, { ref: false })
      yield raw.subarray(at, at + COMPRESS_COPY_PIECE)
    }
  }
  const out: Uint8Array[] = []
  await pipeline(pieces, z, async (parts: AsyncIterable<Uint8Array>) => {
    for await (const part of parts) out.push(part)
  })
  return new Uint8Array(Buffer.concat(out))
}

/** What `copy` gives, when it is there in time. */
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
 * The cache key of a response that may be shared, or `null`: a GET of a file, a versioned or an explicitly immutable one, and
 * nothing private to one client (no `Set-Cookie`, no `no-store` or `private`).
 */
function cacheKey(
  request: Request,
  response: Response,
  encoding: Encoding,
  path: string,
  version: FileVersion | undefined,
): string | null {
  const tag = response.headers.get('etag')
  if (
    request.method !== 'GET' ||
    response.status !== 200 ||
    (!version && !tag && !/\bimmutable\b/i.test(response.headers.get('cache-control') ?? '')) ||
    response.headers.has('set-cookie') ||
    /\b(?:no-store|private)\b/i.test(response.headers.get('cache-control') ?? '')
  )
    return null
  return version ? `${encoding}:${version.name}:${version.tag}` : `${encoding}:${path}:${tag}`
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
  const z = encoder(encoding, encoding === 'br' ? brotliQuality : gzipLevel)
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
