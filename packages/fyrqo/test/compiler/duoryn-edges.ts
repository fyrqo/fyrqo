/**
 * Every operator, function and method that the compiler writes in Duoryn, over the values where languages differ. Random
 * programs hardly ever meet a half, a `-0` or a `NaN` at the place where it matters.
 */
import { BUILTINS } from '../../src/compiler/targets/builtins.ts'

const NUMBERS = [
  '0',
  '-0',
  '0.5',
  '-0.5',
  '0.49999999999999994',
  '-0.49999999999999994',
  '1',
  '-1',
  '1.5',
  '-1.5',
  '2.5',
  '-2.5',
  '1.005',
  '-0.0001',
  '0.1',
  '0.2',
  '1e-7',
  '-1e-7',
  '1.5e-300',
  '5e-324',
  '123456789.125',
  '1e20',
  '1e21',
  '-1e21',
  '1.7976931348623157e308',
  '4503599627370497.5',
  '4294967311',
  '9007199254740991',
  '9007199254740992',
  'NaN',
  'Infinity',
  '-Infinity',
  '3',
  '-3',
  '7',
]
const TEXTS = [
  "''",
  "' '",
  "'a'",
  "'a b'",
  "'aa'",
  "'a,b,,'",
  "','",
  "'\\u00a0é\\u2003\\n'",
  "'\\ufeff\\u200b'",
  "'🎉🎉'",
  "'e\\u0301'",
  "'\\u0085x\\u001f'",
  "'\\u180e'",
  "'$&'",
  "'0'",
  "'\"\\\\'",
]
/** Texts that are numbers, or nearly. */
const NUMERALS = [
  ...['', '-', '+', '--', ' ', '\\n\\ufeff'].flatMap((before) =>
    ['7', '007', '1.', '.5', '.', '1.5e3', '1e', '1E+2', '1e-2x', 'Infinity', 'infinity', 'e5'].map(
      (text) => `'${before}${text}'`,
    ),
  ),
  ...[
    '0x1F',
    '0X1f',
    '0x',
    '0xg',
    '0x1g',
    '0b101',
    '0B12',
    '0o17',
    '0o8',
    '-0x10',
    '1_000',
    '1,5',
    '12px',
  ],
  ...[
    '1e400',
    '-1e400',
    '1e-400',
    '0e99999999999999999999',
    '1e-99999999999999999999',
    '9'.repeat(400),
  ],
  ...[
    '0x20000000000001',
    '0x20000000000003',
    '0x200000000000011',
    `0x1${'0'.repeat(300)}`,
    '4.9e-324',
    '2.4e-324',
  ],
  ...[
    `0x8000000000000${'4'.repeat(8)}`,
    `0x8000000000000${'40'}`,
    `0x80000000000004${'0'.repeat(9)}1`,
    `0b1${'0'.repeat(52)}11`,
  ],
  ...[
    '9007199254740993',
    '1.7976931348623159e308',
    '0.1e1 ',
    '\\u00a05\\u2003',
    '-0',
    '-0.0',
    '0 1',
    'NaN',
    'null',
  ],
].map((text) => (text.startsWith("'") ? text : `'${text}'`))

