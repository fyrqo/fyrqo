/**
 * `ETag`s of buffered answers (the `etag()` plugin, RFC 0031 §1): a weak tag from the body's length and a 32-bit
 * FNV-1a hash, as `html::etag` and `html::etag_bytes` in Rust. Only an app that turns ETags on bundles it.
 */

/** A weak ETag from the body: its length and a 32-bit FNV-1a hash. */
export function etag(body: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < body.length; i++) h = Math.imul(h ^ body.charCodeAt(i), 0x01000193)
  return `W/"${body.length.toString(36)}-${(h >>> 0).toString(36)}"`
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/**
 * The ETag of a buffered body: of its text, and of a body of bytes (a codec's) the text they are when UTF-8, else
 * the bytes themselves, one unit each, so binary bodies that differ never share a tag. As `html::etag_bytes` in Rust.
 */
function etagOf(body: string | Uint8Array): string {
  if (typeof body === 'string') return etag(body)
  try {
    return etag(strictUtf8.decode(body))
  } catch {
    let h = 0x811c9dc5
    for (const b of body) h = Math.imul(h ^ b, 0x01000193)
    return `W/"${body.length.toString(36)}-${(h >>> 0).toString(36)}"`
  }
}

/** The `etag()` plugin's code on the server: the tag of a buffered body. */
export const etagCode = etagOf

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
  const m = /^bytes=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header.trim())
  // Several ranges, or another unit: sending the whole representation is allowed.
  if (!m) return null
  const [, a = '', b = ''] = m
  if (a === '' && b === '') return null
  if (a === '') {
    const suffix = Number(b)
    if (size === 0 || suffix === 0) return 'invalid'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(a)
  const end = b === '' ? size - 1 : Math.min(Number(b), size - 1)
  if (start >= size || end < start) return 'invalid'
  return { start, end }
}
