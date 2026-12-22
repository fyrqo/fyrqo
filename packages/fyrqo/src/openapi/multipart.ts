import { MULTIPART_HEADERS } from '#config/defaults'
import { fields, formField } from './fields.ts'
import { uploadIssue } from './upload.ts'
import type { Issue } from './validate.ts'

const decoder = new TextDecoder()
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

/** Parameters are split only outside a quoted string. A semicolon in a filename is data. */
function parameter(value: string, key: string): string | undefined {
  for (const m of value.matchAll(/;\s*([^\s=;]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]*))/g)) {
    if (m[1]?.toLowerCase() === key) return m[2]?.replace(/\\(")/g, '$1') ?? m[3]
  }
  return undefined
}

type Bytes = Uint8Array<ArrayBuffer>
const empty = new Uint8Array()
const endHeaders = Uint8Array.of(13, 10, 13, 10)
const crlf = Uint8Array.of(13, 10)
const dash = Uint8Array.of(45, 45)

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
    const append = (size: number) => {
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
    for (;;) {
      // Find a full CRLF first. Retain only a partial delimiter across reads.
      let first = this.chunk.indexOf(10)
      while (first >= 0 && (first === 0 || this.chunk[first - 1] !== 13))
        first = this.chunk.indexOf(10, first + 1)
      if (first < 0) {
        append(this.chunk.length - (this.chunk.at(-1) === 13 ? 1 : 0))
        await this.more()
        continue
      }
      append(first - 1)
      const match = marker.every((b, i) => i >= this.chunk.length || this.chunk[i] === b)
      if (match && this.chunk.length < len) {
        await this.more()
        continue
      }
      const suffix = (pair: Uint8Array) => pair.every((b, i) => this.chunk[marker.length + i] === b)
      if (match && (!delimiter || suffix(crlf) || suffix(dash))) {
        const last = delimiter && suffix(dash)
        this.chunk = this.chunk.subarray(len)
        return { bytes: buf.subarray(0, n), last }
      }
      append(1)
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
  try {
    let { last } = await cursor.until(marker, true, boundedHeaders)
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
      if (rules && (name === undefined || Object.hasOwn(out, key)))
        throw new Invalid('Expected one file', `/body/${key}`)
      if (files && !rules && name !== undefined)
        throw new Invalid('Unexpected file', `/body/${key}`)
      const check = (n: number) => {
        if (name === '' && n === 0) return
        const why = rules && uploadIssue(rules, n, type)
        if (why) throw new Invalid(why, `/body/${key}`)
      }
      if (name !== '') check(0)
      const part = await cursor.until(marker, true, check)
      last = part.last
      // A text-only form ignores file parts on both runtimes.
      if ((!files && name !== undefined) || (name === '' && !part.bytes.length)) continue
      const value =
        name === undefined ? decoder.decode(part.bytes) : new File([part.bytes], name, { type })
      // Some File constructors append a charset, changing the type the sender declared.
      if (typeof value !== 'string' && value.type !== type && /^[\x20-\x7e]*$/.test(type))
        Object.defineProperty(value, 'type', { value: type, enumerable: true })
      if (!formField(out, plan, key, value)) throw new Invalid('Expected one value', `/body/${key}`)
    }
    // Drain a valid epilogue so the platform still enforces its total body limit.
    while (!(await reader.read()).done) {
      /* discard */
    }
    return { value: out }
  } catch (e) {
    if (!(e instanceof Invalid)) throw e
    return { value: undefined, error: { path: e.path, message: e.message } }
  } finally {
    // Do not await the other branch of a tee (middleware may still own it).
    reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
