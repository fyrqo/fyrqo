/** The copies of routes with `revalidate` that the program in Duoryn gives out: what a worker writes and takes away. */
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearShelf,
  duorynShelf,
  shelfFile,
  shelfName,
} from '../../src/serve/hosts/duoryn-shelf.ts'
import type { ShelvedCopy } from '../../src/serve/types.ts'

const copy = (more: Partial<ShelvedCopy> = {}): ShelvedCopy => ({
  route: '/news',
  status: 200,
  headers: [
    ['content-type', 'text/html'],
    ['x-a', 'b'],
  ],
  body: 'ü',
  time: 1000,
  until: 2000,
  tags: ['news'],
  most: 2,
  ...more,
})

let folder = ''
const there = (): string[] =>
  existsSync(join(folder, 'shelf')) ? readdirSync(join(folder, 'shelf')).sort() : []
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'fyrqo-shelf-'))
  writeFileSync(join(folder, 'shelved'), '/news\n/list')
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

test('a file has the address, the times, the status and the headers of its copy', () => {
  const file = shelfFile('a.example/news', copy())
  const length = file?.readUInt32LE(0) ?? 0
  expect(String(file?.subarray(4, 4 + length)).split('\n')).toEqual([
    'a.example/news',
    '1000',
    '2000',
    '200',
    'text/html',
    'x-a',
    'b',
  ])
  expect(String(file?.subarray(4 + length))).toBe('ü')
  // The program would say these differently from the JavaScript.
  expect(shelfFile('a.example/news', copy({ headers: [['x-a', 'é']] }))).toBeUndefined()
})

test('an address that is no good name of a file has none', () => {
  expect(shelfName('a.example/news?a=1#de')).toBe('a.example!news?a=1#de')
  expect(shelfName('a.example/a!b')).toBeUndefined()
  expect(shelfName(`a.example/${'x'.repeat(200)}`)).toBeUndefined()
})

test('only copies of the routes that the program names are written, the newest of them', () => {
  const shelf = duorynShelf(folder)
  shelf.put('a/other', copy({ route: '/other' }))
  expect(there()).toEqual([])
  for (const name of ['one', 'two', 'three']) shelf.put(`a/${name}`, copy())
  expect(there()).toEqual(['a!three', 'a!two'])
  shelf.take('a/two')
  expect(there()).toEqual(['a!three'])
  shelf.drop((key, tags) => key === 'a/three' && tags.includes('news'))
  expect(there()).toEqual([])
})

test('a copy that is gone is written again, and one that is there is not', () => {
  const shelf = duorynShelf(folder)
  shelf.put('a/one', copy())
  shelf.put('a/one', copy({ body: 'the same time' }))
  expect(readFileSync(join(folder, 'shelf', 'a!one'), 'utf8')).toEndWith('ü')
  clearShelf(folder)
  expect(there()).toEqual([])
  shelf.put('a/one', copy({ body: 'anew' }))
  expect(readFileSync(join(folder, 'shelf', 'a!one'), 'utf8')).toEndWith('anew')
})

test('a worker takes away what another has put there', () => {
  const [one, other] = [duorynShelf(folder), duorynShelf(folder)]
  one.put('a/one', copy())
  other.put('a/two', copy())
  other.take('a/one')
  expect(there()).toEqual(['a!two'])
})

test('a disk that takes no more costs one line, and no answer', () => {
  const said = spyOn(console, 'error').mockImplementation(() => {})
  const shelf = duorynShelf(folder)
  writeFileSync(join(folder, 'shelf'), 'no folder')
  for (let i = 0; i < 3; i++) shelf.put('a/one', copy())
  expect(said).toHaveBeenCalledTimes(1)
  said.mockRestore()
})

test('without a list of routes there are no copies', () => {
  rmSync(join(folder, 'shelved'))
  duorynShelf(folder).put('a/one', copy())
  expect(there()).toEqual([])
})