/** Exact but for the last digits, in which JavaScript engines differ from each other too. */
const NEAR = ['acos', 'asin', 'atan', 'cos', 'exp', 'log', 'log10', 'log2', 'sin', 'tan']
/** Those that stay JavaScript for Duoryn. */
const NOT_THERE = 'acosh asinh atanh cbrt clz32 cosh expm1 fround hypot log1p sinh tanh'.split(' ')
const LEFT_OUT = ['max', 'min', 'pow', 'atan2', 'imul', ...NEAR, ...NOT_THERE]
/** What is asked of one number. */
const OF_ONE = [
  ...Object.keys(BUILTINS)
    .filter((name) => name.startsWith('Math.') && !LEFT_OUT.includes(name.slice(5)))
    .map((name) => `${name}(x)`),
  '-x',
  '+x',
  'Number(x)',
  'x / 3',
  'x || 9',
  'x && 9',
  'Math.max(x)',
  'Number(!x)',
  ...['Integer', 'SafeInteger', 'Finite', 'NaN'].map((of) => `Number(Number.is${of}(x))`),
  '~x',
  '~~x',
  'Number(Boolean(x))',
  '(x ? 1 : 2)',
]
/** What is asked of `i` and `k`, which only count, and of a list. */
const OF_COUNTERS = [
  ...['+ 1', '- 65536', '+ 0.5', '% k', '* k', '/ k', '| k', '>>> k'].map((o) => `shown(i ${o})`),
  'shown(-i)',
  'shown(i % -2)',
  'shown(k % 2.5)',
  'shown(-7 % i)',
  'String(i) + `${k}` + JSON.stringify({ i, k })',
  ...['===', '!==', '==', '<', '>', '<=', '>='].map((o) => `String(i ${o} k)`),
  'String(xs[i] ?? -99)',
  'String(xs[i + 1] ?? -99)',
  'String(xs[xs.length - k] ?? -99)',
  'String(i ? 1 : 2)',
  'shown(Math.max(i, k, -0))',
  'xs.slice(i, k).join()',
  'xs.map((x, at) => (at % 3 === k ? x : at)).join()',
  'String(xs.findIndex((x) => x === i) + 1)',
]
/** What is asked of two numbers. */
const OF_TWO = [
  'x + y',
  'x - y',
  'x * y',
  'x / y',
  'x % y',
  ...['&', '|', '^', '<<', '>>', '>>>'].map((o) => `x ${o} y`),
  'Math.max(x, y)',
  'Math.min(x, y)',
  'Math.max(x, y, 0)',
  'Math.min(-0, x, y)',
  ...['===', '!==', '==', '<', '>', '<=', '>='].map((o) => `Number(x ${o} y)`),
  '[x, y, 1].indexOf(y)',
  'Number([x].includes(y))',
  'Number(some(x) === y)',
  'Number(some(x) === some(y))',
  '[1, 2, 3, 4].slice(x, y).length',
  '([1, 2, 3, 4][x] ?? -1)',
  '[1, 2, 3, 4].slice(x)[0] ?? y',
]
const TEXT_OF_ONE = [
  't.trim()',
  '[...t].join("|")',
  '[...t].length',
  't.split("a")',
  't.split(",").length',
  't.replaceAll("a", "")',
  't.replaceAll("aa", "é")',
  't.replace("a", "")',
  't.replace("aa", "é")',
  't.repeat(3)',
  'String(t)',
  't || "none"',
  't && "some"',
  'Boolean(t)',
  '!t',
  't.toString()',
]
const TEXT_OF_TWO = [
  't.replace(u, "-")',
  't.replaceAll(u, t)',
  '"a-b-a".replace(t, u)',
  't + u',
  't === u',
  't != u',
  't.includes(u)',
  't.startsWith(u)',
  't.endsWith(u)',
  '[t, u].indexOf(u)',
  '[t].includes(u)',
  '[t, u].join(u)',
  't.concat(u, t)',
  'word(t) === u',
  'word(t) ?? u',
  'word(t) || u',
]

const OF_NUMERAL = [
  'Number(t)',
  'parseFloat(t)',
  'parseInt(t)',
  'parseInt(t, 10)',
  'Number.parseInt(t, 10)',
  'Number(word(t))',
  "Number(t === '7' ? null : t)",
]

const all = (list: readonly string[], of: (code: string, i: number) => string): string =>
  list.map(of).join('\n')

export const EDGES = `
const NUMBERS = [${NUMBERS.join(', ')}]
const TEXTS = [${TEXTS.join(', ')}]
const NUMERALS = [${NUMERALS.join(', ')}]
const some = (x: number): number | null => (x > 1000 ? null : x)
const word = (t: string): string | undefined => (t === 'a' ? undefined : t)
const shown = (x: number): string => \`\${x} \${1 / x}\`
${all(OF_ONE, (code, i) => `export const one${i} = (more: number[]) => NUMBERS.concat(more).map((x) => shown(${code}))`)}
${all([...NEAR.map((name) => `Math.${name}(x)`), 'Math.atan2(x, -3)', 'Math.atan2(-3, x)'], (code, i) => `export const near${i} = (more: number[]) => NUMBERS.concat(more).map((x) => ${code})`)}
${all(OF_TWO, (code, i) => `export const two${i} = (more: number[]) => NUMBERS.concat(more).flatMap((x) => NUMBERS.concat(more).map((y) => shown(${code})))`)}
${all(['', '0', '1', '2', '7', '20', '100'], (n) => `export const fixed${n} = (more: number[]) => NUMBERS.concat(more).map((x) => x.toFixed(${n}))`)}
export const told = (more: number[]) => NUMBERS.concat(more).map((x) => String(x) + x + x.toString())
export const joined = (more: number[]) => NUMBERS.concat(more).join()
export const missing = (more: number[]) => NUMBERS.concat(more).map((x) => some(x)).join('/')
${all(OF_COUNTERS, (code, n) => `export const counted${n} = (more: number[]) => { const xs = NUMBERS.concat(more); let out = ''; for (let i = -3; i < 5; i++) { let k = 4; while (k > -4) { out += ${code} + ' '; k -= 1 } } return out }`)}
${all(TEXT_OF_ONE, (code, i) => `export const text${i} = (more: string[]) => TEXTS.concat(more).map((t) => ${code})`)}
${all(TEXT_OF_TWO, (code, i) => `export const pair${i} = (more: string[]) => TEXTS.concat(more).flatMap((t) => TEXTS.concat(more).map((u) => ${code}))`)}
${all(OF_NUMERAL, (code, i) => `export const numeral${i} = (more: string[]) => NUMERALS.concat(more).map((t) => shown(${code}))`)}
`

/** The names of its functions, by what they take. */
export const EDGE_NAMES = {
  numbers: [...EDGES.matchAll(/export const (\w+) = \(more: number/g)].map(([, name = '']) => name),
  texts: [...EDGES.matchAll(/export const (\w+) = \(more: string/g)].map(([, name = '']) => name),
}
