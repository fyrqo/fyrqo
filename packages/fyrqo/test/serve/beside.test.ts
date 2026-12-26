/**
 * The JavaScript beside a Rust server (RFC 0046 §4), its own side: the values, what is refused, and how a call is
 * answered. `crates/fyrqo-server/tests/beside.rs` runs it with the server.
 */
import { describe, expect, spyOn, test } from 'bun:test'
import { BESIDE_FRAME_BYTES } from '#config/defaults-beside'
import { deserialize } from '#config/serial'
import { Beside, frames, type Units } from '#serve/beside'
import { HEAD, Reader, Writer } from '#serve/beside-values'
import { error, json, notFound, redirect } from '#server'
import table from '../spec/fixtures/beside.json'

/** The payload of a frame with `value` alone. */
function written(value: unknown): Buffer {
  const out = new Writer()
  out.begin(1)
  out.whole(value)
  out.end()
  expect(out.bytes.readUInt32LE(0)).toBe(out.at - HEAD)
  return Buffer.from(out.bytes.subarray(HEAD, out.at))
}

const ANSWERS = ['value', 'returned', 'thrown', 'failed'] as const

/** Calls `unit` as the Rust server does, and reads the answer. */
const call = (unit: Units[string], ...args: unknown[]) => callAs('src/lib/a.ts#unit', unit, args)

async function callAs(
  name: string,
  unit: Units[string],
  args: unknown[],
): Promise<[string, unknown]> {
  const { promise, resolve } = Promise.withResolvers<Buffer>()
  const beside = new Beside({ [name]: unit }, () =>
    resolve(Buffer.from(beside.out.bytes.subarray(0, beside.out.at))),
  )
  const id = Buffer.from(name)
  const count = (n: number) => Buffer.from(Uint32Array.of(n).buffer)
  beside.call(
    7,
    Buffer.concat([count(id.length), id, count(args.length), ...args.map((arg) => written(arg))]),
  )
  const answer = await promise
  expect([answer.readUInt32LE(0), answer.readUInt32LE(4)]).toEqual([answer.length - HEAD, 7])
  return [ANSWERS[answer[HEAD] ?? -1] ?? 'unknown', new Reader(answer.subarray(HEAD + 1)).value()]
}

/** The message of the error that a call fails with. */
async function failure(unit: Units[string], ...args: unknown[]): Promise<string> {
  const [how, said] = await call(unit, ...args)
  expect(how).toBe('failed')
  expect(said).toMatchObject({ name: expect.stringMatching(/^(Type|Range)Error$/) })
  return typeof said === 'object' && said && 'message' in said ? String(said.message) : ''
}

