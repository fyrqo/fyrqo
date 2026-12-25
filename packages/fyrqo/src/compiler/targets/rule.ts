/**
 * What a compile target does with a piece of TypeScript (RFC 0046). Each target keeps one list of these: the compiler
 * refuses with a rule from it, the guide's table is made from it, and a test compiles the example of every rule.
 */

/** `compiled`: the same result as in JavaScript. `warned`: compiled, and the build says so. `refused`: not compiled. */
export type State = 'compiled' | 'warned' | 'refused'

/**
 * Where the example of a rule stands. `server`: in a handler. `page`: in the HTML of a page. The others are the whole
 * text of a file: of a module, a component, `src/hooks.ts`, a channel, a job or a store.
 */
export type Place =
  'server' | 'page' | 'module' | 'component' | 'hooks' | 'channel' | 'job' | 'store' | 'endpoint'

export interface Example {
  readonly in: Place
  readonly code: string
}

export interface Rule {
  /** What the rule is about, as the guide names it. */
  readonly about: string
  readonly state: State
  /** The code is wrong on every target, so there is no other one it could stay on. */
  readonly mistake?: true
  /** Code that the rule is about. A rule without one can't be met by code that an app writes. */
  readonly example?: Example
}

/** A rule that a place in the code meets, and what is said of it there. */
export interface Refusal {
  readonly rule: Rule
  readonly text: string
}

/** Says a rule's text for one place. */
export type Say<A extends unknown[]> = ((...args: A) => Refusal) & { readonly rule: Rule }

const exampleOf = (example: string | Example): Example =>
  typeof example === 'string' ? { in: 'server', code: example } : example

function say<A extends unknown[]>(rule: Rule, text: (...args: A) => string): Say<A> {
  return Object.assign((...args: A): Refusal => ({ rule, text: text(...args) }), { rule })
}

/** Code that the target can't have. */
export const refused = <A extends unknown[]>(
  about: string,
  example: string | Example,
  text: (...args: A) => string,
): Say<A> => say({ about, state: 'refused', example: exampleOf(example) }, text)

/** Code that is wrong wherever it runs. */
export const mistake = <A extends unknown[]>(
  about: string,
  example: string | Example,
  text: (...args: A) => string,
): Say<A> => say({ about, state: 'refused', mistake: true, example: exampleOf(example) }, text)

/** Code that the target can't have, which no single file shows: it depends on the config or on other files. */
export const refusedElsewhere = <A extends unknown[]>(
  about: string,
  text: (...args: A) => string,
): Say<A> => say({ about, state: 'refused' }, text)

/** What only the compiler itself could get wrong. */
export const internal = <A extends unknown[]>(
  about: string,
  text: (...args: A) => string,
): Say<A> => say({ about, state: 'refused', mistake: true }, text)

/** Code that is compiled. */
export const compiled = (about: string, example: string | Example): Rule => ({
  about,
  state: 'compiled',
  example: exampleOf(example),
})

/** Code that is compiled, and that the build says something about. */
export const warned = <A extends unknown[]>(
  about: string,
  example: string | Example,
  text: (...args: A) => string,
): Say<A> => say({ about, state: 'warned', example: exampleOf(example) }, text)

const at =
  (place: Place) =>
  (code: string): Example => ({ in: place, code })
export const inPage = at('page')
export const inModule = at('module')
export const inComponent = at('component')
export const inHooks = at('hooks')
export const inChannel = at('channel')
export const inJob = at('job')
export const inStore = at('store')
export const inEndpoint = at('endpoint')
