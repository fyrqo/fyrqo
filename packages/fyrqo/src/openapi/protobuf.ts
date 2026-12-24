/** The unary wire format. A descriptor names every tag explicitly so another runtime never infers its order. */
import { SCHEMA_MAX_DEPTH } from '#config/defaults-schema'
import { isRecord } from '#config/guards'
import type { JsonSchema } from './schema.ts'

type Scalar = 'sint32' | 'double' | 'bool' | 'string'
interface Field {
  name: string
  tag: number
  repeated: boolean
  kind: Scalar | Field[]
}

export interface Message {
  schema: JsonSchema
  fields: Field[]
}

export interface Limits {
  maxBytes: number
  maxValues: number
}

export class TooLarge extends RangeError {
  constructor() {
    super('RPC message exceeds its configured limits')
  }
}

const validName = /^[a-zA-Z][a-zA-Z0-9_]*$/
const scalar = (type: unknown): Scalar => {
  if (type === 'boolean') return 'bool'
  if (type === 'integer') return 'sint32'
  if (type === 'number') return 'double'
  if (type === 'string') return 'string'
  throw new TypeError('RPC fields must be strings, booleans, numbers, objects or arrays of those')
}

export function message(schema: JsonSchema, numbers?: Readonly<Record<string, number>>): Message {
  const unused = new Set(Object.keys(numbers ?? {}))
  function fields(object: JsonSchema, path: string): Field[] {
    if (object.type !== 'object' || !isRecord(object.properties))
      throw new TypeError('An RPC message needs a fixed object schema')
    const used = new Set<number>()
    return Object.entries(object.properties).map(([name, value], index) => {
      const key = path + name
      if (
        !validName.test(name) ||
        name === 'constructor' ||
        name === 'prototype' ||
        !isRecord(value)
      )
        throw new TypeError(`Invalid RPC field ${key}`)
      const tag = numbers ? numbers[key] : index + 1
      if (
        typeof tag !== 'number' ||
        !Number.isInteger(tag) ||
        tag < 1 ||
        tag > 536870911 ||
        (tag >= 19000 && tag <= 19999) ||
        used.has(tag)
      )
        throw new TypeError(`Missing, duplicate or invalid RPC field number for ${key}`)
      used.add(tag)
      unused.delete(key)
      const repeated = value.type === 'array'
      const item = repeated ? value.items : value
      if (!isRecord(item)) throw new TypeError(`Missing schema for ${key}`)
      const kind = item.type === 'object' ? fields(item, `${key}.`) : scalar(item.type)
      return { name, tag, repeated, kind }
    })
  }
  const list = fields(schema, '')
  if (unused.size) throw new TypeError(`Unknown RPC field: ${[...unused].join(', ')}`)
  return { schema, fields: list }
}

export function serviceProto(path: string, input: Message, output: Message): string {
  const [, servicePath, method] = path.split('/')
  const parts = servicePath?.split('.') ?? []
  const service = parts.pop()
  if (
    !service ||
    !method ||
    path !== `/${servicePath}/${method}` ||
    ![...parts, service, method].every((n) => validName.test(n))
  )
    throw new TypeError('RPC path must be /package.Service/Method or /Service/Method')
  const lines = ['syntax = "proto3";']
  if (parts.length) lines.push(`package ${parts.join('.')};`)
  function write(name: string, list: Field[], pad: string) {
    lines.push(`${pad}message ${name} {`)
    for (const f of list) {
      const type = typeof f.kind === 'string' ? f.kind : `Nested${f.tag}`
      if (typeof f.kind !== 'string') write(type, f.kind, `${pad}  `)
      // proto3 optional preserves zero and false when the source schema requires their presence.
      const prefix = f.repeated ? 'repeated' : 'optional'
      lines.push(`${pad}  ${prefix} ${type} ${f.name} = ${f.tag};`)
    }
    lines.push(`${pad}}`)
  }
  write(`${method}Request`, input.fields, '')
  write(`${method}Response`, output.fields, '')
  lines.push(
    `service ${service} {`,
    `  rpc ${method} (${method}Request) returns (${method}Response);`,
    '}',
    '',
  )
  return lines.join('\n')
}

