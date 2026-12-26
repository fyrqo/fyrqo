/**
 * The values that cross between a Rust server and the JavaScript beside it (RFC 0046 §4), as bytes. Both sides write
 * the same bytes for the same value (`crates/fyrqo/src/beside/values.rs`), and what is not plain data is refused, never
 * changed. The serialized form of state (`#config/serial`) is not used here: it takes dates, maps and getters, keeps
 * two references to one object as one, and loses a key named `__proto__`.
 *
 * One byte says what follows. A number is a float of 8 bytes, a text its length in bytes and UTF-8, a list its length
 * and its items, an object the number of its fields and each key (as a text without the first byte) with its value.
 * Lengths have 4 bytes, and all numbers are little endian.
 */
import { BESIDE_FRAME_BYTES } from '#config/defaults-beside'
import { isPlainObject } from '#config/guards'

const UNDEFINED = 0
const NULL = 1
const FALSE = 2
const TRUE = 3
const NUMBER = 4
const TEXT = 5
const LIST = 6
const OBJECT = 7
/** Only with a request: a file of a validated form, from Rust. */
const FILE = 8
/** Only from a route: data that is still to come, by its number. */
const PROMISE = 9

/** The bytes before the payload of a frame: its length and the number of the call. */
export const HEAD = 8

/** What the buffer of a writer has at first, and again when it needed no more for a while. */
const ROOM = 64 * 1024
/** A larger buffer is not kept. */
const MOST_KEPT = 4 * 1024 * 1024
/** So many times in a row a kept buffer may be too large. */
const SPARE = 100
/** Texts up to this length are copied here when they are ASCII: a call out of JavaScript costs more. */
const SHORT = 24

/** Half of a character of two units, without its other half. */
export const HALF = /\p{Surrogate}/u

const MIB = 1024 * 1024
export const TOO_DEEP = 'a value that is nested too deep'
const PLAIN = 'only plain data goes from JavaScript to Rust'

/** A value that can't cross. Its message follows `slug() returned `: `a Date at .created: only plain data …`. */
export class Refused extends Error {
  /** The name of the error that Rust gets. */
  readonly kind: 'TypeError' | 'RangeError'
  /** `path`: where in the value it is. Without one the value as a whole is too deep or too large. */
  constructor(what: string, path?: readonly (string | number)[]) {
    const at = path?.map((part) => (typeof part === 'number' ? `[${part}]` : `.${part}`)).join('')
    super(`${what}${at ? ` at ${at}` : ''}${path ? `: ${PLAIN}` : ''}`)
    this.kind = path ? 'TypeError' : 'RangeError'
  }
}

const named = (name: string): string => `${/^[aeio]/i.test(name) ? 'an' : 'a'} ${name}`

