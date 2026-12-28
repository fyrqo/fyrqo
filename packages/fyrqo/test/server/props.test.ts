/** The properties of a component as the compiler writes them for the server. */
import { expect, test } from 'bun:test'
import { mergeProps, props } from '../../src/server/props.ts'

test('a property marked with `*` is read late, and all keep their order', () => {
  const read: string[] = []
  const p: Record<string, unknown> = {}
  const made = props('id *title data-x *children', {
    id: 'a',
    title: () => {
      read.push('title')
      return 'T'
    },
    'data-x': () => 'a function stays one',
    children: () => ['c'],
  })
  expect(read).toEqual([])
  expect(Object.keys(made)).toEqual(['id', 'title', 'data-x', 'children'])
  Object.assign(p, made)
  expect(read).toEqual(['title'])
  expect(p.title).toBe('T')
  expect(p['data-x']).toBeFunction()
  expect(p.children).toEqual(['c'])
})

test('the last one that has a name gives its value, in the place of the first', () => {
  let n = 0
  const made = mergeProps(
    { a: 1, b: 2 },
    false,
    undefined,
    props('*c *a', { c: () => ++n, a: () => 'late' }),
    { b: undefined },
  )
  expect(n).toBe(0)
  expect(Object.keys(made)).toEqual(['a', 'b', 'c'])
  expect([made.a, made.b, made.c, made.c]).toEqual(['late', undefined, 1, 2])
})

test('one merged from merged ones reads through, also with a getter of the app’s own', () => {
  let title = 'x'
  const app = {
    get own() {
      return title
    },
  }
  const made = mergeProps(mergeProps(app, props('*title', { title: () => title })), { id: 1 })
  title = 'y'
  expect([made.own, made.title, made.id]).toEqual(['y', 'y', 1])
})
