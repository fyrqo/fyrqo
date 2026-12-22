import { describe, expect, test } from 'bun:test'
import { runInScope } from '#core'
import { I18N_KEY, m, plural, select, t } from '../../src/i18n/index.ts'

const scope = (locale: string, catalog: (string | string[] | null)[]) => ({
  data: new Map<unknown, unknown>([[I18N_KEY, { locale, catalog, protocol: 'https:' }]]),
})

describe('lookups on the server', () => {
  test('the request locale’s translation, else the source', () => {
    const s = scope('es', ['Hola {name}', null])
    expect(runInScope(s, () => t(0, 'Hello {name}', { name: 'Ada' }))).toBe('Hola Ada')
    expect(runInScope(s, () => t(1, 'Bye'))).toBe('Bye')
    expect(t(0, 'Hello {name}', { name: 'Ada' })).toBe('Hello Ada')
  })

  test('m() keeps tags as rendered values', () => {
    const s = scope('es', ['<0>Lee</0> esto'])
    const out = runInScope(s, () => m(0, '<0>Read</0> this', undefined, [(c) => ({ b: c })]))
    expect(out).toEqual([{ b: ['Lee'] }, ' esto'])
  })

  test('plural picks the form by the locale’s rules', () => {
    const forms = { one: '# item', other: '# items' }
    expect(plural(1, forms)).toBe('1 item')
    expect(plural(2, forms)).toBe('2 items')
    const ar = scope('ar', [['لا عناصر', 'عنصر', 'عنصران', '# عناصر', '# عنصرًا', '# عنصر']])
    expect(runInScope(ar, () => [0, 1, 2, 3, 11, 100].map((n) => plural(n, forms, 0)))).toEqual([
      'لا عناصر',
      'عنصر',
      'عنصران',
      '3 عناصر',
      '11 عنصرًا',
      '100 عنصر',
    ])
    // Untranslated in Arabic: the source's English forms, by English rules.
    expect(runInScope(scope('ar', [null]), () => plural(3, forms, 0))).toBe('3 items')
  })

  test('select', () => {
    expect(select('female', { female: 'She', other: 'They' })).toBe('She')
    expect(select('constructor', { other: 'Other' })).toBe('Other')
    expect(select('x', { female: 'She', other: 'They' })).toBe('They')
  })
})