const text = new TextEncoder()
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const wire = (kind: Field['kind']) =>
  kind === 'double' ? 1 : kind === 'bool' || kind === 'sint32' ? 0 : 2

// Pre-size each string and embedded message only once. The resulting output has a single backing buffer.
function varint(value: number): Uint8Array<ArrayBuffer> {
  const out = []
  while (value >= 128) {
    out.push((value & 127) | 128)
    value >>>= 7
  }
  out.push(value)
  return new Uint8Array(out)
}

function numberBytes(kind: Scalar, value: unknown): Uint8Array<ArrayBuffer> {
  if (kind === 'bool' && typeof value === 'boolean') return Uint8Array.of(Number(value))
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new TypeError('Invalid RPC number')
  if (kind === 'double') {
    const out = new Uint8Array(8)
    new DataView(out.buffer).setFloat64(0, value, true)
    return out
  }
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
    throw new RangeError('RPC integer exceeds sint32')
  return varint(((value << 1) ^ (value >> 31)) >>> 0)
}

export function encode(fields: Field[], input: unknown, limits: Limits): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  let remaining = limits.maxValues
  function put(data: Uint8Array<ArrayBuffer>) {
    size += data.byteLength
    if (size > limits.maxBytes) throw new TooLarge()
    chunks.push(data)
  }
  function write(list: Field[], record: unknown) {
    if (!isRecord(record)) throw new TypeError('Expected RPC message')
    let present = 0
    for (const f of list) {
      if (f.repeated && --remaining < 0) throw new TooLarge()
      if (!Object.hasOwn(record, f.name)) continue
      present++
      const value = record[f.name]
      if (value === undefined) continue
      if (f.repeated && !Array.isArray(value)) throw new TypeError('Expected RPC array')
      for (const item of Array.isArray(value) && f.repeated ? value : [value]) {
        if (--remaining < 0) throw new TooLarge()
        put(varint(f.tag * 8 + wire(f.kind)))
        if (typeof f.kind !== 'string') {
          const index = chunks.length
          const before = size
          write(f.kind, item)
          const length = varint(size - before)
          size += length.length
          if (size > limits.maxBytes) throw new TooLarge()
          chunks.splice(index, 0, length)
        } else if (f.kind === 'string') {
          if (typeof item !== 'string' || item.length > limits.maxBytes - size) throw new TooLarge()
          const data = text.encode(item)
          put(varint(data.length))
          put(data)
        } else put(numberBytes(f.kind, item))
      }
    }
    // Connect JSON must never expose additional server properties absent from the wire contract.
    if (Object.keys(record).length !== present) throw new TypeError('Unknown RPC field')
  }
  write(fields, input)
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function malformed(): never {
  throw new TypeError('Malformed Protobuf message')
}

