import { MULTIPART_HEADERS } from '#config/defaults'
import { fields, formField, repeated } from './fields.ts'
import { uploadIssue } from './upload.ts'
import type { Issue } from './validate.ts'

// A byte-order mark is a character of the field that starts with it.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
const bad = 'Invalid multipart form'
class Invalid extends Error {
  constructor(
    message: string,
    readonly path = '/body',
  ) {
    super(message)
  }
}

function header(lines: string[], key: string): string | undefined {
  for (const line of lines) {
    const colon = line.indexOf(':')
    if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === key)
      return line.slice(colon + 1).trim()
  }
  return undefined
}

/** Where the quoted text that starts at `from` ends. */
function closing(header: string, from: number): number {
  let i = from
  while (i < header.length && header[i] !== '"') i += header[i] === '\\' ? 2 : 1
  if (i < header.length) return i
  // Each quote that is left has a `\` before it. The last one is the end: a browser sends the file `a\` as `"a\"`.
  const last = header.lastIndexOf('"')
  return last < from ? header.length : last
}

/** A parameter of a header: `; key=value`, or `; key="value"` in which a `;` is data and `\"` a quote. */
function parameter(header: string, key: string): string | undefined {
  let at = header.indexOf(';')
  while (at >= 0) {
    let next = header.indexOf(';', at + 1)
    const text = header.slice(at + 1, next < 0 ? undefined : next)
    const equals = text.indexOf('=')
    let value = text.slice(equals + 1).trim()
    if (equals >= 0 && value.startsWith('"')) {
      const from = header.indexOf('"', at + 1 + equals) + 1
      const to = closing(header, from)
      value = header.slice(from, to).replace(/\\(")/g, '$1')
      next = header.indexOf(';', to)
    }
    if (equals > 0 && text.slice(0, equals).trim().toLowerCase() === key) return value
    at = next
  }
  return undefined
}

type Bytes = Uint8Array<ArrayBuffer>
const empty = new Uint8Array()
const endHeaders = Uint8Array.of(13, 10, 13, 10)
const crlf = Uint8Array.of(13, 10)
const CR = 13
const LF = 10
const DASH = 45

/** A prefix spanning two network reads stays in the cursor until the delimiter can be decided. */
class Cursor {
  private chunk: Uint8Array = crlf
  constructor(private reader: ReadableStreamDefaultReader<Uint8Array>) {}

  private async more(): Promise<void> {
    const { value, done } = await this.reader.read()
    if (done) throw new Invalid(bad)
    if (this.chunk.length === 0) this.chunk = value
    else {
      const next = new Uint8Array(this.chunk.length + value.length)
      next.set(this.chunk)
      next.set(value, this.chunk.length)
      this.chunk = next
    }
  }

  async until(
    marker: Uint8Array,
    delimiter: boolean,
    check: (n: number) => void,
  ): Promise<{ bytes: Bytes; last: boolean }> {
    let buf = empty
    let n = 0
    const take = (size: number) => {
      if (!size) return
      check(n + size)
      if (buf.length < n + size) {
        const next = new Uint8Array(Math.max(n + size, n * 2))
        next.set(buf)
        buf = next
      }
      buf.set(this.chunk.subarray(0, size), n)
      n += size
      this.chunk = this.chunk.subarray(size)
    }
    const len = marker.length + (delimiter ? 2 : 0)
    // Places that turn out not to be the marker are left where they are: each read is copied once, however many it has.
    let at = 0
    for (;;) {
      const { chunk } = this
      const found = chunk.indexOf(CR, at)
      const start = found < 0 ? chunk.length : found
      let same = 0
      while (same < marker.length && chunk[start + same] === marker[same]) same++
      const end = start + same
      const whole = same === marker.length
      if (whole ? start + len > chunk.length : end === chunk.length) {
        // The next read decides.
        take(start)
        await this.more()
        at = 0
        continue
      }
      const last = delimiter && chunk[end] === DASH && chunk[end + 1] === DASH
      if (whole && (!delimiter || last || (chunk[end] === CR && chunk[end + 1] === LF))) {
        take(start)
        this.chunk = this.chunk.subarray(len)
        return { bytes: buf.subarray(0, n), last }
      }
      at = start + 1
    }
  }
}

const boundedHeaders = (n: number) => {
  if (n > MULTIPART_HEADERS) throw new Invalid(bad)
}

/** Read just one part at a time. An invalid file stops the upstream stream before any later part is read. */
export async function multipart(
  request: Request,
  files: Map<string, Record<string, unknown>> | undefined,
  schema?: Record<string, unknown>,
): Promise<{ value: unknown; error?: Issue }> {
  const boundary = parameter(request.headers.get('content-type') ?? '', 'boundary')
  if (!boundary || boundary.length > 70 || /[^\x20-\x7e]/.test(boundary) || !request.body)
    return { value: undefined, error: { path: '/body', message: bad } }
  const marker = new TextEncoder().encode(`\r\n--${boundary}`)
  const reader = request.body.getReader()
  const cursor = new Cursor(reader)
  const plan = fields(schema)
  const out: Record<string, unknown> = {}
  let error: Issue | undefined
  try {
    // The line break that the cursor starts with is not the sender's.
    let { last } = await cursor.until(marker, true, (n) => boundedHeaders(n - crlf.length))
    while (!last) {
      const head = await cursor.until(endHeaders, false, boundedHeaders)
      const lines = decoder.decode(head.bytes).split('\r\n')
      const disposition = header(lines, 'content-disposition') ?? ''
      const key = parameter(disposition, 'name')
      if (key === undefined || disposition.split(';', 1)[0]?.trim().toLowerCase() !== 'form-data')
        throw new Invalid(bad)
      const name = parameter(disposition, 'filename')
      const type = header(lines, 'content-type')?.toLowerCase() ?? 'text/plain'
      const rules = files?.get(key)
      const wrong = (size: number): string | undefined => {
        if (!rules) return files && name !== undefined ? 'Unexpected file' : undefined
        if (name === undefined || Object.hasOwn(out, key)) return 'Expected one file'
        return uploadIssue(rules, size, type)
      }
      const check = (size: number) => {
        // A file picker in which nothing was chosen, whatever its name.
        if (name === '' && size === 0) return
        const why = wrong(size)
        if (why) throw new Invalid(why, `/body/${key}`)
      }
      check(0)
      const part = await cursor.until(marker, true, check)
      last = part.last
      // A text-only form ignores file parts on both runtimes.
      if ((!files && name !== undefined) || (name === '' && !part.bytes.length)) continue
      const value =
        name === undefined ? decoder.decode(part.bytes) : new File([part.bytes], name, { type })
      // Some File constructors append a charset, changing the type the sender declared.
      if (typeof value !== 'string' && value.type !== type && /^[\x20-\x7e]*$/.test(type))
        Object.defineProperty(value, 'type', { value: type, enumerable: true })
      if (!formField(out, plan, key, value)) error ??= repeated(key)
    }
    // Drain a valid epilogue so the platform still enforces its total body limit.
    while (!(await reader.read()).done) {
      /* discard */
    }
    return { value: out, ...(error && { error }) }
  } catch (e) {
    if (!(e instanceof Invalid)) throw e
    // What was read before a file that is refused goes back into the form.
    const { path, message } = e
    return { value: path === '/body' ? undefined : out, error: { path, message } }
  } finally {
    // Do not await the other branch of a tee (middleware may still own it).
    reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
