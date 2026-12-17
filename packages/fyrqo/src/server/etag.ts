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