/** What `value`, which is no plain data, is called in an error. */
export function kindOf(value: unknown): string {
  if (typeof value === 'bigint') return 'a BigInt'
  if (typeof value !== 'object' || value === null) return `a ${typeof value}`
  const made: unknown = Reflect.get(value, 'constructor')
  return named((typeof made === 'function' && made.name) || 'object of a class')
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

/** Writes frames and values, one behind the other. */
export class Writer {
  bytes: Buffer = Buffer.allocUnsafeSlow(ROOM)
  /** Where the next byte goes. */
  at = 0
  #start = 0
  /** How many times in a row most of `bytes` was not needed. */
  #spare = 0
  /** The lists and objects around the value that is written now, and the way to it. */
  readonly #open = new Set<object>()
  #path: (string | number)[] = []
  /** Gives a promise its number, where data may hold some. */
  later: ((promise: PromiseLike<unknown>) => number) | undefined

  /** Begins the frame of an answer to `call`: its length, which `end` fills in, and the call. */
  begin(call: number): void {
    this.length(0)
    this.length(call)
    this.#start = this.at
  }

  end(): void {
    this.bytes.writeUInt32LE(this.at - this.#start, this.#start - HEAD)
  }

  /** Takes back what the frame has so far. */
  again(): void {
    this.at = this.#start
  }

  /** Writes a value into the frame. Throws `Refused` when it can't cross. */
  whole(value: unknown): void {
    this.#open.clear()
    this.#path = []
    try {
      this.#value(value)
    } catch (e) {
      // The way down is as long as the stack was.
      if (e instanceof RangeError) throw new Refused(TOO_DEEP)
      throw e
    }
  }

  /** Makes room for `size` more bytes. */
  room(size: number): void {
    const needed = this.at + size
    if (needed <= this.bytes.length) return
    const larger = Buffer.allocUnsafeSlow(Math.max(needed, this.bytes.length * 2))
    this.bytes.copy(larger, 0, 0, this.at)
    this.bytes = larger
  }

  /** Forgets what was written: it is sent. */
  clear(): void {
    const { length } = this.bytes
    // Room that was needed is needed again soon: made anew each time, it is garbage faster than it is collected.
    this.#spare = this.at * 4 < length ? this.#spare + 1 : 0
    this.at = 0
    if (length > MOST_KEPT || (length > 16 * ROOM && this.#spare > SPARE)) {
      this.bytes = Buffer.allocUnsafeSlow(ROOM)
      this.#spare = 0
    }
  }

  /** Forgets the first `size` bytes, between two frames: those are sent. */
  drop(size: number): void {
    this.bytes.copyWithin(0, size, this.at)
    this.at -= size
  }

  byte(value: number): void {
    this.room(1)
    this.bytes[this.at++] = value
  }

  length(value: number): void {
    this.room(4)
    this.at = this.bytes.writeUInt32LE(value, this.at)
  }

  text(value: string): void {
    this.#text(value)
  }

  /** Bytes as they are. */
  raw(bytes: Uint8Array): void {
    this.#within(bytes.length)
    this.room(bytes.length)
    this.bytes.set(bytes, this.at)
    this.at += bytes.length
  }

  #refuse(what: string): never {
    throw new Refused(what, this.#path)
  }

  #within(size: number): void {
    if (this.at + size > this.#start + BESIDE_FRAME_BYTES)
      throw new Refused(`more than ${BESIDE_FRAME_BYTES / MIB} MiB`)
  }

  #text(text: string): void {
    const units = text.length
    this.#within(4 + units)
    // A unit of UTF-16 takes three bytes at most.
    this.room(4 + units * 3)
    const { bytes } = this
    const start = this.at + 4
    if (units <= SHORT) {
      let i = 0
      for (; i < units; i++) {
        const unit = text.charCodeAt(i)
        if (unit > 127) break
        bytes[start + i] = unit
      }
      if (i === units) {
        bytes.writeUInt32LE(units, this.at)
        this.at = start + units
        return
      }
    }
    const size = bytes.write(text, start, 'utf8')
    // UTF-8 has no form for half of a character, and Bun writes another one in its place.
    if (size !== units && HALF.test(text)) this.#refuse('a text with a lone surrogate')
    this.#within(4 + size)
    bytes.writeUInt32LE(size, this.at)
    this.at = start + size
  }

  #value(value: unknown): void {
    this.#within(1)
    if (typeof value === 'string') {
      this.byte(TEXT)
      this.#text(value)
    } else if (typeof value === 'number') {
      this.#within(9)
      this.room(9)
      this.bytes[this.at++] = NUMBER
      // One NaN for all of them.
      this.at = this.bytes.writeDoubleLE(Number.isNaN(value) ? Number.NaN : value, this.at)
    } else if (typeof value === 'boolean') this.byte(value ? TRUE : FALSE)
    else if (value === undefined) this.byte(UNDEFINED)
    else if (value === null) this.byte(NULL)
    else if (typeof value === 'object') this.#inside(value)
    else this.#refuse(kindOf(value))
  }

  #inside(value: object): void {
    if (this.#open.has(value)) this.#refuse('an object that is inside itself')
    this.#within(5)
    if (this.later && isThenable(value)) {
      this.byte(PROMISE)
      this.length(this.later(value))
      return
    }
    this.#open.add(value)
    if (Array.isArray(value)) this.#list(value)
    else if (isPlainObject(value)) this.#object(value)
    else this.#refuse(kindOf(value))
    this.#open.delete(value)
  }

  /** The value of a field. A getter can give another one each time it is asked. */
  #field(of: object, key: PropertyKey): unknown {
    const field = Reflect.getOwnPropertyDescriptor(of, key)
    if (!field) return this.#refuse('a hole')
    if (field.get || field.set) return this.#refuse('an accessor')
    if (!field.enumerable) return this.#refuse('a field that is not enumerable')
    return field.value
  }

  #list(list: readonly unknown[]): void {
    if (Object.getPrototypeOf(list) !== Array.prototype) this.#refuse(kindOf(list))
    this.byte(LIST)
    this.length(list.length)
    for (let i = 0; i < list.length; i++) {
      this.#path.push(i)
      this.#value(this.#field(list, i))
      this.#path.pop()
    }
    // Its items and `length`. `text.match()` gives a list with fields.
    const keys = Reflect.ownKeys(list)
    if (keys.length !== list.length + 1) {
      const other = keys.find((key) => key !== 'length' && !/^\d+$/.test(String(key)))
      this.#refuse(`a list with the field ${String(other)}`)
    }
  }

  #object(object: Record<PropertyKey, unknown>): void {
    this.byte(OBJECT)
    const keys = Reflect.ownKeys(object)
    this.length(keys.length)
    for (const key of keys) {
      if (typeof key === 'symbol') this.#refuse('an object with a symbol as a key')
      this.#text(key)
      this.#path.push(key)
      this.#value(this.#field(object, key))
      this.#path.pop()
    }
  }
}

