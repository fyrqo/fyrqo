import { json, type RequestContext } from 'fyrqo/server'

/**
 * GET /api/semantics: language semantics the Rust build must keep. `bun run e2e:rust` compares
 * this response from the TS handler and the native binary, with and without `?city=`.
 */
export async function GET(ctx: RequestContext) {
  return json({
    tryOrder: tryOrder(),
    switches: switches(),
    args: args(),
    rounding: rounding(),
    whitespace: whitespace(),
    replacements: replacements(),
    keyOrder: keyOrder(),
    iteration: iteration(),
    originals: originals(),
    dates: dates(),
    optional: optional(ctx.url.searchParams.get('city')),
    splits: splits(),
  })
}

/**
 * POST /api/semantics: an import. The body is a text file of comma-separated rows, as a spreadsheet exports
 * it (a byte-order mark first, then a row that names the columns), or a form with that file attached.
 */
export async function POST(ctx: RequestContext) {
  const type = ctx.request.headers.get('content-type') ?? ''
  if (!type.startsWith('multipart/form-data')) return json(importRows(await ctx.request.text()))
  const form = await ctx.request.formData()
  // The Rust server prints nothing, so what it lacks may stay in a line for the log.
  console.debug('an import', new Date().toLocaleTimeString())
  const notes = form.get('notes')
  const logo = form.get('logo')
  return json({
    // A text field (the first of two with one name), and a name the form does not have.
    title: form.get('title'),
    missing: form.get('missing'),
    // The same, by functions that get the form.
    labels: [label({ form, name: 'title' }), label({ form, name: 'missing' }), titleOf(form)],
    none: titleOf(null),
    // A file part is a File: an object, with the name, type and size the browser sent.
    kinds: [typeof notes, typeof logo, typeof form.get('title')],
    notes:
      notes !== null && typeof notes !== 'string'
        ? {
            name: notes.name,
            type: notes.type,
            size: notes.size,
            rows: importRows(await notes.text()),
          }
        : null,
    logo: logo !== null && typeof logo !== 'string' ? [logo.name, logo.type, logo.size] : null,
    // JSON has nothing to say about a File: `{}`.
    asJson: { notes },
  })
}

/** A field of a form as a label. */
function label({ form, name }: { form: FormData; name: string }): string {
  return `${name}: ${form.get(name)}`
}

/** The title of a form, if there is one. */
const titleOf = (form: FormData | null) => form?.get('title') ?? 'none'

/** The rows of an import: the cells are trimmed, the amounts parsed. */
function importRows(text: string) {
  const [header = '', ...rows] = text.split('\n')
  const cells = header.split(',')
  const columns = cells.map((c) => c.trim())
  return {
    // Reading the body dropped the mark it started with: the first cell is the name as it is.
    first: cells[0],
    columns,
    amounts: rows.map((row) => parseFloat(row.split(',')[columns.indexOf('amount')] ?? '')),
  }
}

/** `try`/`catch`/`finally` run in ECMAScript order: the handler before the finalizer. */
function tryOrder() {
  let handled = ''
  try {
    handled += 'try;'
    throw new Error('boom')
  } catch {
    handled += 'caught;'
  } finally {
    handled += 'cleaned'
  }
  let rethrown = ''
  try {
    try {
      throw new Error('inner')
    } catch (e) {
      rethrown += 'caught;'
      throw e
    } finally {
      rethrown += 'cleaned;'
    }
  } catch {
    rethrown += 'outer'
  }
  return { handled, rethrown, returned: returnedBeforeFinally() }
}

/** The returned value is read before the finalizer runs. */
function returnedBeforeFinally() {
  let log = 'try;'
  try {
    return log
  } finally {
    log += 'finally'
  }
}

/** `switch` tries every case before a default in the middle, then falls through to a `break`. */
function switches() {
  return [pick('a'), pick('b'), pick('c'), pick('z'), pick(1)]
}

function pick(v: string | number) {
  let out = ''
  switch (v) {
    // @ts-expect-error TS7029: fall-through is what this checks
    // biome-ignore lint/suspicious/noFallthroughSwitchClause: fall-through is what this checks
    case 'a':
      out += 'a;'
    case 'b':
      out += 'b;'
      break
    // @ts-expect-error TS7029: fall-through is what this checks
    // biome-ignore lint/suspicious/noFallthroughSwitchClause: fall-through is what this checks
    // biome-ignore lint/suspicious/useDefaultSwitchClauseLast: a default in the middle is what this checks
    default:
      out += 'default;'
    case 'c':
      if (out === '') {
        out += 'c;'
        break
      }
      out += 'after-default;'
  }
  return out
}

