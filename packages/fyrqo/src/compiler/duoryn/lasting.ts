/** Which functions of a module that the compiler has written can take long, and which wait for something. */

const TEXTS = /"(?:\\.|[^"\\])*"/g
/** What repeats something: a loop, and a function that is given away, as nobody knows how often that is called. */
const REPEATS = /\b(?:for|while|loop)\b|=>/
/** What is called: a name with `(` behind it, maybe with types between them, or a value that is a function. */
const CALLS = /(?:\b([A-Za-z_]\w*)(?:<[\w<>, ]*>)?|[)\]}>])\s*\(/g
/** Words before a `(` that call nothing. */
const WORDS = new Set(['else', 'if', 'in', 'match', 'return'])
/** More code than this, with what it calls counted at each call, is more than a few steps. */
const LONGEST = 50_000

/**
 * What is over soon with any argument: a few steps, or one look at a text or list that is there already. Whatever is not
 * here counts as long. So nothing is that searches, sorts, cuts or repeats (`.contains()`, `.repeat()`), as the time for
 * those can be a product of two lengths.
 */
const SHORT = new Set(
  `Ok Err Some None emptyList getOr toFloat toInt floor ceil abs max min floatText intText toJson join
  js_number js_flag js_true js_sure js_either js_never js_fixed js_round js_trunc js_sign js_rest js_max js_min js_integer js_json
  jsonAnswer textAnswer emptyAnswer redirected failure withHeaders madeFor nothingGiven setHeader setCookie sessionChanged sessionNow thrownFor thrownWith givenAfter
  askedParam askedQuery askedQueries askedPairs askedRaw askedHeader askedCookie wholeNumber sentHeader withHeader withMore withoutHeader inPlaceOf ownOnly
  headerBytes asBytes unixMillis monotonicNanos`.split(/\s+/),
)

/** The functions and constants of `code` by their name. */
function partsOf(code: string): Map<string, string> {
  const starts = [...code.matchAll(/^(?:private )?(?:fn|const) (\w+)/gm)]
  return new Map(
    starts.map((start, i) => [start[1] ?? '', code.slice(start.index, starts[i + 1]?.index)]),
  )
}

/**
 * Tells whether a call of the function `name` of `code` can take long. It says no only for what is surely short: a
 * function that repeats nothing, does not call itself, and calls only what is short, also through others.
 */
export function lastingIn(code: string): (name: string) => boolean {
  // A function of a `.duo` file is none of these, whatever its name is.
  const parts = partsOf(code.replace(TEXTS, '""').replace(/\bm\d+\./g, 'other_'))
  const known = new Map<string, number>()
  /** How much code runs at most. */
  const size = (name: string): number => {
    const before = known.get(name)
    if (before !== undefined) return before
    // Until it is known otherwise: whoever comes here again meanwhile calls itself.
    known.set(name, Number.POSITIVE_INFINITY)
    const part = parts.get(name)
    // Without its own name and the types, which stand before the first `{` or `=`.
    const text = part?.slice(part.search(/[{=]/)) ?? ''
    const strange = [...text.matchAll(CALLS)].some(
      ([, called = '']) => !(WORDS.has(called) || SHORT.has(called) || parts.has(called)),
    )
    let all = part === undefined || REPEATS.test(text) || strange ? Number.POSITIVE_INFINITY : 0
    all += text.length
    // Also what is only named: a constant is worked out, and a function may be called later.
    for (const [word] of text.matchAll(/\b[A-Za-z_]\w*\b/g))
      if (parts.has(word) && !SHORT.has(word)) all += size(word)
    known.set(name, all)
    return all
  }
  return (name) => size(name) > LONGEST
}

/** What waits while a program goes on: a call to another server, and a function of a `.duo` file (`callables()`, `boundCalls()`). */
const WAITS = /\b(?:callOut(?:All)?|d\d+_\w+|bound_\d+)\(/

/** Tells whether the function `name` of `code` can come to a place that waits, itself or through others. */
export function waitingIn(code: string): (name: string) => boolean {
  const parts = partsOf(code.replace(TEXTS, '""'))
  return (name) => {
    const seen = new Set([name])
    for (const one of seen) {
      const part = parts.get(one) ?? ''
      if (WAITS.test(part)) return true
      for (const [word] of part.matchAll(/\b[A-Za-z_]\w*\b/g)) if (parts.has(word)) seen.add(word)
    }
    return false
  }
}
