/** Types from the TypeScript of the app, for a target that has to know them. */
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { askTypes } from '../../src/compiler/targets/checker.ts'
import { typeText, unknownIn } from '../../src/compiler/targets/types.ts'

const root = resolve(import.meta.dir, '../..')
const folder = mkdtempSync(join(tmpdir(), 'fyrqo-checker-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

test('an app without TypeScript hears what to install', async () => {
  const app = join(folder, 'none')
  mkdirSync(app)
  await expect(askTypes(app, new Map())).rejects.toThrow(
    `there is no TypeScript in ${app}. Install it: bun add -d typescript@^7.1`,
  )
})

test('so does one with an older TypeScript', async () => {
  const typescript = join(folder, 'old', 'node_modules', 'typescript')
  mkdirSync(typescript, { recursive: true })
  writeFileSync(
    join(typescript, 'package.json'),
    '{ "name": "typescript", "version": "5.9.0", "main": "./index.js" }',
  )
  writeFileSync(join(typescript, 'index.js'), '')
  await expect(askTypes(join(folder, 'old'), new Map())).rejects.toThrow(
    'takes TypeScript 7.1 or later',
  )
})

const SOURCE = `
import type { Shape } from './shape.ts'
interface Node { kids: Node[]; up: Node | null; name?: string }
type Kind = 'a' | 'b'
enum Level { Low }
export function f(node: Node, kind: Kind, any: any, pair: [number, string], level: Level) {
  const name = node.name
  const list = [1, null]
  const table: Record<string, number> = {}
  const mixed: string | number = String(name)
  const deep = [{ any }]
  if (name) return name
  return kind
}
export const g = <T,>(x: T) => x
export const h = (shape: Shape): void => {}
`

test('types, as the code has narrowed them', async () => {
  const file = join(root, 'example.ts')
  const at = (text: string, from = 0): number => SOURCE.indexOf(text, from)
  const names = {
    node: at('node: Node'),
    kind: at('kind: Kind'),
    any: at('any: any'),
    pair: at('pair: ['),
    level: at('level: Level'),
    name: at('name = node'),
    narrowed: at('name\n', at('if (name)')),
    list: at('list ='),
    table: at('table:'),
    deep: at('deep ='),
    shape: at('shape: Shape'),
  }
  const files = new Map([
    [
      file,
      {
        source: SOURCE,
        names: Object.values(names),
        functions: [at('f(node'), at('g = <T'), at('h = (')],
      },
    ],
    // One file sees the other as it is given here, not as it is on the disk.
    [
      join(root, 'shape.ts'),
      { source: 'export interface Shape { x: number }', names: [], functions: [] },
    ],
  ])
  const types = (await askTypes(root, files)).get(file)
  const told = Object.entries(names).map(([name, offset]) => {
    const type = types?.at(offset)
    return [name, type && typeText(type), type && unknownIn(type)]
  })
  expect(told).toEqual([
    ['node', 'Node', undefined],
    ['kind', 'string', undefined],
    ['any', '`any`', '`any`'],
    ['pair', 'a tuple', 'a tuple'],
    ['level', 'an enum', 'an enum'],
    ['name', 'string | undefined', undefined],
    ['narrowed', 'string', undefined],
    ['list', '(number | null)[]', undefined],
    ['table', 'an object used as a table', 'an object used as a table'],
    ['deep', '{ any }[]', '`any` (the field `any` of an object)'],
    ['shape', 'Shape', undefined],
  ])
  const f = types?.signature(at('f(node'))
  expect(f && [f.params.length, typeText(f.gives), f.generic]).toEqual([5, 'string', false])
  expect(types?.signature(at('g = <T'))?.generic).toBe(true)
  const h = types?.signature(at('h = ('))
  expect(h && typeText(h.gives)).toBe('undefined')
})
