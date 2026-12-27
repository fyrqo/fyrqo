import '../dom/setup.ts'
import { afterAll, expect, test } from 'bun:test'

const before = document.documentElement.lang
afterAll(() => {
  document.documentElement.lang = before
})

test('an island of an app without `i18n` has the language of its document', async () => {
  for (const [lang, code] of [
    ['de', 'de'],
    ['', 'en'],
  ] as const) {
    document.documentElement.lang = lang
    // A copy of its own: the module reads the language once.
    const fresh = `../../src/i18n/index.ts?untranslated-${lang}`
    const i18n = (await import(fresh)) as typeof import('../../src/i18n/index.ts')
    expect([i18n.locale(), i18n.formatLocale()]).toEqual([code, code])
  }
})
