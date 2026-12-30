/** Bytes in Duoryn: `Uint8Array`, `ArrayBuffer`, and what hashes and keys make of them. */

import { BYTES, FLAG, KEY, listOf, NUMBER, TEXT, typeText } from '../targets/types.ts'
import type { Hash } from '../targets/web.ts'
import type { Code } from './code.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { asText, numeric, type Of, there } from './values.ts'
import { wholeNumber } from './whole.ts'

const DIGESTS: Readonly<Record<Hash, 'js_sha1' | 'js_sha256' | 'js_sha512'>> = {
  1: 'js_sha1',
  256: 'js_sha256',
  512: 'js_sha512',
}

const bytesOf = (code: string): Code => ({ code, type: BYTES, made: true, own: true })

/** What `update()` and the like take: bytes, or a text for its bytes. */
function dataOf(p: Printer, from: Code): string {
  const { code, type } = there(p, from)
  if (type.is === 'text') return `${code}.asBytes()`
  return type.is === 'bytes' ? code : p.refuse(DUORYN.type(typeText(type)))
}

/** `new Uint8Array(from)` */
function made(p: Printer, from: Code | undefined): Code {
  if (!from) return bytesOf('bytes(0)')
  const { code, type } = there(p, from)
  if (type.is === 'bytes') return bytesOf(code)
  // `Buffer.from(text)`
  if (type.is === 'text') return bytesOf(`${code}.asBytes()`)
  if (type.is === 'number') return bytesOf(p.cut(p.js('js_bytes_empty', code)))
  if (type.is === 'list' && type.of.is === 'number') return bytesOf(p.js('js_bytes_from', code))
  return p.refuse(DUORYN.type(typeText(type)))
}

export function bytes(p: Printer, { way, hash = 256, args, at }: Of<'bytes'>): Code {
  const given = args.map((arg) => p.value(arg))
  p.here = at
  const [first, second, third] = given
  if (way === 'made') return made(p, first)
  if (way === 'encoded' && !first) return bytesOf('bytes(0)')
  if (!first) return p.refuse(DUORYN.unfinished())
  switch (way) {
    case 'encoded':
      return bytesOf(`${asText(p, there(p, first))}.asBytes()`)
    case 'decoded':
      return { code: p.js('js_bytes_text', dataOf(p, first)), type: TEXT }
    case 'text':
      return { code: `lossyText(${dataOf(p, first)})`, type: TEXT }
    case 'read64':
      return bytesOf(p.cut(p.js('js_read_base64', asText(p, there(p, first)))))
    case 'digest':
      return bytesOf(p.js(DIGESTS[hash], given.map((part) => dataOf(p, part)).join(' + ')))
    case 'key':
      p.around.helpers.add('js_key')
      return { code: `JsKey { hash: ${hash}, secret: ${dataOf(p, first)} }`, type: KEY }
    case 'sealed': {
      const parts = given.slice(1).map((part) => dataOf(p, part))
      const isKey = first.type.is === 'key'
      if (!isKey) p.around.helpers.add('js_key')
      const key = isKey ? first.code : `JsKey { hash: ${hash}, secret: ${dataOf(p, first)} }`
      return bytesOf(p.cut(p.js('js_sealed', key, parts.join(' + ') || 'bytes(0)')))
    }
    case 'verified': {
      if (!second || !third || first.type.is !== 'key') return p.refuse(DUORYN.unfinished())
      const sealed = p.cut(p.js('js_sealed', first.code, dataOf(p, third)))
      return { code: p.js('js_same_bytes', sealed, dataOf(p, second)), type: FLAG }
    }
    case 'same':
      if (!second) return p.refuse(DUORYN.unfinished())
      // JavaScript has an error for two of different lengths.
      return { code: p.cut(p.js('js_same_size', dataOf(p, first), dataOf(p, second))), type: FLAG }
    case 'random':
      if (!p.around.outside || !p.gives) p.refuse(DUORYN.builtin('random bytes here'))
      return bytesOf(p.cut(p.js('js_random', numeric(p, first))))
    default: {
      const helper = {
        hex: 'js_hex_text',
        base64: 'js_base64',
        base64url: 'js_base64_url',
      } as const
      if (first.type.is !== 'bytes') return p.refuse(DUORYN.type(typeText(first.type)))
      return { code: p.js(helper[way], first.code), type: TEXT }
    }
  }
}

/** `length` and `byteLength` */
export const bytesPart = (p: Printer, on: Code, name: string): Code =>
  name === 'length' || name === 'byteLength'
    ? wholeNumber(`${on.code}.len`)
    : p.refuse(DUORYN.method(name))

/** `slice(from, to)` */
export const byteSlice = (p: Printer, on: Code, [from = '0.0', to]: readonly string[]): Code =>
  bytesOf(p.js('js_bytes_slice', on.code, from, to ?? '9007199254740991.0'))

/** The numbers of the bytes. */
export const byteList = (p: Printer, on: Code): Code => ({
  code: p.js('js_byte_list', on.code),
  type: listOf(NUMBER),
  made: true,
  own: true,
})
