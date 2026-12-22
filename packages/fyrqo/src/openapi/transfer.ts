import { isRecord } from '#config/guards'

/** Let fetch choose the multipart boundary. Plain API calls still use the JSON encoder. */
export function upload(value: unknown, headers: Headers): FormData | undefined {
  if (!headers.has('accept')) headers.set('accept', 'application/json, text/event-stream')
  if (value instanceof FormData) {
    headers.delete('content-type')
    return value
  }
  if (!isRecord(value) || !Object.values(value).some((v) => v instanceof Blob)) return
  const form = new FormData()
  for (const [key, v] of Object.entries(value)) {
    if (v === undefined) continue
    if (v instanceof Blob) form.set(key, v)
    else if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
      form.set(key, String(v ?? ''))
    else throw new TypeError(`Multipart field ${key} must be a scalar, File or Blob`)
  }
  headers.delete('content-type')
  return form
}

/** Parse JSON SSE messages. CR, LF and CRLF can cross packet boundaries, including inside multibyte characters. */
export async function* events(response: Response): AsyncGenerator<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return
  const decoder = new TextDecoder()
  let pending = ''
  const lines: string[] = []
  let scanned = 0
  let failed = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      let start = 0
      for (let i = scanned; i < pending.length; i++) {
        const c = pending.charCodeAt(i)
        if (c !== 10 && c !== 13) continue
        if (c === 13 && i === pending.length - 1 && !done) break
        const line = pending.slice(start, i)
        if (c === 13 && pending.charCodeAt(i + 1) === 10) i++
        start = i + 1
        if (line.startsWith('event:')) failed = line.slice(6).trim() === 'error'
        else if (line === 'data') lines.push('')
        else if (line.startsWith('data:')) lines.push(line.slice(line[5] === ' ' ? 6 : 5))
        else if (!line && !lines.length) failed = false
        else if (!line) {
          if (failed) throw new Error('Event stream failed')
          const text = lines.join('\n')
          lines.length = 0
          yield JSON.parse(text)
        }
      }
      if (done) return
      pending = pending.slice(start)
      // Resume at the newly received data, allowing a CR at the seam to be half of a CRLF.
      scanned = pending.length - (pending.endsWith('\r') ? 1 : 0)
    }
  } finally {
    reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function eventStream(response: Response): AsyncIterable<unknown> | undefined {
  if (
    response.ok &&
    response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ===
      'text/event-stream'
  )
    return events(response)
}

/** The next cursor is data. Never forward credentials to a URL supplied by a response. */
export async function* pages<A extends { query?: Record<string, unknown> }>(
  get: (path: string, args: A) => Promise<unknown>,
  path: string,
  args: A,
): AsyncGenerator<unknown> {
  const seen = new Set<unknown>()
  let cursor = args.query?.cursor
  for (;;) {
    if (seen.has(cursor)) throw new Error('Repeated pagination cursor')
    seen.add(cursor)
    const page = await get(path, args)
    if (
      !isRecord(page) ||
      !Array.isArray(page.items) ||
      (page.next !== null && typeof page.next !== 'string')
    )
      throw new TypeError('Expected a cursor page with items and next')
    yield page
    cursor = page.next
    if (cursor === null) return
    args = { ...args, query: { ...args.query, cursor } }
  }
}
