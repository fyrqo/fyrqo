/** Programs over what JavaScript gives by a global name, for `rust-parity-values.ts`: every kind of value, and texts that are not what the function reads. */

const TEXTS = [
  ...['d.s', 'd.t', 'd.a', 'd.b', 'd.n', "d.s + '%20%2F%c3%a9'", "'%'", "'%E2%82'", "'%ED%A0%80'"],
  ...["' Y Q = = '", "'YQ'", "'YQ='", "'Y'", String.raw`'\u00ff'`, String.raw`'\u0100'`],
]
const OF_TEXTS = [
  'atob',
  'btoa',
  'decodeURI',
  'decodeURIComponent',
  'encodeURI',
  'encodeURIComponent',
]

export const GLOBALS: readonly string[] = [
  ...OF_TEXTS.map(
    (name) =>
      `return [${TEXTS.join(', ')}].map((x) => { try { return ${name}(x) } catch (e) { return e.name } })`,
  ),
  String.raw`return [d.s, d.t, '%25;/?#\u{1f600}'].map((t) => [decodeURIComponent(encodeURIComponent(t)) === t, decodeURI(encodeURI(t))])`,
  "return [1, 2, 3, 4].map((n) => [btoa('abcd'.slice(0, n)), atob(btoa('abcd'.slice(0, n)))])",
  'return [String.fromCharCode(97, d.i, 65601, -65439), String.fromCharCode(), String.fromCharCode(0xd83d, 0xde00)]',
  'const c = structuredClone(d); return [c, c === d, c.o === d.o, c.xs === d.xs, structuredClone(d.a)]',
  'const xs = [1]; const c = structuredClone([xs, xs]); return [c[0] === c[1], c[0] === xs]',
  "return ['k' in d.o, 'x' in d.q, 'toString' in d.o, 0 in d.xs, d.xs.length in d.xs, 'length' in d.xs, 'map' in d.xs, 'none' in d]",
  "try { return 'k' in d.a } catch (e) { return e.name }",
  'return [Array.from(d.s), Array.from(d.xs), Array.from(d.xs, (x, i) => [i, x]), Array.from({ length: 3 }), Array.from({ length: Math.abs(d.i) % 7 }, (_, i) => i * 2)]',
  'try { return Array.from({ length: d.n % 100 }).length } catch (e) { return e.name }',
  'return [Array.from(new Set(d.xs)), Array.from(new Map([[1, d.s]])), Array.from(d.xs.entries())]',
  'return [Object.groupBy(d.xs, (x) => typeof x), Object.groupBy([5, 1, 4, 2], (n, i) => (i > 1 ? n % 2 : n))]',
  'return [Math.max(...d.xs), Math.min(1, ...d.ys, d.n), Math.hypot(...[3, 4]), Math.max(...[])]',
  "return [JSON.stringify(d, null, 2), JSON.stringify(d.o, undefined, '--'), JSON.stringify([[], {}, [[]], ''], null, 12)]",
  'return [JSON.stringify(d.a, null, 1), JSON.stringify(d.xs, null, 0), JSON.stringify(d.missing, null, 3)]',
  'const id = crypto.randomUUID(); return [id.length, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id), id === crypto.randomUUID()]',
]
