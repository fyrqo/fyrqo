import { json } from 'fyrqo/server'

/**
 * GET /api/semantics: language semantics the Rust build must keep. `bun run e2e:rust` compares
 * this response from the TS handler and the native binary.
 */
export async function GET() {
  return json({
    tryOrder: tryOrder(),
    switches: switches(),
    args: args(),
    rounding: rounding(),
  })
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

/** `Math.round` around the halves, and the sign `toFixed` keeps when every digit rounds to zero. */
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
