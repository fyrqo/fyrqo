/** What a build tells the Duoryn compiler of an app's languages. */
import type { Speech } from '../../../src/compiler/duoryn/speech.ts'

const CATALOG: Readonly<Record<string, readonly (string | string[])[]>> = {
  es: ['Hola', '<0>{n}</0> puntos', ['# cosa', '# cosas', '# cosas'], 'a \\{b\\} & c'],
}

/** An app in two languages. */
export const speech: Speech = {
  languages: [
    { code: 'en', name: 'English', dir: 'ltr' },
    { code: 'es', name: 'Español', dir: 'ltr' },
  ],
  source: 'en',
  translated: true,
  localized: (_file, text) => text,
  entry: (language, id) => CATALOG[language]?.[id],
  messages: new Map(),
  texts: {},
  heads: new Map([['Shop', ['Shop', 'Tienda']]]),
  chunk: () => undefined,
  link: (href, to, language) => ((to ?? language) === 'en' ? href : `/es${href}`),
  plurals: (language) =>
    language === 'es'
      ? { categories: ['one', 'many', 'other'], digits: `212${'2'.repeat(1999)}` }
      : { categories: ['one', 'other'], digits: `101${'1'.repeat(1999)}` },
}

/** An app without `i18n`. */
export const oneLanguage: Speech = {
  ...speech,
  languages: speech.languages.slice(0, 1),
  translated: false,
  entry: () => undefined,
  heads: new Map(),
  link: (href) => href,
}
