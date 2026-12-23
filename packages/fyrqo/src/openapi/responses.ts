import { CONTENT_TYPE_OPTIONS } from '#config/defaults'
import { etagCode, fileEtag, ifRangeHolds, parseRange } from '#config/download'
import { isRecord } from '#config/guards'
import { noneMatch } from '#config/http'
import { buffered, onRequest, reportError } from '#router/codecs'

interface Download {
  /** Honor a single byte range on GET. */
  range?: boolean
  /** A quoted HTTP entity tag. A strong tag allows a client to resume with If-Range. */
  etag?: string
  /** Unix time in milliseconds. Defaults to the file's or response's modification time, when known. */
  lastModified?: number
}

/** Return only the requested window, releasing the upstream reader after its last byte. */
function windowOf(
  body: ReadableStream<Uint8Array>,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let offset = 0
  return new ReadableStream({
    async pull(controller) {
      while (offset <= end) {
        const { done, value } = await reader.read()
        if (done) throw new Error('File ended before its Content-Length')
        const base = offset
        offset += value.length
        if (offset <= start) continue
        controller.enqueue(value.subarray(Math.max(0, start - base), end - base + 1))
        if (offset > end) {
          controller.close()
          reader.cancel().catch(() => {})
        }
        return
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

/** When a blob was last changed. Bun gives a blob without a date one far in the future, and an upload 0. */
function changedAt(source: Blob): number | undefined {
  const at = 'lastModified' in source ? source.lastModified : undefined
  return typeof at === 'number' && at > 0 && at <= Date.now() ? at : undefined
}

/** The `Bun.file` objects that had the size of their file. A slice has less. */
const whole = new WeakSet<Blob>()

/** Whether a `Bun.file` changed on disk since this object read its size and date: it reads them once. */
async function outdated(source: Blob): Promise<boolean> {
  if (!('stat' in source && typeof source.stat === 'function')) return false
  const now: unknown = await source.stat()
  if (!isRecord(now) || typeof now.mtimeMs !== 'number') return false
  if ('lastModified' in source && source.lastModified !== Math.floor(now.mtimeMs)) return true
  if (now.size === source.size) whole.add(source)
  return now.size !== source.size && whole.has(source)
}

async function download(
  request: Request,
  response: Response,
  source: Blob | undefined,
  options: Download,
): Promise<Response> {
  if (response.status !== 200) return response
  const headers = new Headers(response.headers)
  // A file can hold anything: the browser keeps to the type it is sent with. The app's own value stays.
  if (!headers.has('x-content-type-options'))
    headers.set('x-content-type-options', CONTENT_TYPE_OPTIONS)
  if (headers.has('content-encoding')) return new Response(response.body, { headers })
  // Neither its size nor its date can be trusted: all of it, without validators.
  if (source && (await outdated(source))) return new Response(source, { headers })
  const modified =
    options.lastModified ??
    (source && changedAt(source)) ??
    Date.parse(headers.get('last-modified') ?? '')
  const dated = Number.isFinite(modified)
  if (dated) headers.set('last-modified', new Date(modified).toUTCString())
  let tag = options.etag ?? headers.get('etag')
  let size = source?.size ?? Number(headers.get('content-length') ?? Number.NaN)
  if (!Number.isSafeInteger(size) || size < 0 || (!source && !dated && !tag)) {
    source ??= await response.blob()
    size = source.size
    // Bun can defer the implicit Content-Type of a string until the body is read.
    // Preserve it even for 304 and 416, where no body will supply that header.
    if (!headers.has('content-type') && source.type)
      headers.set(
        'content-type',
        source.type === 'text/plain;charset=utf-8' ? 'text/plain;charset=UTF-8' : source.type,
      )
    if (!dated && !tag) tag = etagCode(new Uint8Array(await source.arrayBuffer()))
  }
  if (dated) tag ??= fileEtag(size, modified)
  if (tag) headers.set('etag', tag)
  const get = request.method === 'GET'
  const head = request.method === 'HEAD'
  const inm = request.headers.get('if-none-match')
  const since = Date.parse(request.headers.get('if-modified-since') ?? '')
  const empty = (status: number) => {
    if (!response.bodyUsed) response.body?.cancel().catch(() => {})
    // A 304 describes the full GET. Compression needs its length to choose the same encoding and ETag.
    if (status === 304) headers.set('content-length', String(size))
    else headers.delete('content-length')
    return new Response(null, { headers, status })
  }
  if (
    (get || head) &&
    (inm !== null
      ? inm.trim() === '*' || (tag && noneMatch(inm, tag))
      : dated && Math.floor(modified / 1000) * 1000 <= since)
  )
    return empty(304)
  if (options.range) headers.set('accept-ranges', 'bytes')
  const range = get && options.range ? request.headers.get('range') : null
  const check = request.headers.get('if-range')
  const part =
    range && (check === null || (tag && ifRangeHolds(check, tag, modified)))
      ? parseRange(range, size)
      : null
  if (part === 'invalid') {
    headers.set('content-range', `bytes */${size}`)
    return empty(416)
  }
  const start = part?.start ?? 0
  const end = part?.end ?? size - 1
  if (part) headers.set('content-range', `bytes ${start}-${end}/${size}`)
  headers.set('content-length', String(end - start + 1))
  if ((source || head) && !response.bodyUsed) response.body?.cancel().catch(() => {})
  const body = head
    ? null
    : source
      ? source.slice(start, end + 1)
      : part && response.body
        ? windowOf(response.body, start, end)
        : response.body
  return new Response(body, { headers, status: part ? 206 : 200 })
}

/** Return a download from an endpoint, with `X-Content-Type-Options: nosniff`. Blob slices and streams with known length and validators support ranges without buffering the whole response. */
export function file(source: Response | Blob, options: Download = {}): Response {
  const response = source instanceof Response ? source : new Response(source)
  return onRequest(response, (request) =>
    download(request, response, source instanceof Blob ? source : undefined, options),
  )
}

type WithData<T> = Response & { readonly '~data'?: () => T }

/** Return one ordered page, its opaque next cursor (null on the last page), and a relative Link for manual clients. */
export function paginate<T>({
  items,
  cursor,
  limit,
}: {
  items: readonly T[]
  cursor: string | null
  limit: number
}): WithData<{ items: T[]; next: string | null }> {
  if (!Number.isSafeInteger(limit) || limit < 1 || items.length > limit)
    throw new RangeError('Provide a positive page limit and at most that many items')
  const response = buffered(JSON.stringify({ items, next: cursor }), {
    headers: { 'content-type': 'application/json' },
  })
  if (cursor === null) return response
  return onRequest(response, (request) => {
    const url = new URL(request.url)
    url.searchParams.set('cursor', cursor)
    url.searchParams.set('limit', String(limit))
    // A path-relative target must not become a network-path reference (//other-host).
    response.headers.set('link', `</${url.pathname.replace(/^\/+/, '')}${url.search}>; rel="next"`)
    return response
  })
}

/** Stream JSON events with backpressure. Closing the connection returns the source iterator. */
export function stream<T>(events: Iterable<T> | AsyncIterable<T>): WithData<AsyncIterable<T>> {
  const source =
    Symbol.asyncIterator in events ? events[Symbol.asyncIterator]() : events[Symbol.iterator]()
  let request: Request | undefined
  /** Whether the visitor left. What the source still does then concerns nobody. */
  let left = false
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const item = await source.next()
          if (left) return
          if (item.done) {
            controller.close()
            return
          }
          const json = JSON.stringify(item.value)
          if (json === undefined) throw new TypeError('SSE events must be JSON values')
          controller.enqueue(encoder.encode(`data: ${json}\n\n`))
        } catch (error) {
          if (left) return
          reportError(request, error, 'stream')
          controller.enqueue(
            encoder.encode('event: error\ndata: {"title":"Stream failed","status":500}\n\n'),
          )
          controller.close()
          try {
            await source.return?.()
          } catch (cleanup) {
            reportError(request, cleanup, 'stream')
          }
        }
      },
      async cancel() {
        left = true
        await source.return?.()
      },
    },
    { highWaterMark: 0 },
  )
  const response = new Response(body, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
    },
  })
  return onRequest(response, (req) => {
    request = req
    return response
  })
}