/** Reads values that `Writer`, or its Rust side, has written. */
export class Reader {
  readonly #bytes: Buffer
  at = 0
  /** Whether there was a list or an object: only those can be changed. */
  changeable = false
  constructor(bytes: Buffer) {
    this.#bytes = bytes
  }

  length(): number {
    const length = this.#bytes.readUInt32LE(this.at)
    this.at += 4
    return length
  }

  byte(): number {
    return this.#bytes[this.at++] ?? 0
  }

  /** All that is left, in memory of its own: that of the socket is used again. */
  rest(): Buffer<ArrayBuffer> {
    return this.#take(this.#bytes.length - this.at)
  }

  #take(size: number): Buffer<ArrayBuffer> {
    const taken = Buffer.allocUnsafeSlow(size)
    this.#bytes.copy(taken, 0, this.at, this.at + size)
    this.at += size
    return taken
  }

  text(): string {
    const from = this.at + 4
    const to = from + this.length()
    this.at = to
    return this.#bytes.toString('utf8', from, to)
  }

  value(): unknown {
    const what = this.#bytes[this.at++]
    switch (what) {
      case UNDEFINED:
        return undefined
      case NULL:
        return null
      case FALSE:
        return false
      case TRUE:
        return true
      case NUMBER: {
        const number = this.#bytes.readDoubleLE(this.at)
        this.at += 8
        return number
      }
      case TEXT:
        return this.text()
      case LIST:
        return this.#list()
      case OBJECT:
        return this.#object()
      case FILE:
        return this.#file()
      default:
        throw new Error(`[fyrqo] ${what} begins no value`)
    }
  }

  #file(): File {
    const name = this.text()
    const type = this.text()
    const lastModified = this.#bytes.readDoubleLE(this.at)
    this.at += 8
    return new File([this.#take(this.length())], name, { type, lastModified })
  }

  #list(): unknown[] {
    this.changeable = true
    const length = this.length()
    const list: unknown[] = []
    for (let i = 0; i < length; i++) list.push(this.value())
    return list
  }

  #object(): Record<string, unknown> {
    this.changeable = true
    const object: Record<string, unknown> = {}
    for (let left = this.length(); left > 0; left--) {
      const key = this.text()
      const value = this.value()
      // Assigned, it would be the object's prototype.
      if (key === '__proto__')
        Object.defineProperty(object, key, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        })
      else object[key] = value
    }
    return object
  }
}
