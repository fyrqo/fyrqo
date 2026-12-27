/**
 * No object literal has a getter in the code that a server runs for its requests (`#config/read-late` says why): it
 * keeps on Node, Deno and Workers what it refers to until the next full garbage collection. `ONCE` lists those that are
 * made once, for a server or for a build.
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync, Visitor } from 'oxc-parser'
import { compile } from '../packages/fyrqo/src/compiler/transform.ts'

const SRC = join(import.meta.dir, '..', 'packages', 'fyrqo', 'src')
/** What runs in a build, or in the browser alone. */
const ELSEWHERE = ['cli/', 'compiler/', 'dom/', 'targets/', 'api-docs/']

/** By file: how many, and why they are made once. */
const ONCE: Record<string, readonly [number, string]> = {
  'data/drivers.ts': [3, "the app's kv, database and files, one for a server"],
  'realtime/client.ts': [
    3,
    'a connection of the browser; a page that opens one is rendered with one that is closed',
  ],
  'realtime/server.ts': [
    1,
    'one for an open event stream, which stays longer than a collection takes',
  ],
  'realtime/webtransport.ts': [1, 'the same for a WebTransport session'],
  'serve/server.ts': [2, 'the server'],
  'server/session.ts': [2, 'the sessions that say why there is none, made while the modules load'],
}

function gettersIn(file: string, source: string): number {
  let count = 0
  new Visitor({
    ObjectExpression({ properties }) {
      count += properties.filter((p) => p.type === 'Property' && p.kind !== 'init').length
    },
  }).visit(parseSync(file, source).program)
  return count
}

const found = Object.fromEntries(
  readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((f) => f.split('\\').join('/'))
    .filter((f) => /\.tsx?$/.test(f) && !ELSEWHERE.some((dir) => f.startsWith(dir)))
    .map((f) => [f, gettersIn(f, readFileSync(join(SRC, f), 'utf8'))] as const)
    .filter(([, count]) => count > 0),
)

test('an object that is made for each request shares its getters (`readLate`)', () => {
  expect(found).toEqual(Object.fromEntries(Object.entries(ONCE).map(([f, [count]]) => [f, count])))
})

test('the check finds a getter, and a setter', () => {
  expect(gettersIn('a.ts', 'const f = () => ({ get a() { return 1 }, set a(v) {}, b: 1 })')).toBe(2)
  expect(gettersIn('a.ts', 'class A { get a() { return 1 } }')).toBe(0)
})

test('nor has what the compiler writes for the server', () => {
  const page = `export default (p) => <Card {...p.all} title={p.title} sum={1 + p.n}><p>{p.text}</p></Card>`
  const compiled = (mode: 'dom' | 'ssr') =>
    gettersIn('page.js', compile(page, 'page.tsx', { mode }).code)
  expect(compiled('dom')).toBe(3)
  expect(compiled('ssr')).toBe(0)
})
