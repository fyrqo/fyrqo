/** A zip file as the extension stores take it. The same files always give the same bytes: no time, no owner, one order. */
import { crc32, deflateRawSync } from 'node:zlib'

export interface ZipEntry {
  /** With `/` between folders. */
  name: string
  data: Uint8Array
}

/** 1 January 1980, the first day a zip can say. */
const DATE = 0x21
/** Names are UTF-8. */
const UTF8 = 0x800
const DEFLATE = 8
const VERSION = 20
/** A file or an archive of 4 GB or 65535 files needs another form of zip. */
const MAX_SIZE = 0xffffffff
const MAX_FILES = 0xffff

/** The fields both headers of a file have, in their order. */
function fields(crc: number, packed: number, size: number, name: number): Buffer {
  const b = Buffer.alloc(26)
  b.writeUInt16LE(VERSION, 0)
  b.writeUInt16LE(UTF8, 2)
  b.writeUInt16LE(DEFLATE, 4)
  b.writeUInt16LE(DATE, 8)
  b.writeUInt32LE(crc, 10)
  b.writeUInt32LE(packed, 14)
  b.writeUInt32LE(size, 18)
  b.writeUInt16LE(name, 22)
  return b
}

const signature = (last: number): Buffer => Buffer.from([0x50, 0x4b, last, last + 1])

export function zip(entries: readonly ZipEntry[]): Uint8Array {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))
  const files: Uint8Array[] = []
  const list: Uint8Array[] = []
  let at = 0
  for (const { name, data } of sorted) {
    const packed = deflateRawSync(data, { level: 9 })
    const label = Buffer.from(name)
    const same = fields(crc32(data), packed.length, data.length, label.length)
    // After them, a listed file has: the comment's length, the disk, two kinds of attributes, and where it starts.
    const where = Buffer.alloc(14)
    where.writeUInt32LE(at, 10)
    list.push(signature(1), Buffer.from([VERSION, 0]), same, where, label)
    const file = [signature(3), same, label, packed]
    files.push(...file)
    for (const part of file) at += part.length
  }
  const listed = Buffer.concat(list)
  if (at + listed.length > MAX_SIZE || sorted.length > MAX_FILES)
    throw new Error('fyrqo/extension: too much for a zip file (4 GB or 65535 files)')
  const end = Buffer.alloc(18)
  end.writeUInt16LE(sorted.length, 4)
  end.writeUInt16LE(sorted.length, 6)
  end.writeUInt32LE(listed.length, 8)
  end.writeUInt32LE(at, 12)
  return new Uint8Array(Buffer.concat([...files, listed, signature(5), end]))
}