class Reader {
  at = 0
  constructor(readonly bytes: Uint8Array) {}
  get more() {
    return this.at < this.bytes.length
  }
  take(n: number): Uint8Array {
    const start = this.at
    this.at += n
    if (this.at > this.bytes.length) malformed()
    return this.bytes.subarray(start, this.at)
  }
  uint(): number {
    let n = 0
    for (let shift = 0; shift < 35; shift += 7) {
      const b = this.bytes[this.at++]
      if (b === undefined || (shift === 28 && b >= 16)) malformed()
      n += (b & 127) * 2 ** shift
      if (b < 128) return n
    }
    return malformed()
  }
  skip(key: number, budget: { remaining: number }, depth = 0) {
    const type = key & 7
    if (type === 3) {
      if (depth >= SCHEMA_MAX_DEPTH) malformed()
      for (;;) {
        const member = this.uint()
        if (member < 8) malformed()
        if ((member & 7) === 4) {
          if (member >>> 3 !== key >>> 3) malformed()
          return
        }
        if (--budget.remaining < 0) throw new TooLarge()
        this.skip(member, budget, depth + 1)
      }
    }
    if (type === 2) this.take(this.uint())
    else if (type === 1 || type === 5) this.take(type === 1 ? 8 : 4)
    else if (type === 0) {
      for (let i = 0; i < 10; i++) {
        const b = this.bytes[this.at++]
        if (b === undefined || (i === 9 && b > 1)) malformed()
        if (b < 128) return
      }
    } else malformed()
  }
  scalar(kind: Scalar) {
    if (kind === 'string') return utf8.decode(this.take(this.uint()))
    if (kind === 'double') {
      const b = this.take(8)
      const n = new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, true)
      if (!Number.isFinite(n)) malformed()
      return n
    }
    const n = this.uint()
    return kind === 'bool' ? n !== 0 : (n >>> 1) ^ -(n & 1)
  }
}

// Protobuf JSON omits empty repeated fields, including inside nested messages.
export function fillLists(fields: Field[], value: unknown, budget: { remaining: number }): void {
  if (!isRecord(value)) return
  for (const f of fields) {
    if (f.repeated) {
      if (--budget.remaining < 0) throw new TooLarge()
      if (!Object.hasOwn(value, f.name)) value[f.name] = []
    }
    const item = value[f.name]
    if (typeof f.kind === 'string' || item === undefined) continue
    for (const obj of f.repeated && Array.isArray(item) ? item : [item]) {
      if (--budget.remaining < 0) throw new TooLarge()
      fillLists(f.kind, obj, budget)
    }
  }
}

// Index once per schema, outside the message loop. Unknown fields are skipped for forward compatibility.
export function decoder(fields: Field[], limits: Limits) {
  type Decoder = (
    bytes: Uint8Array,
    budget: { remaining: number },
    record?: Record<string, unknown>,
  ) => Record<string, unknown>
  function make(list: Field[]): Decoder {
    const lookup = new Map(
      list.map((f) => [
        f.tag,
        { field: f, nested: typeof f.kind === 'string' ? undefined : make(f.kind) },
      ]),
    )
    return (bytes, budget, record = {}) => {
      const r = new Reader(bytes)
      for (const f of list)
        if (f.repeated && !Array.isArray(record[f.name])) {
          if (--budget.remaining < 0) throw new TooLarge()
          record[f.name] = []
        }
      while (r.more) {
        const key = r.uint()
        if (key < 8) malformed()
        const entry = lookup.get(key >>> 3)
        const type = key & 7
        if (!entry) {
          if (--budget.remaining < 0) throw new TooLarge()
          r.skip(key, budget)
          continue
        }
        const { field: f, nested } = entry
        const packed = type === 2 && f.repeated && wire(f.kind) !== 2
        if (!packed && type !== wire(f.kind)) malformed()
        const source = packed ? new Reader(r.take(r.uint())) : r
        if (packed && !source.more && --budget.remaining < 0) throw new TooLarge()
        while (!packed || source.more) {
          if (--budget.remaining < 0) throw new TooLarge()
          const previous = record[f.name]
          const value =
            typeof f.kind === 'string'
              ? source.scalar(f.kind)
              : nested?.(
                  source.take(source.uint()),
                  budget,
                  !f.repeated && isRecord(previous) ? previous : undefined,
                )
          if (f.repeated && Array.isArray(previous)) previous.push(value)
          else record[f.name] = value
          if (!packed) break
        }
      }
      return record
    }
  }
  const read = make(fields)
  return (bytes: Uint8Array) => {
    if (bytes.byteLength > limits.maxBytes) throw new TooLarge()
    return read(bytes, { remaining: limits.maxValues })
  }
}
