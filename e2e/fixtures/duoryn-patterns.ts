/** Regular expressions in a server in Duoryn, each with texts that tell the engines apart. */

const TESTS = [
  '/^[a-z][a-z0-9-]{0,31}$/',
  '/\\bfoo\\b/',
  '/\\Boo/',
  '/^\\s*$/',
  '/^.{1,4}$/',
  '/^.$/u',
  '/a.c/s',
  '/a.c/',
  '/É/i',
  '/k/i',
  '/k/iu',
  '/ſ/i',
  '/^\\w+@\\w+\\.\\w{2,}$/',
  '/[^\\x00-\\x7f]/',
  '/[\\u{1F600}-\\u{1F64F}]/u',
  '/^\\p{Lu}/u',
  '/\\d{3}|x+$/',
  '/^(?:a|ab)c$/',
  '/[\\]\\-^\\/]/',
  '/$/',
  '/^/',
  '/(a+)+b/',
  '/\\u00e9/',
  '/[\\s\\S]\\n/',
  '/\\t|\\r\\n/',
  '/^[+-]?\\d+(?:\\.\\d+)?$/',
]
const EVERY = [
  '/[a-z]+/g',
  '/\\d/g',
  '/[^,]+/g',
  '/\\s+/g',
  '/é/gi',
  '/\\p{L}+/gu',
  '/o/g',
  '/ab|a/g',
]
const FIRST = ['/(\\d+)-(\\d+)/', '/^(\\w)(\\w*)/', '/([a-z]+)[^a-z]+([a-z]+)/', '/x/']

const list = (all: readonly string[], write: (one: string) => string): string =>
  all.map((one) => `    ${write(one)},`).join('\n')

export const PATTERN_FILES: Readonly<Record<string, string>> = {
  'src/lib/patterns.ts': `const SLUG = /[^a-z0-9]+/g
const ESCAPED: Record<'lt' | 'gt', string> = { lt: '&lt;', gt: '&gt;' }
export const slug = (text: string) => text.toLowerCase().replace(SLUG, '-').replace(/^-|-$/g, '')
export const safe = (text: string) => text.replace(/[<>]/g, (one) => (one === '<' ? ESCAPED.lt : ESCAPED.gt))
export function parts(text: string) {
  const found = /^(\\w+)-(\\d+)$/.exec(text)
  if (!found) return 'none'
  return found[0] + '|' + (found[1] ?? '') + '|' + (found[2] ?? '') + '|' + found.length
}
`,
  'src/routes/tests/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const t = url.searchParams.get('t') ?? ''
  return json([
${list(TESTS, (one) => `${one}.test(t)`)}
  ])
}
`,
  'src/routes/finds/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const t = url.searchParams.get('t') ?? ''
  const shown = (all: string[] | null) => (all ? all.length + ':' + all.join('|') : 'null')
  const groups = (all: string[] | null) => (all ? all.map((one) => '<' + one + '>').join('') : 'null')
  return json({
    every: [
${list(EVERY, (one) => `shown(t.match(${one}))`)}
    ],
    first: [
${list(FIRST, (one) => `groups(t.match(${one}))`)}
    ],
    split: [
${list(EVERY, (one) => `t.split(${one}).join('|')`)}
    ],
    swapped: [
${list(EVERY, (one) => `t.replace(${one}, '_')`)}
${list(EVERY, (one) => `t.replaceAll(${one}, (all) => '[' + all.toUpperCase() + ']')`)}
${list(
  TESTS.filter((one) => !/^\/(\^\.|a\.c|\\Boo|\[\^\\x|\[\\s)/.test(one)),
  (one) => `t.replace(${one}, '_')`,
)}
    ],
  })
}
`,
  'src/routes/parts/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
const version = (text: string) => {
  const m = /^v?(\\d+)(?:\\.(\\d+))?(?:-(\\w+))?$/.exec(text)
  if (!m) return null
  const [all, major, minor = '0', tag] = m
  return { all, major: Number(major), minor: Number(minor), tag: tag ?? 'none', whole: !m[2], size: m.length }
}
export const GET: EndpointHandler = ({ url }) => {
  const t = url.searchParams.get('t') ?? ''
  const some: string[] = []
  for (const [all, word, digits] of t.matchAll(/([a-z]+)|([0-9]+)/g)) some.push(word ? 'w' + word : digits ? 'd' + digits : all)
  const sign = t.match(/([+-])?(\\d+)/)
  return json({ version: version(t), some, sign: sign && [sign[1] === undefined, sign[2] ?? ''], first: t.match(/(o)|f/)?.[1] ?? 'no' })
}
`,
  'src/routes/uses/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { parts, safe, slug } from '../../lib/patterns.ts'
const isWord = /^\\w+$/
export const GET: EndpointHandler = ({ url }) => {
  const t = url.searchParams.get('t') ?? ''
  const by = url.searchParams.get('by') ?? '-'
  const spaces = /\\s/
  const upper = (one: string) => one.toUpperCase()
  const pairs: string[] = []
  for (const [all, a = '', b = ''] of t.matchAll(/(\\w)(\\w)/g)) pairs.push(all + '=' + b + a)
  return json({ slug: slug(t), safe: safe(t), parts: parts(t), word: isWord.test(t), pairs, space: spaces.test(t), by: t.replace(/o/g, by), up: t.replace(/[a-z]/, upper) })
}
`,
}

const TEXTS = [
  '',
  'foo',
  'a foo b',
  'food',
  'abc',
  'a\nc',
  'a😀c',
  '😀',
  '😀😀',
  'É',
  'é,É',
  'K',
  'ſ',
  'me@host.org',
  'ab12-34,cd',
  '12-7',
  'ac',
  'aaaaaaaaaaaaaaaaaaaaaaaa',
  ' \u00a0\ufeff\u2028 ',
  'x,,y',
  ',',
  'a\r\nb\tc',
  '-1.5',
  'Hello, World <b>',
  'word-42',
  'ÀÉ été',
  '\u{100001}',
  'v1',
  '2.10',
  '3.4-beta',
  '+5 of 6',
  'of',
]

/** Addresses of this app. */
export const PATTERN_PATHS = [
  ...TEXTS.flatMap((text) =>
    ['tests', 'finds', 'uses', 'parts'].map((page) => `/${page}?t=${encodeURIComponent(text)}`),
  ),
  '/uses?t=foo&by=%5B%24%26%5D',
  '/uses?t=foo&by=%24%24',
]
