/**
 * The properties of a component in a page: an expression that may change is read when the component reads it. In the
 * browser the compiler writes a getter for each. A server makes them for every page, so there they share their getters
 * (`#config/read-late` says why).
 */
import { defineGetter } from '#config/read-late'

type Props = Record<PropertyKey, unknown>
/** What reads each property of an object that has a getter. */
const OF = Symbol('of')
type Get = (this: { [OF]: Record<string, () => unknown> }) => unknown

/** One for each name that the app's code gives a property. */
const getters = new Map<string, Get>()
function getterOf(name: string): Get {
  let get = getters.get(name)
  if (!get) {
    get = function () {
      return this[OF][name]?.()
    }
    getters.set(name, get)
  }
  return get
}

/** The names of each call in the app's code, in order, each with its getter where the compiler marked it with `*`. */
const calls = new Map<string, readonly (readonly [string, Get | undefined])[]>()
function namesOf(call: string): readonly (readonly [string, Get | undefined])[] {
  let names = calls.get(call)
  if (!names) {
    names = call
      .split(' ')
      .map((name) =>
        name[0] === '*' ? [name.slice(1), getterOf(name.slice(1))] : [name, undefined],
      )
    calls.set(call, names)
  }
  return names
}

/** `given`, with a getter in the place of each function whose name has a `*` in `call`. */
export function props(call: string, given: Props): object {
  const made: Props = { [OF]: given }
  for (const [name, get] of namesOf(call))
    if (get) defineGetter(made, name, get)
    else made[name] = given[name]
  return made
}

/** The properties of `{...all} name={value}`: the last one that has a name gives its value. */
export function mergeProps(...sources: unknown[]): Props {
  const from = new Map<PropertyKey, Props>()
  for (const source of sources) {
    // `{...(busy && props)}` spreads `false`, which has nothing.
    const given: Props = Object(source)
    for (const name of Reflect.ownKeys(given)) if (name !== OF) from.set(name, given)
  }
  const late: Record<string, () => unknown> = {}
  const made: Props = { [OF]: late }
  for (const [name, given] of from) {
    if (!Object.getOwnPropertyDescriptor(given, name)?.get) {
      made[name] = given[name]
      continue
    }
    const read = (): unknown => given[name]
    const shared = typeof name === 'string' ? getters.get(name) : undefined
    if (shared) late[String(name)] = read
    // The names of an object may come from a visitor, so none is kept for them.
    defineGetter(made, name, shared ?? read)
  }
  return made
}
