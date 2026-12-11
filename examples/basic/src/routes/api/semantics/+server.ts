import { json } from 'fyrqo/server'

/**
 * GET /api/semantics: language semantics the Rust build must keep. `bun run e2e:rust` compares
 * this response from the TS handler and the native binary.
 */
export async function GET() {
  return json({ tryOrder: tryOrder() })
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