describe('values', () => {
  test.each(table)('$name', ({ value, bytes }) => {
    const plain = deserialize(value)
    expect(written(plain).toString('hex')).toBe(bytes)
    const reader = new Reader(Buffer.from(bytes, 'hex'))
    const back = reader.value()
    expect(reader.at).toBe(bytes.length / 2)
    expect(back).toStrictEqual(plain)
    // Key by key in the same order, and -0 as -0.
    expect(written(back).toString('hex')).toBe(bytes)
  })

  test('random values come back as they were', () => {
    let seed = 46
    const random = (below: number): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff
      return (seed >> 8) % below
    }
    const float = new Float64Array(1)
    const words = new Uint32Array(float.buffer)
    const text = () =>
      String.fromCodePoint(
        ...Array.from({ length: random(40) }, () => [97, 0, 233, 0x65e5, 0x1f600][random(5)] ?? 0),
      )
    const make = (depth: number): unknown => {
      switch (random(depth > 0 ? 8 : 6)) {
        case 0:
          return undefined
        case 1:
          return null
        case 2:
          return random(2) === 1
        case 3:
          return random(1000) - 500
        case 4:
          words.set([random(2 ** 23) * 512 + random(512), random(2 ** 23) * 512 + random(512)])
          return float[0]
        case 5:
          return text()
        case 6:
          return Array.from({ length: random(6) }, () => make(depth - 1))
        default:
          return Object.fromEntries(
            Array.from({ length: random(6) }, () => [text(), make(depth - 1)]),
          )
      }
    }
    for (let i = 0; i < 2000; i++) {
      const value = make(5)
      const bytes = written(value)
      const back = new Reader(bytes).value()
      expect(back).toStrictEqual(value)
      expect(written(back).equals(bytes)).toBe(true)
    }
  })

  test('two references to one object become two copies', () => {
    const shared = { a: 1 }
    const back = new Reader(written([shared, shared])).value()
    expect(back).toStrictEqual([{ a: 1 }, { a: 1 }])
    expect(Array.isArray(back) && back[0] !== back[1]).toBe(true)
  })

  test('a frame may come in pieces of any size', () => {
    const payloads = ['', 'a', 'x'.repeat(5000), 'end'].map((text) => Buffer.from(text))
    const all = Buffer.concat(
      payloads.flatMap((p, i) => [Buffer.from(Uint32Array.of(p.length, i + 1).buffer), p]),
    )
    for (const size of [1, 3, 8, 9, 1000, all.length]) {
      const seen: [number, string][] = []
      const receive = frames((number, payload) => seen.push([number, payload.toString()]))
      for (let at = 0; at < all.length; at += size) receive(all.subarray(at, at + size))
      expect(seen).toEqual(payloads.map((p, i) => [i + 1, p.toString()]))
    }
  })
})

describe('what is not plain data is refused, with its place', () => {
  class Point {
    x = 1
  }
  class Row extends Array {}
  const own = (fields: object, more: PropertyDescriptorMap) => Object.defineProperties(fields, more)
  const inside: Record<string, unknown> = { list: [] }
  inside.list = [inside]
  const holes: unknown[] = [1]
  holes[2] = 3
  const values: [string, unknown][] = [
    ['a Date at .created', { created: new Date() }],
    ['a Date', new Date()],
    ['a function at .f', { f: () => 1 }],
    ['a function at [1]', [1, class {}]],
    ['a symbol at .s', { s: Symbol('s') }],
    ['a BigInt at .rows[0].id', { rows: [{ id: 1n }] }],
    ['a Map', new Map()],
    ['a Set', new Set()],
    ['a Point at .at', { at: new Point() }],
    ['a Row', Row.from([1])],
    ['a Uint8Array', new Uint8Array(2)],
    ['an ArrayBuffer', new ArrayBuffer(2)],
    ['a RegExp', /a/],
    ['a URL', new URL('https://acme.test')],
    ['an Error at .cause', { cause: new Error('a') }],
    ['a Promise at .later', { later: Promise.resolve(1) }],
    ['a Response at .r', { r: redirect('/') }],
    ['a HttpError at .e', { e: notFound() }],
    [
      'an accessor at .now',
      {
        get now() {
          return 1
        },
      },
    ],
    [
      'an accessor at [0]',
      Object.defineProperty([1], 0, { get: () => 1, enumerable: true, configurable: true }),
    ],
    ['a field that is not enumerable at .hidden', own({}, { hidden: { value: 1 } })],
    ['an object with a symbol as a key at .a', { a: { [Symbol('s')]: 1 } }],
    ['a list with the field index', 'slug'.match(/u/)],
    ['a hole at [1]', holes],
    ['an object that is inside itself at .list[0]', inside],
    ['a text with a lone surrogate at .t', { t: `a\ud800${'b'.repeat(30)}` }],
    ['a text with a lone surrogate', { '\udc00': 1 }],
  ]
  test.each(values)('%s', async (what, value) => {
    const message = `unit() returned ${what}: only plain data goes from JavaScript to Rust`
    expect(await failure(() => value)).toBe(message)
    expect(await failure(async () => value)).toBe(message)
  })

  test('an expression is named by its file', async () => {
    const [, said] = await callAs('src/routes/x/+page.tsx#0', () => ({ created: new Date() }), [])
    expect(said).toEqual({
      name: 'TypeError',
      message:
        'the JavaScript of src/routes/x/+page.tsx returned a Date at .created: only plain data goes from JavaScript to Rust',
    })
  })

  test('a refusal that names something odd or endless is still an answer', async () => {
    const list = Object.assign([1], { '\ud800': 1 })
    expect(await failure(() => list)).toBe(
      'unit() returned a list with the field \ufffd: only plain data goes from JavaScript to Rust',
    )
    const long = { ['k'.repeat(BESIDE_FRAME_BYTES - 100)]: new Date() }
    expect((await failure(() => long)).length).toBe(1000)
    const thrown = new Proxy([], {
      ownKeys: () => {
        throw new Error('\udc00'.repeat(5000))
      },
    })
    expect(await call(() => thrown)).toEqual([
      'failed',
      { name: 'Error', message: '\ufffd'.repeat(1000) },
    ])
  })

  test('nested too deep, and too large', async () => {
    let deep: unknown = 1
    for (let i = 0; i < 200_000; i++) deep = [deep]
    expect(await failure(() => deep)).toBe('unit() returned a value that is nested too deep')
    const large = 'a'.repeat(BESIDE_FRAME_BYTES / 2)
    expect(await failure(() => [large, large])).toBe('unit() returned more than 32 MiB')
    // One list, many times over.
    let wide: unknown = ['a']
    for (let i = 0; i < 40; i++) wide = [wide, wide]
    expect(await failure(() => wide)).toBe('unit() returned more than 32 MiB')
  })
})

