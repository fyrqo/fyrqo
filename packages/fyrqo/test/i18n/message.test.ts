import { describe, expect, test } from 'bun:test'
import {
  escapeMessage,
  parts,
  plain,
  pluralCategories,
  pluralCategory,
} from '../../src/i18n/message.ts'

const tag = (name: string) => (children?: unknown[]) => ({ name, children })

describe('messages', () => {
  test('slots and text', () => {
    // Adjacent text is one string (one text node, as the server renders it).
    expect(parts('Hi {name}, {0} left', { name: 'Ada', 0: 3 })).toEqual([
      'Hi ',
      'Ada, ',
      3,
      ' left',
    ])
  })

  test('tags wrap their content; self-closing tags render alone', () => {
    expect(
      parts('Go <0>to {where}</0> or <1/>!', { where: 'docs' }, [tag('a'), tag('br')]),
    ).toEqual([
      'Go ',
      { name: 'a', children: ['to ', 'docs'] },
      ' or ',
      { name: 'br', children: undefined },
      '!',
    ])
  })

  test('translations reorder tags and slots', () => {
    expect(plain(parts('<0>{n}</0> before', { n: 2 }, [(c) => c]))).toBe('2 before')
  })

  test('escapes read as text', () => {
    expect(plain(parts(escapeMessage('a {b} <0> \\ c')))).toBe('a {b} <0> \\ c')
  })

  test('# is the count in plural forms', () => {
    expect(plain(parts('# items', undefined, undefined, '3'))).toBe('3 items')
    expect(plain(parts('\\# items', undefined, undefined, '3'))).toBe('# items')
  })

  test('plural categories by locale; non-integers are other', () => {
    expect(pluralCategories('ar')).toEqual(['zero', 'one', 'two', 'few', 'many', 'other'])
    expect(pluralCategories('ja')).toEqual(['other'])
    expect(pluralCategory('en', 1)).toBe('one')
    expect(pluralCategory('en', 1.5)).toBe('other')
    expect(pluralCategory('ar', 3)).toBe('few')
  })
})
