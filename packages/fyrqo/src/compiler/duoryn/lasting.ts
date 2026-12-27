/** Which functions of a module that the compiler has written can take long. */

const TEXTS = /"(?:\\.|[^"\\])*"/g
/** A loop over a list that only computes: it takes as long as reading the list did. */
const SHORT_LOOP = /\bfor \w+ in [A-Za-z_]\w*(?:\.\w+)* \{[^(){}]*\}/g
const REPEATS = /\b(?:for|while)\b|=>/
/** Functions of `.duo` files, by the name of what calls them (`cli/duo-server.ts`). */
const OF_DUO = /\bd\d+_\w+\(/

/** The functions and constants of `code` by their name. */
function partsOf(code: string): Map<string, string> {
  const starts = [...code.matchAll(/^(?:private )?(?:fn|const) (\w+)/gm)]
  return new Map(
    starts.map((start, i) => [start[1] ?? '', code.slice(start.index, starts[i + 1]?.index)]),
  )
}

/**
 * Tells whether a call of the function `name` of `code` can take long: it repeats something, calls itself, or calls a
 * function of a `.duo` file, also through others. One that does not is over after as many steps as it has.
 */
export function lastingIn(code: string): (name: string) => boolean {
  const parts = partsOf(code.replace(TEXTS, '""'))
  const known = new Map<string, boolean>()
  const lasts = (name: string): boolean => {
    const before = known.get(name)
    if (before !== undefined) return before
    // Until it is known otherwise: whoever comes here again meanwhile calls itself.
    known.set(name, true)
    const text = (parts.get(name) ?? '').replace(/^.*?\b(?:fn|const) \w+/, '')
    const found =
      REPEATS.test(text.replace(SHORT_LOOP, '')) ||
      OF_DUO.test(text) ||
      [...text.matchAll(/\b[A-Za-z_]\w*\b/g)].some(([word]) => parts.has(word) && lasts(word))
    known.set(name, found)
    return found
  }
  return lasts
}