describe('answers', () => {
  test('a value, awaited', async () => {
    const add = (a: unknown, b: unknown) => Number(a) + Number(b)
    expect(await call(add, 1, 2)).toEqual(['value', 3])
    expect(await call(async (a) => [a], { b: undefined })).toEqual(['value', [{ b: undefined }]])
    expect(await call(() => {})).toEqual(['value', undefined])
  })

  test('error(), notFound() and redirect(), returned or thrown', async () => {
    const answers: [() => unknown, unknown][] = [
      [() => error(403, 'No'), { status: 403, message: 'No' }],
      [() => notFound(), { status: 404, message: 'Not found' }],
      [() => redirect('/né', 308), { status: 308, headers: [['location', '/n%C3%A9']] }],
    ]
    for (const [make, said] of answers) {
      expect(await call(make)).toEqual(['returned', said])
      expect(await call(async () => make())).toEqual(['returned', said])
      expect(
        await call(() => {
          throw make()
        }),
      ).toEqual(['thrown', said])
    }
    const body = 'a Response with a body: only plain data goes from JavaScript to Rust'
    expect(await failure(() => json({}))).toBe(`unit() returned ${body}`)
    expect(await failure(() => Promise.reject(json({})))).toBe(`unit() threw ${body}`)
  })

  test('an error keeps its name and message, and its stack is in the log alone', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      class ParseError extends SyntaxError {
        override name = 'ParseError'
      }
      const thrown: [unknown, string, string][] = [
        [new Error('no "slug"'), 'Error', 'no "slug"'],
        [new RangeError(''), 'RangeError', ''],
        [new ParseError('line 1\nline 2'), 'ParseError', 'line 1\nline 2'],
        [new Error('half \ud800'), 'Error', 'half \ufffd'],
        ['text', 'Error', 'text'],
        [undefined, 'Error', 'undefined'],
        [{ toString: () => 'its text' }, 'Error', 'its text'],
        [Object.create(null), 'Error', 'an object'],
      ]
      for (const [error, name, message] of thrown)
        expect(await call(() => Promise.reject(error))).toEqual(['failed', { name, message }])
      // That of a function in another language says whether it stopped.
      const stopped = Object.assign(new Error('no price'), { name: 'DuorynError', failed: true })
      expect(await call(() => Promise.reject(stopped))).toEqual([
        'failed',
        { name: 'DuorynError', message: 'no price', failed: true },
      ])
      expect(log).toHaveBeenCalledTimes(thrown.length + 1)
      expect(log.mock.calls[0]?.join(' ')).toMatch(
        /^\[fyrqo\] unit\(\) failed: Error: no "slug"\n +at /,
      )
    } finally {
      log.mockRestore()
    }
  })

  test('a function that the build does not have', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    const out: string[] = []
    const beside = new Beside({}, () =>
      out.push(beside.out.bytes.toString('utf8', 0, beside.out.at)),
    )
    beside.call(1, Buffer.from('\u0008\0\0\0toString\0\0\0\0'))
    expect(out.join()).toContain('The build has no JavaScript for toString')
    log.mockRestore()
  })
})

