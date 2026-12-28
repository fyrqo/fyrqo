// Runs in real Node and Deno: the light headers of their hosts say and do what the host's own `Headers` do.
import assert from 'node:assert/strict'
import { lateHeaders, plainPairs, takeHeaders } from '../../src/serve/hosts/late-headers.ts'

const Native = globalThis.Headers

/** What `run` gives or throws, as something that can be compared. */
function told(run: () => unknown): unknown {
  try {
    return run()
  } catch (e) {
    return e instanceof Error ? ['throws', e.name] : e
  }
}

const NAMES = [
  'x-a',
  'X-A',
  'content-type',
  'set-cookie',
  'Set-Cookie',
  'bad name',
  '',
  'é',
  'x_y',
  'vary',
]
const VALUES = ['1', '', ' 1 ', 'a b', 'é', 'a\u0001', 'a\nb', '\t', 'x'.repeat(300)]
let seed = 11
const pick = <T>(of: readonly T[]): T => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return of[Math.floor((seed / 2147483648) * of.length)] as T
}

type Step = (h: Headers) => unknown
/** One thing an app may do, with a name and a value of the lists. */
function step(): [text: string, run: Step] {
  const [name, value] = [pick(NAMES), pick(VALUES)]
  const steps: Record<string, Step> = {
    get: (h) => h.get(name),
    has: (h) => h.has(name),
    set: (h) => h.set(name, value),
    append: (h) => h.append(name, value),
    delete: (h) => h.delete(name),
    cookies: (h) => h.getSetCookie(),
    all: (h) => [...h],
    names: (h) => [...h.keys()],
    values: (h) => [...h.values()],
    each: (h) => {
      const seen: unknown[] = []
      h.forEach((v, k, of) => {
        seen.push([k, v, of instanceof Headers])
      })
      return seen
    },
    copy: (h) => [...new Headers(h)],
    'as those of an answer': (h) => [...new Response('x', { headers: h }).headers],
    'as those of a request': (h) => [...new Request('http://a.test/', { headers: h }).headers],
    'a wrong call': (h) => Reflect.apply(h.get, h, []),
    'a wrong value': (h) => Reflect.apply(h.set, h, [name, 5]),
  }
  const key = pick(Object.keys(steps))
  return [`${key} ${name}: ${value.slice(0, 9)}`, steps[key] ?? (() => {})]
}

const INITS: (() => HeadersInit | undefined)[] = [
  () => undefined,
  () => ({}),
  () => ({ 'x-a': '1', vary: 'accept' }),
  () => ({ 'X-A': '1', 'x-a': '2' }),
  () => ({ 'x-a': ' 1 ' }),
  () => [
    ['x-a', '1'],
    ['x-a', '2'],
  ],
  () => [
    ['set-cookie', 'a=1'],
    ['set-cookie', 'b=2'],
  ],
  () => new Headers({ 'x-a': '1', 'set-cookie': 'a=1' }),
  () => new Map([['x-a', '1']]) as unknown as HeadersInit,
  () => lateHeaders({ 'x-a': '1' }),
  () => ({ 'bad name': '1' }),
  () => [['x-a']] as unknown as HeadersInit,
]

for (let round = 0; round < 6000; round++) {
  const init = pick(INITS)
  const [late, own] = [told(() => lateHeaders(init())), told(() => new Native(init()))]
  if (!(late instanceof Headers) || !(own instanceof Headers)) {
    assert.deepEqual(late, own)
    continue
  }
  const done: string[] = []
  for (let i = 0; i < 8; i++) {
    const [text, run] = step()
    done.push(text)
    assert.deepEqual(
      told(() => run(late)),
      told(() => run(own)),
      `${init}: ${done.join(', ')}`,
    )
  }
  assert.deepEqual([...late], [...own], `${init}: ${done.join(', ')}`)
}

// They stay light for what most answers have, and a copy is one of its own.
const light = lateHeaders({ 'content-type': 'text/html' })
light.set('cache-control', 'no-cache')
light.delete('content-type')
const copy = lateHeaders(light)
light.set('x-a', '1')
assert.deepEqual(plainPairs(light), [
  ['cache-control', 'no-cache'],
  ['x-a', '1'],
])
assert.deepEqual(plainPairs(copy), [['cache-control', 'no-cache']])
assert.equal(plainPairs(new Native()), undefined)
light.set('x-b', 'a\u0001')
assert.equal(plainPairs(light), undefined)

// In the place of the host's class: an app sees the same.
takeHeaders()
assert.notEqual(Headers, Native)
assert.deepEqual(plainPairs(new Headers({ 'x-a': '1' })), [['x-a', '1']])
for (const own of [new Headers(), new Native(), new Response('x').headers])
  assert.deepEqual(
    [own instanceof Headers, own instanceof Native, own.constructor],
    [true, true, Headers],
  )
assert.deepEqual([Headers.name, Headers.length], [Native.name, Native.length])
assert.throws(() => Reflect.apply(Headers, undefined, []), { name: 'TypeError' })
for (const wrong of [null, 5, 'x-a: 1'])
  assert.deepEqual(
    told(() => [...Reflect.construct(Headers, [wrong])]),
    told(() => [...Reflect.construct(Native, [wrong])]),
  )
class Own extends Headers {
  more(): string {
    return `${this.get('x-a')}!`
  }
}
const own = new Own({ 'X-A': '1' })
assert.deepEqual([own.more(), own instanceof Own, [...own]], ['1!', true, [['x-a', '1']]])
