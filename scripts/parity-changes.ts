/** Programs that change a list or an object which nobody but its own variable has, for `rust-parity-values.ts`. */

/** What a program does with the list `a` or the object `o`, each in a block of its own. */
const LISTS = [
  'a.push(d.n)',
  'a.push(...d.ys)',
  'a.push(d.s, ...d.ys, d.a)',
  'a.unshift(d.s, d.n)',
  'a.pop()',
  'a.shift()',
  'a.reverse()',
  'a.splice(1, 1)',
  'a.splice(d.i % 5)',
  'a.splice(-2, 1, d.s, d.n)',
  'a.splice(1, 0, ...d.ys)',
  'a.splice(0, undefined, 1)',
  'a[0] = d.s',
  'a[a.length] = d.n',
  'a.length = 0; a[0] = d.n',
  'a[0] ??= d.s',
  'for (const x of d.ys) a.push(x)',
  'for (let i = 0; i < 3; i++) a.push(a.length)',
  'for (let i = 0; i < a.length && a.length < 9; i++) a.push(a[i])',
  'd.ys.forEach((x, i) => { if (i === 1) return; a.push([i, x]) })',
]

const OBJECTS = [
  'o.k = d.n',
  'o[d.s] = d.a',
  "o['__proto__'] = d.xs",
  'o.k ??= d.s',
  'o.fresh ??= d.s',
  'o.n = 1; o.n += 2; o.n++',
  'delete o.k',
  'delete o.none; delete o[d.s]',
  'for (const x of d.xs) o[String(x)] = (o[String(x)] ?? 0) + 1',
  'o[3] = 1; o[1] = 2; o.z = 3; o[2] = 4',
]

/** Lists of numbers, of texts and of anything, and what orders them. */
const SORTS = [
  'return [...d.xs].sort()',
  "return ['b', 'a', 'é', 'Z', '', 'ab', '10', '9', '\\ud83d\\ude00', '\\uffff'].sort()",
  'return [3, 1, undefined, 10, 2, undefined].sort()',
  'return [3, 1, 10, 2, 3].sort((a, b) => a - b)',
  'return [3, 1, 10, 2, 3].sort((a, b) => b - a)',
  'const rows = [{ n: 2, s: "b" }, { n: 1, s: "c" }, { n: 2, s: "a" }]; return [...rows].sort((a, b) => a.n - b.n)',
  'const rows = [{ n: 2, s: "b" }, { n: 1, s: "c" }, { n: 2, s: "a" }]; return [[...rows].sort((a, b) => b.n - a.n || (a.s < b.s ? -1 : 1)), rows]',
  'const rows = [{ s: "b", i: 1 }, { s: "a", i: 2 }, { s: "b", i: 3 }]; return [...rows].sort((a, b) => (a.s > b.s ? 1 : -1))',
  'const rows = [{ s: "b", i: 1 }, { s: "a", i: 2 }, { s: "b", i: 3 }]; rows.sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : 0)); return rows',
  'return [d.xs.toSorted(), d.xs.toSpliced(1, 1, d.s), d.xs.toSpliced(-1), d.xs]',
  'return [[4, 2].toSorted((a, b) => a - b), d.ys.toSpliced(0, 0, ...d.xs)]',
  'const all = Object.entries({ x: 3, y: 1, z: 2 }).sort(([, a], [, b]) => b - a); return all.map(([k]) => k)',
]

/** A copy that was made before a change keeps what it had. */
const APART = [
  'const a = [...d.xs]; const b = [...a]; a.push(1); return [a, b, d.xs]',
  'const o = { ...d.o }; const p = { ...o }; o.k = d.s; return [o, p, d.o]',
  'const a = [1, 2, 3]; const seen = []; for (const x of [...a]) { seen.push(x); a.push(x) } return [a, seen]',
  'const rows = []; for (let i = 0; i < 3; i++) { const row = { i }; row.at = i * 2; rows.push(row) } return rows',
  'const o = {}; o.deep = { a: { b: 1 } }; o.deep.a.b = d.s; o.deep.a.c = 2; return o',
  'const o = { list: [] }; o.list.push(d.n); o.list.push(d.s); return o',
  'const o = {}; for (const x of d.xs) (o[typeof x] ??= []).push(x); return o',
  'const o = {}; for (const x of d.ys) { o.last ??= []; o.last.push(x) } return o',
  'for (const on of [d.xs, d.s, d.o, d.a]) { const seen = []; try { on.forEach((x, i) => { seen.push([i, x]) }) } catch (e) { return e.name } } return 1',
  'const grid = [[0, 0], [0, 0]]; grid[1][0] = d.n; grid[0][1] = d.s; return grid',
  'const a = []; const add = (x) => { a.push(x) }; add(1); add(d.s); return a',
]