describe('an argument that the function changed is an error', () => {
  const change = (fields: object) => (value: object) => Object.assign(value, fields)
  const inList = (edit: (list: unknown[]) => unknown) => (value: object) => {
    if ('list' in value && Array.isArray(value.list)) edit(value.list)
  }
  const changes: [string, (value: object) => unknown][] = [
    ['a field', change({ a: 2 })],
    ['a new field', change({ b: undefined })],
    ['a field that is gone', (v) => Reflect.deleteProperty(v, 'a')],
    ['the order of the fields', (v) => Reflect.deleteProperty(v, 'a') && change({ a: 1 })(v)],
    ['-0', change({ zero: -0 })],
    ['a list', inList((list) => list.push(1))],
    ['the order of a list', inList((list) => list.reverse())],
    ['a Date in it', change({ a: new Date() })],
    ['itself in it', (v) => change({ a: v })(v)],
  ]
  test.each(changes)('%s', async (_, edit) => {
    const value = { a: 1, zero: 0, list: [1, 2] }
    const run = (_: unknown, given: unknown) => {
      if (typeof given === 'object' && given) edit(given)
      return 'done'
    }
    const later = async (first: unknown, given: unknown) => {
      await Bun.sleep(1)
      return run(first, given)
    }
    const message = 'unit() changed argument 2: Rust keeps the value as it was'
    expect(await failure(run, [], value)).toBe(message)
    expect(await failure(later, [], value)).toBe(message)
  })

  test('one that it only read, or returned, is none', async () => {
    const value = { b: 1, a: [{ c: undefined }], ...JSON.parse('{"__proto__":1}') }
    expect(await call((v) => v, value)).toEqual(['value', value])
    // Its parameters are its own.
    const own = (...args: unknown[]) => args.splice(0).length
    expect(await call(own, value, [1])).toEqual(['value', 2])
  })
})

test('the room that answers needed is kept for the next ones, and given back when it is not needed', () => {
  const out = new Writer()
  const first = out.bytes
  const large = new Uint8Array(1_500_000)
  const send = (bytes: Uint8Array): void => {
    out.begin(1)
    out.raw(bytes)
    out.end()
    out.clear()
  }
  send(large)
  const kept = out.bytes
  expect(kept.length).toBeGreaterThan(large.length)
  for (let i = 0; i < 1000; i++) send(large)
  expect(out.bytes).toBe(kept)
  for (let i = 0; i < 90; i++) send(large.subarray(0, 100))
  expect(out.bytes).toBe(kept)
  for (let i = 0; i < 90; i++) send(large.subarray(0, 100))
  expect(out.bytes.length).toBe(first.length)
  // One that is larger than any that is kept.
  send(new Uint8Array(5_000_000))
  expect(out.bytes.length).toBe(first.length)
})

test('what a slow socket has taken leaves the buffer, and the rest stays as it was', () => {
  const out = new Writer()
  out.begin(1)
  out.text('gone')
  out.end()
  const sent = out.at
  out.begin(2)
  out.text('stays')
  out.end()
  const rest = Buffer.from(out.bytes.subarray(sent, out.at))
  out.drop(sent)
  expect(out.bytes.subarray(0, out.at)).toEqual(rest)
  out.begin(3)
  out.text('next')
  out.end()
  expect(out.bytes.readUInt32LE(rest.length + 4)).toBe(3)
})