/** The optional arguments of built-ins: a radix, a limit, a start position. */
function args() {
  const s = 'red,green,blue'
  const xs = [1, 2, 3]
  const [bits, hex, prefixed, last] = ['101', 'ff', '0x1F', 'z']
  // biome-ignore lint/correctness/useParseIntRadix: the `0x` prefix without a radix is a case here
  const fromPrefix = parseInt(prefixed)
  return {
    radix: [parseInt(bits, 2), Number.parseInt(hex, 16), fromPrefix, parseInt(last, 36)],
    split: s.split(',', 2),
    includes: [s.includes('red', 1), xs.includes(3, -1)],
    startsWith: s.startsWith('green', 4),
    endsWith: s.endsWith('red', 3),
    indexOf: [s.indexOf('e', 2), xs.indexOf(1, 1)],
    concat: xs.concat([4], 5),
  }
}

/** `Math.round` around the halves, the sign `toFixed` keeps when every digit rounds to zero, and powers of one. */
function rounding() {
  // The doubles just under, at and just over a half; past 2^52 every double is an integer.
  const halves = [
    0.49999999999999994, 0.5, 0.5000000000000001, 1.4999999999999998, 1.5, 2.5,
    -0.49999999999999994, -0.5, -0.5000000000000001, -1.5, -1.5000000000000002, -2.5,
    4503599627370495.5, 4503599627370497, -4503599627370497, 9007199254740991,
  ]
  return {
    round: halves.map((n) => Math.round(n)),
    // JSON has no -0: the sign of a rounded zero shows in what it divides.
    zeroSign: [-0.2, -0.5, 0.2].map((n) => String(1 / Math.round(n))),
    powers: [NaN, 1 / 0, -1 / 0, 0, 3].map((n) => [1 ** n, (-1) ** n, 2 ** n, NaN ** n].join()),
    zeros: [0, -0].map((n) => [1 / Math.min(n, 0), 1 / Math.min(0, n), 1 / Math.max(n, -0)].join()),
    fixed: [
      (-0.001).toFixed(2),
      (-0.0001).toFixed(0),
      (-0.0000001).toFixed(3),
      (-0).toFixed(2),
      (0.001).toFixed(2),
      (-0.005).toFixed(2),
      (-1.005).toFixed(2),
      (-2.5).toFixed(0),
    ],
  }
}

/**
 * White space is ECMAScript's wherever JavaScript trims: U+FEFF (the byte-order mark a spreadsheet export
 * starts with) and the Unicode spaces are, U+0085 and U+180E are not.
 */
function whitespace() {
  const mark = '\uFEFF'
  const columns = [`${mark}amount`, '\u00a0note\u2029', '\u0085id\u0085', '\u180ecode'].map((c) =>
    c.trim(),
  )
  return {
    columns: columns.map((c) => c.length),
    amountAt: columns.indexOf('amount'),
    parseFloat: [`${mark}19.95`, '\u2003\n-1.5e1x', '\u00851', '19.95'].map((s) => parseFloat(s)),
    parseInt: [`${mark}42px`, '\u008542', '\u3000-7'].map((s) => parseInt(s, 10)),
    number: [`${mark}7\u2029`, '\u00857', ' \t8\u202f', mark].map((s) => Number(s)),
  }
}

/** `replaceAll` fills in the replacement patterns: `$&`, `$$`, `` $` `` and `$'`. */
function replacements() {
  const s = 'ada'
  return [
    s.replaceAll('a', 'X'),
    s.replaceAll('a', '[$&]'),
    s.replaceAll('a', '$$'),
    s.replaceAll('a', '$$$&$'),
    s.replaceAll('d', "<$`|$'>"),
    s.replaceAll('a', "$'"),
    'aaa'.replaceAll('aa', '$`|'),
    // A string pattern has no capture groups: these stay as they are written.
    s.replaceAll('a', '$1'),
    s.replaceAll('a', '$0$<n>$'),
    'x.y.z'.replaceAll('.', '$&$&'),
    s.replaceAll('z', '$&'),
    // An empty pattern matches between every two characters, and at both ends.
    s.replaceAll('', '-'),
    ''.replaceAll('', '[$&]'),
  ]
}

/**
 * An object is read with its integer keys first, ascending, then the others in the order they were written:
 * by `Object.keys`, `values` and `entries`, by spread and rest, and in JSON.
 */
function keyOrder() {
  const byId = {
    10: 'ten',
    2: 'two',
    title: 'T',
    1: 'one',
    // Not array indices: these keep their place among the names.
    '01': 'padded',
    '-1': 'negative',
    4294967295: 'past the last index',
    4294967294: 'the last index',
    '1.5': 'fraction',
  }
  const { title, ...rest } = byId
  return {
    keys: Object.keys(byId),
    values: Object.values(byId),
    entries: Object.entries(byId),
    json: JSON.stringify(byId),
    whole: byId,
    spread: Object.keys({ z: 0, ...byId, 0: 'zero' }),
    rest: [title, Object.keys(rest)],
    parsed: Object.keys(JSON.parse('{"b":1,"7":2,"3":3}')),
    names: Object.keys({ b: 1, a: 2 }),
  }
}

