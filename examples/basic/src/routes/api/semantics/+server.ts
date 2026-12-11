import { json } from 'fyrqo/server'

/**
 * GET /api/semantics: language semantics the Rust build must keep. `bun run e2e:rust` compares
 * this response from the TS handler and the native binary.
 */
export async function GET() {
  return json({ tryOrder: tryOrder(), switches: switches() })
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
