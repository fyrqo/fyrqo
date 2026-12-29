/** The methods that read an end, a part or an item of a text or a list, with places outside of it and inside of an emoji. */

const PLACES = ['', '0', '1', '2', '-1', '-2', '-9', '9', '1.7', '-1.7', 'NaN', 'Infinity']

export const TEXT_FILES = {
  'src/routes/text/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const t = url.searchParams.get('t') ?? ''
  const a = Number(url.searchParams.get('a') || 0)
  const part = url.searchParams.get('p') ?? 'o'
  return json({
    ends: ['<' + t.trimStart() + '>', '<' + t.trimEnd() + '>', '<' + t.trim() + '>'],
    at: t.at(a) ?? null, last: t.at(-1) ?? null, char: t.charAt(a), first: t.charAt(0),
    sub: [t.substring(a), t.substring(a, 2), t.substring(2, a), t.substring(0, t.length)],
    seek: [t.lastIndexOf(part), t.lastIndexOf(''), t.lastIndexOf(t), t.indexOf(part)],
    split: [t.split(''), t.split(part), t.split('a', a), t.split('', 2), t.split('a', undefined)],
  })
}
`,
  'src/routes/list/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const words = (url.searchParams.get('t') ?? '').split(' ')
  const a = Number(url.searchParams.get('a') || 0)
  const numbers = words.map((word) => word.length)
  const rows = words.map((word) => [word, word + '!'])
  return json({
    at: words.at(a) ?? null, last: numbers.at(-1) ?? null, row: rows.at(a) ?? null,
    seek: [words.lastIndexOf('a'), numbers.lastIndexOf(1), numbers.lastIndexOf(Number.NaN)],
    flat: rows.flat(), same: numbers.flat(), back: words.toReversed(), words,
  })
}
`,
}

const TEXTS = ['', 'a', 'foo boo', ' \u00a0 a b a \ufeff\n', 'é日a', 'Ünö  ']

/** Addresses whose answers have no half of a character, so the program has all of them. */
export const TEXT_PATHS = [
  ...TEXTS.flatMap((text) =>
    PLACES.flatMap((at) =>
      ['text', 'list'].map((page) => `/${page}?t=${encodeURIComponent(text)}&a=${at}`),
    ),
  ),
  '/text?t=foo&p=',
  '/text?t=foo&p=foofoo',
]

/** The same with an emoji, which is two characters in JavaScript. */
export const EMOJI_PATHS = PLACES.flatMap((at) =>
  ['a😀o', '😀', 'x 😀😀'].map((text) => `/text?t=${encodeURIComponent(text)}&a=${at}`),
)