/** Other ways to write the same, and functions that a method gets by their name. */
const SPELLINGS = [
  'return [d.xs.findLast((x) => x), [1, 2, 3].findLast((n) => n < 3), [].findLast((x) => x)]',
  "return [d.ys.reduceRight((all, x) => [...all, x], []), ['a', 'b'].reduceRight((t, s) => t + s, '')]",
  'return [Object.assign({}, d.o, d.q, { last: d.n }), Object.assign({ a: 1 }, null, undefined), d.o]',
  'let a = d.n; let b = d.s; [a, b] = [b, a]; return [a, b]',
  'const a = [...d.xs, 1, 2]; [a[0], a[1]] = [a[1], a[0]]; return [a, d.xs]',
  "return [new Array(3).fill(0), Array(2).fill('x').join('-'), [...Array(3).keys()], [...new Array(2).keys()]]",
  'return d.xs.reduce((all, x) => { all[typeof x] = x; return all }, {})',
  'return d.ys.reduce((all, x, i) => { if (i === 1) return all; all.push([i, x]); return all }, [])',
  'const all = [...d.xs]; const last = all.pop(); const first = all.shift(); return [first, last, all, d.xs]',
  'const queue = [1, 2, 3]; const seen = []; while (queue.length > 0) { const next = queue.shift(); seen.push(next); if (next === 1) queue.push(9) } return seen',
  'const keys = []; for (const key in d.o) keys.push(key); for (const key in d.missing) keys.push(key); for (const key in d.xs) keys.push(key); return keys',
  'const four = (() => { let n = 1; while (n < 4) n++; return n })(); const half = (n) => n / 2; const at = (x, i) => [i, x]; return [[1, 2].map(half), d.xs.map(at), d.xs.filter(Boolean), d.xs.map(String), d.xs.map(Number), four]',
  "return [[1.5, -2.5].map(Math.round), ['a b', 'é'].map(encodeURIComponent), d.xs.some(Boolean), d.xs.every(Boolean), d.xs.find(Boolean)]",
  'const s = new Set(); return [d.xs.filter((x) => !s.has(typeof x) && s.add(typeof x)), [...s]]',
  'const s = new Set(); return [d.xs.some((x) => (s.has(x) ? x : s.add(x))), s.size]',
  "const m = new Map().set('a', d.n).set(d.s, 1); m.set('b', d.a).set('a', 2); const s = new Set(d.ys).add(1).add(d.s); return [[...m], [...s]]",
  'const m = d.xs.reduce((all, x) => all.set(typeof x, (all.get(typeof x) ?? 0) + 1), new Map()); return [Object.fromEntries(m), m.size, [...m.keys()]]',
  'return [[...d.xs.reduce((s, x) => { if (!x) return s; return s.add(x) }, new Set())], [...d.ys.reduce((m, x, i) => { m.set(i, x); return m }, new Map()).values()]]',
  'const m = new Map(d.ys.map((x, i) => [i, x])); const seen = []; m.forEach((x, i) => { if (i === 1) return; seen.push([i, x]) }); const s = new Set(d.xs); s.forEach((x) => seen.push(x)); m.forEach((x) => { seen.push(x) }); return seen',
  'const m = new Map(); for (const x of d.xs) { const l = m.get(typeof x); if (l) l.push(x); else m.set(typeof x, [x]) } return [...m]',
  'const m = new Map(); for (const x of d.xs) { const k = typeof x; let l = m.get(k); if (!l) { l = []; m.set(k, l) } l.push(x) } return [[...m], d.xs]',
  "const m = new Map(); m.set('a', [1]); m.get('a').push(d.n); m.get(d.s)?.push(1); try { m.get('none').push(1) } catch (e) { return [e.name, [...m]] } return 1",
  'const a = [1, 2, 3, 4]; const n = a.push(d.n, 6); const cut = a.splice(1, 2); const i = a.indexOf(9); const [one] = a.splice(i, 1); const m = a.unshift(0); const rest = a.splice(-1); return [n, cut, one, m, rest, a]',
  "const p = new URLSearchParams(d.s); const seen = []; p.forEach((x, k) => { seen.push([k, x]) }); for (const [k, x] of p) seen.push(k + x); return [seen, p.size, p.get('a'), p.getAll(d.s), p.has('a'), [...p.keys()], [...p.values()], `${p}`, '?' + p, String(p)]",
  "const p = new URLSearchParams('?a=1&b=2&a=3&c=%C3%A9+x&&=&d'); p.set('a', d.s); p.append(d.s, d.n); p.delete('b'); p.set(d.s, d.a); const o = new URLSearchParams(p); o.append('z', '~*()!\\''); return [p.toString(), o.toString(), Object.fromEntries(o), [...new Map(p)], new URLSearchParams().toString()]",
  "const p = new URLSearchParams({ s: d.s, n: d.n, f: d.xs.length > 1, no: undefined }); try { const q = new URLSearchParams(d.xs); return [...q] } catch (e) { return [e.name, p.toString(), new URLSearchParams([['a', d.n], [1, d.s]]).toString()] }",
  "const next = (p: URLSearchParams, n) => { const q = new URLSearchParams(p); q.set('page', n); return `?${q}` }; const all = (p: URLSearchParams) => Object.fromEntries(p); const p = new URLSearchParams(d.s); return [next(p, d.n), all(p), p.toString(), next(new URLSearchParams('a=1&page=3&b=2&page=4'), d.s)]",
  'const add = (a, b) => a + b; let count = 0; const note = (x) => { count += 1 }; d.xs.forEach(note); return [[1, 2, 3].reduce(add, 0), count]',
]

const block = (made: string, change: string, name: string): string =>
  `try { ${made}; ${change}; return [${name}, d.xs, d.o] } catch (e) { return e.name }`

export const CHANGES: readonly string[] = [
  ...LISTS.flatMap((change) => [
    block('const a = [...d.xs]', change, 'a'),
    block('const a = []', change, 'a'),
  ]),
  ...OBJECTS.flatMap((change) => [
    block('const o = { ...d.o }', change, 'o'),
    block('const o = {}', change, 'o'),
  ]),
  ...SORTS,
  ...APART,
  ...SPELLINGS,
]