/**
 * `for…of`, array spread and array destructuring read a string by code point, as they read an array by item.
 * The array methods `keys`, `values` and `entries` are not `Object.keys` and its siblings: their indices are
 * numbers.
 */
function iteration() {
  const label = 'A😀B'
  let chars = ''
  let count = 0
  for (const ch of label) {
    chars += `${ch}|`
    count++
  }
  const [first, second, ...others] = label
  const xs = ['x', 'y']
  let indexed = ''
  for (const [i, x] of xs.entries()) indexed += `${i + 1}${x};`
  for (const i of xs.keys()) indexed += i + 1
  for (const x of xs.values()) indexed += x
  return {
    chars,
    count,
    spread: [...label],
    destructured: [first, second, others],
    indexed,
    methods: [[...xs.keys()], [...xs.values()], [...xs.entries()]],
    ofArray: [Object.keys(xs), Object.values(xs), Object.entries(xs)],
    ofString: [Object.keys('ab'), Object.values('ab'), Object.entries('ab')],
  }
}

/** What methods leave of the value they are called on, and a spread that is a new object, whatever it copies. */
function originals() {
  const xs = [3, 1, 2]
  const o = { b: 1, a: 2 }
  const same = { ...o }
  const [first, ...rest] = xs
  return {
    reversed: [...xs].reverse(),
    chained: xs
      .map((x) => x * 2)
      .reverse()
      .concat(xs.slice(1)),
    joined: xs.concat([4]).join(),
    parts: [first, rest, 'a,b'.split(',').reverse()],
    xs,
    // The same array is equal to itself, a copy is not.
    equal: [xs === xs.slice(), same === o, [o].indexOf(o), [same].indexOf(o)],
    // Text a caller sent where an object was expected.
    letters: { ...JSON.parse('"ab"') },
  }
}

/**
 * `new Date(value).toISOString()`: a number is a time, a string is read in the ECMAScript date-time format
 * (a date alone is UTC, an offset moves the time), and what is not a date throws a RangeError. The results
 * are split at the `T` so the comparison sees them (it hides the timestamps of a render).
 */
function dates() {
  const strings = [
    '2026-12-12T15:15:30+05:30',
    '2026-12-12T09:45:30.123-08:00',
    '2026-12-12T23:59:59.9999Z',
    '2024-02-29',
    '2026-02-30',
    '2026-12',
    '2026',
    '2026T10:00Z',
    '2026-12-12T24:00Z',
    '+002026-12-12T00:00Z',
    '-000001-01-01T00:00:00Z',
    '+275760-09-13T00:00:00.000Z',
  ]
  return {
    strings: strings.map((s) => iso(s)),
    numbers: [0, 1733659200123, -1.5, 1.7, 8.64e15].map((n) => iso(n)),
    invalid: [
      '2026-13-01',
      '2026-12-12T24:00:01Z',
      '-000000-01-01T00:00:00Z',
      '+275760-09-13T00:00:00.001Z',
      'not a date',
      '',
    ].map((s) => iso(s)),
    outOfRange: [8.64e15 + 1, NaN].map((n) => iso(n)),
  }
}

function iso(value: string | number) {
  try {
    return new Date(value).toISOString().split('T')
  } catch {
    return 'RangeError'
  }
}

/**
 * An optional chain short-circuits as a whole: when `city` is missing, no method of the chain runs and none
 * of its arguments is evaluated, and `??` gives the default. An empty or a padded city goes through.
 */
function optional(city: string | null) {
  const place = city === null ? null : { name: city, parts: city.split(',') }
  return {
    list: city?.trim().toLowerCase() ?? 'all',
    tags: city?.split(',') ?? ['all'],
    first: city?.split(',')[0]?.trim().toUpperCase() ?? 'none',
    length: city?.length ?? -1,
    padded: city?.padStart(city.length + 2, '*').toUpperCase() ?? 'unpadded',
    name: place?.name?.trim().length ?? 'no name',
    second: place?.parts?.[1]?.trim() ?? 'no second',
    kind: typeof city?.trim(),
  }
}

/**
 * `split` keeps an emoji whole next to a separator, around one and at a limit. `[...text]` splits into
 * characters (`split('')` would cut the emoji in halves, which stops the Rust build).
 */
function splits() {
  const label = 'Order 📦 paid'
  const row = 'a📦,b,📦c'
  return {
    chars: [...label],
    rejoined: [...label].join('') === label,
    around: row.split(','),
    limited: row.split(',', 2),
    bySymbol: 'x📦y📦z'.split('📦'),
    bySymbolLimited: 'x📦y📦z'.split('📦', 1),
    words: label.split(' ', 0).concat(label.split(' ')),
    last: row.split(',')[2],
  }
}
