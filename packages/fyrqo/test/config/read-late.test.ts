import { expect, test } from 'bun:test'
import { readLate } from '../../src/config/read-late.ts'

let made = 0
const withFields = readLate<{ url: string }, { url: string; id: string }>(
  { url: (of) => of.url, id: (of) => `${of.url}#${++made}` },
  {
    url(of, url) {
      of.url = url
    },
  },
)

test('a field is made when it is read, from what belongs to its object', () => {
  const a = withFields({ name: 'a' }, { url: '/a' })
  const b = withFields({ name: 'b' }, { url: '/b' })
  expect(made).toBe(0)
  expect([a.id, b.id]).toEqual(['/a#1', '/b#2'])
  a.url = '/c'
  expect([a.url, b.url]).toEqual(['/c', '/b'])
  expect(() => Object.assign(a, { id: 'x' })).toThrow(TypeError)
})

test('it is an own field, which a copy has as a value', () => {
  const a = withFields({ name: 'a' }, { url: '/a' })
  expect(Object.keys(a)).toEqual(['name', 'id', 'url'])
  const copy = { ...a }
  expect(copy.id).toBe(copy.id)
  expect(Object.getOwnPropertySymbols(copy)).toEqual([])
  const child: typeof a = Object.create(a)
  expect(child.url).toBe('/a')
})

test('all objects have the same getter', () => {
  const getter = (o: object) => Object.getOwnPropertyDescriptor(o, 'id')?.get
  const one = getter(withFields({}, { url: '/a' }))
  expect(one).toBeFunction()
  expect(getter(withFields({}, { url: '/b' }))).toBe(one)
})
